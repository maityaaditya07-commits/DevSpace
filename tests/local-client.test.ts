// End to end without a network port: the browser client and the Code agent engine talk to the real service
// handler (fetch is routed to it) over a real folder on disk.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { before, describe, test } from "node:test";
import { codeSystem } from "../lib/agent";
import { runCodeTurn, type CodeHost } from "../lib/code/engine";
import { applyLocal, localFs, projectOverview } from "../lib/code/fs";
import { LocalClient, LocalError, offline, serviceCommand } from "../lib/local/client";
import type { ModelPort } from "../lib/engine/types";
import { NO_GIT } from "../lib/git";
import type { Workspace } from "../lib/workspace";
import { newRoot, type AgentConfig } from "../local/config.ts";
import { createHandler } from "../local/http.ts";
import type { FsEvent } from "../local/protocol.ts";
import { Watchers } from "../local/watch.ts";

const TOKEN = "k".repeat(43);
let dir: string;
let rootId: string;
let emit: (f: string | null) => void = () => {};
let rootConfig: ReturnType<typeof newRoot>;

before(() => {
  const base = mkdtempSync(path.join(os.tmpdir(), "devspace-e2e-"));
  process.env.DEVSPACE_HOME = path.join(base, ".devspace");
  dir = path.join(base, "app");
  mkdirSync(path.join(dir, "src"), { recursive: true });
  writeFileSync(path.join(dir, "src", "math.js"), "function add(a, b) {\n  return a - b;\n}\n");
  writeFileSync(path.join(dir, "data.json"), '{"ok": true}');
  writeFileSync(path.join(dir, ".env"), "SECRET=1");
  writeFileSync(path.join(dir, "DEV.md"), "Use two-space indents.");
  const root = newRoot(realpathSync(dir));
  root.profile = "autonomous"; // these tests exercise the agent editing on its own; profiles are tested below
  rootId = root.id;
  rootConfig = root;
  const config: AgentConfig = { version: 1, token: TOKEN, port: 4317, origins: ["http://localhost:3000"], roots: [root] };
  const handle = createHandler({ config, watchers: new Watchers((_d, onChange) => { emit = onChange; return { close() {} }; }), save: async () => {} });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => handle(new Request(String(input), init))) as typeof fetch;
});

const client = () => new LocalClient("http://127.0.0.1:4317", TOKEN);

function host(ws: Workspace): CodeHost {
  let w = ws;
  const agent = client().asAgent();
  return { get: () => w, update: (fn) => { w = fn(w); }, fs: localFs(agent, rootId), apply: (c) => applyLocal(agent, rootId, c), checkSyntax: async () => null };
}
const workspace = (): Workspace => ({ id: "w", title: "app", files: {}, msgs: [{ role: "user", content: "fix add" }], decisions: {}, checkpoints: {}, git: NO_GIT, updated: 0, local: { rootId, name: "app", path: dir } });
const script = (replies: string[]): ModelPort => {
  let i = 0;
  return { label: "fake", async *stream() { yield replies[Math.min(i++, replies.length - 1)]; } };
};

test("the command to start the service allows the address DevSpace is open on", () => {
  assert.equal(serviceCommand("http://localhost:3000"), "npm run local");
  assert.equal(serviceCommand("https://my.example"), "npm run local -- --origin https://my.example");
  assert.match(offline("https://my.example"), /--origin https:\/\/my\.example/);
});

describe("client and agent on a real folder", () => {
  test("the client reports a stopped service and a wrong token clearly", async () => {
    const saved = globalThis.fetch;
    globalThis.fetch = (async () => { throw new TypeError("fetch failed"); }) as typeof fetch;
    await assert.rejects(client().roots(), (e: LocalError) => e.code === "offline" && /npm run local/.test(e.message));
    globalThis.fetch = saved;
    await assert.rejects(new LocalClient("http://127.0.0.1:4317", "wrong").roots(), (e: LocalError) => e.status === 401);
  });

  test("the agent reads, edits on disk, and verification reads the result back", async () => {
    const h = host(workspace());
    const overview = await projectOverview(h.fs);
    assert.match(overview.context, /src\/math\.js/);
    assert.equal(overview.instructions, "Use two-space indents.");
    const r = await runCodeTurn({
      host: h,
      port: script([
        '<tool_call name="read_file">{"path": "src/math.js"}</tool_call>',
        '<tool_call name="edit_file">{"path": "src/math.js", "old": "return a - b;", "new": "return a + b;"}</tool_call><file path="data.json">{"ok": false,}</file>',
        "Done.",
        '<file path="data.json">{"ok": false}</file>',
        "Fixed.",
      ]),
      mode: "auto",
      system: () => codeSystem({ mode: "auto", power: "medium", files: {}, project: overview.context, folder: "app" }),
      signal: new AbortController().signal,
      sleep: async () => {},
    });
    assert.equal(r.status, "done");
    assert.equal(r.verified, true);
    assert.match(readFileSync(path.join(dir, "src/math.js"), "utf8"), /return a \+ b;/);
    assert.equal(readFileSync(path.join(dir, "data.json"), "utf8"), '{"ok": false}');
    const checks = h.get().msgs.flatMap((m) => m.calls ?? []).filter((c) => c.tool === "check_json").map((c) => c.status);
    assert.deepEqual(checks, ["error", "ok"], "the broken JSON on disk was caught, then the fix verified");
  });

  test("credentials, traversal and commands are refused with clear results", async () => {
    const h = host(workspace());
    await runCodeTurn({
      host: h,
      port: script(['<tool_call name="read_file">{"path": ".env"}</tool_call><tool_call name="read_file">{"path": "../../etc/passwd"}</tool_call><run>npm test</run>', "Ok."]),
      mode: "auto",
      system: () => "sys",
      signal: new AbortController().signal,
    });
    const [env, escape, run] = h.get().msgs.flatMap((m) => m.calls ?? []);
    assert.match(env.output, /credentials/);
    assert.equal(escape.status, "error");
    assert.match(run.output, /terminal service is not built/);
  });

  test("accepting a change never overwrites an edit made outside DevSpace", async () => {
    const h = host(workspace());
    const r = await runCodeTurn({ host: h, port: script(['<file path="src/math.js">// agent version\n</file>']), mode: "ask", system: () => "sys", signal: new AbortController().signal });
    assert.equal(r.status, "review");
    const change = h.get().msgs[1].changes![0];
    writeFileSync(path.join(dir, "src/math.js"), "// the user's own edit\n");
    await assert.rejects(applyLocal(client(), rootId, change), (e: LocalError) => e.code === "conflict");
    assert.equal(readFileSync(path.join(dir, "src/math.js"), "utf8"), "// the user's own edit\n");
  });

  test("undoing an applied change restores the earlier file", async () => {
    writeFileSync(path.join(dir, "notes.md"), "v1");
    await applyLocal(client(), rootId, { path: "notes.md", content: "v2", before: "v1", done: true });
    await applyLocal(client(), rootId, { path: "notes.md", content: "v1", before: "v2", done: true });
    assert.equal(readFileSync(path.join(dir, "notes.md"), "utf8"), "v1");
    await applyLocal(client(), rootId, { path: "new.md", content: "x", before: null, done: true });
    await applyLocal(client(), rootId, { path: "new.md", content: null, before: "x", done: true });
    assert.throws(() => readFileSync(path.join(dir, "new.md")));
  });

  test("the client receives live change events", async () => {
    const ctrl = new AbortController();
    const got: FsEvent[] = [];
    let ready: () => void = () => {};
    const connected = new Promise<void>((r) => (ready = r));
    void client().watch(rootId, (e) => { got.push(e); ctrl.abort(); }, (s) => { if (s.connected) ready(); }, ctrl.signal);
    await connected;
    writeFileSync(path.join(dir, "src", "changed.js"), "1");
    emit(path.join("src", "changed.js"));
    for (let i = 0; i < 50 && !got.length; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(got[0]?.path, "src/changed.js");
    assert.equal(got[0]?.type, "change");
  });

  test("profiles are enforced by the service: under Ask, agent writes need an approval the user grants", async () => {
    rootConfig.profile = "ask";
    try {
      const agent = client().asAgent();
      const before = readFileSync(path.join(dir, "data.json"), "utf8");
      const refused = await agent.write(rootId, { path: "data.json", content: '{"agent": true}' }).catch((e: LocalError) => e);
      assert.ok(refused instanceof LocalError);
      assert.equal(refused.code, "needs_approval");
      const approval = (refused.details as { approval: { id: string; summary: string } }).approval;
      assert.match(approval.summary, /Write data\.json/);
      assert.equal(readFileSync(path.join(dir, "data.json"), "utf8"), before, "nothing changed");
      await client().decide(approval.id, true);
      await assert.rejects(agent.write(rootId, { path: "data.json", content: '{"different": 1}', approval: approval.id }), (e: LocalError) => e.code === "needs_approval", "approved content only");
      await agent.write(rootId, { path: "data.json", content: '{"agent": true}', approval: approval.id });
      assert.equal(readFileSync(path.join(dir, "data.json"), "utf8"), '{"agent": true}');
      rootConfig.profile = "balanced";
      await agent.write(rootId, { path: "notes.md", content: "balanced may edit" });
      await assert.rejects(agent.remove(rootId, "notes.md"), (e: LocalError) => e.code === "needs_approval", "but deleting asks");
      const log = await client().audit(rootId);
      assert.ok(log.some((e) => e.op === "approved"));
    } finally {
      rootConfig.profile = "autonomous";
    }
  });
});

test("the agent is told it works in a real folder, not a browser workspace", async () => {
  const { codeSystem } = await import("../lib/agent");
  const o = { mode: "auto" as const, power: "medium" as const, files: {} };
  assert.match(codeSystem(o), /in a browser workspace of static web files/);
  const real = codeSystem({ ...o, folder: "app" });
  assert.doesNotMatch(real, /browser workspace of static web files/);
  assert.match(real, /in a real project folder on the user's computer/);
});
