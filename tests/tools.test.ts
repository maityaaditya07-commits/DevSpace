import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { memoryFs } from "../lib/code/fs";
import { codeImplementations, codeTools } from "../lib/code/tools";
import { Runner } from "../lib/engine/runner";
import { createMemoryStore } from "../lib/engine/store";
import type { ModelPort } from "../lib/engine/types";
import { LocalError } from "../lib/local/client";
import { CATALOG, DEFINITIONS, grantsFor, MODE_TOOLS } from "../lib/tools/catalog";
import { coworkBaseImplementations, folderImplementations } from "../lib/tools/cowork";
import { computerImplementations } from "../lib/tools/computer";
import { ToolBox } from "../lib/tools/registry";
import { validate, type Schema } from "../lib/tools/schema";
import type { ExecutionRecord, ToolDefinition } from "../lib/tools/types";

const signal = () => new AbortController().signal;

describe("schemas", () => {
  const schema: Schema = { type: "object", required: ["path"], properties: { path: { type: "string", minLength: 1 }, start: { type: "integer", minimum: 1 }, kind: { type: "string", enum: ["a", "b"] }, tags: { type: "array", items: { type: "string" }, maxItems: 2 } } };
  test("valid input passes; each problem is a readable sentence", () => {
    assert.deepEqual(validate(schema, { path: "a.ts", start: 3, kind: "a", tags: ["x"] }), []);
    assert.deepEqual(validate(schema, {}), ["input.path is required"]);
    assert.deepEqual(validate(schema, { path: 3 }), ["input.path must be text"]);
    assert.deepEqual(validate(schema, { path: "a", start: 1.5 }), ["input.start must be a whole number"]);
    assert.deepEqual(validate(schema, { path: "a", kind: "z" }), ["input.kind must be one of: a, b"]);
    assert.deepEqual(validate(schema, { path: "a", tags: ["x", 2, "y"] }), ["input.tags may have at most 2 items", "input.tags[1] must be text"]);
    assert.deepEqual(validate(schema, { path: "a", rm: true }), ["input.rm is not a known field"]);
    assert.deepEqual(validate(schema, "nope"), ["input must be an object"]);
  });
});

describe("mode policy: no agent gets every tool", () => {
  test("each mode's tools", () => {
    assert.deepEqual(MODE_TOOLS.chat.allowed, ["web_search", "web_read"], "Chat only researches");
    for (const t of ["write_file", "run", "delete_file"]) assert.equal(MODE_TOOLS.cowork.allowed.includes(t), false, `cowork has no ${t}`);
    assert.equal(MODE_TOOLS.code.allowed.includes("web_search"), false);
    assert.equal(MODE_TOOLS.code.allowed.some((t) => t.startsWith("desktop_")), false, "Code never controls desktop apps");
    assert.equal(MODE_TOOLS.cowork.defaults.some((t) => t.startsWith("desktop_")), false, "desktop control is off until the user turns it on");
    assert.equal(MODE_TOOLS.code.defaults.includes("web_read"), false);
  });

  test("your choices can remove tools but never add ones outside the mode", () => {
    assert.deepEqual(grantsFor("chat", ["web_search", "run", "delete_file"]), ["web_search"]);
    assert.deepEqual(grantsFor("code", ["read_file"]), ["read_file"]);
    assert.deepEqual(grantsFor("chat", []), []);
  });

  test("the catalog and the executors agree", () => {
    for (const d of CATALOG) assert.equal(d.input.type, "object", d.name);
    for (const mode of Object.values(MODE_TOOLS)) for (const t of mode.allowed) assert.ok(DEFINITIONS.has(t), `${t} is defined`);
    const computer = Object.keys(computerImplementations(() => null));
    const executors = [...Object.keys(codeImplementations({ fs: memoryFs(() => ({})) })), ...Object.keys(coworkBaseImplementations()), ...computer, "web_read"];
    for (const name of executors) assert.ok(DEFINITIONS.has(name), `${name} has a definition`);
    assert.deepEqual(new Set([...Object.keys(codeImplementations({ fs: memoryFs(() => ({})) })), ...computer.filter((t) => t.startsWith("browser_")), "web_read"]), new Set(MODE_TOOLS.code.allowed), "every Code tool is built");
    for (const d of CATALOG) assert.ok(executors.includes(d.name), `${d.name} has an executor`);
  });
});

describe("the registry runs tools safely", () => {
  const def = (over: Partial<ToolDefinition>): ToolDefinition => ({ name: "t", description: "d", category: "search", risk: "read", timeoutMs: 1000, requires: [], input: { type: "object", properties: { q: { type: "string" } }, required: ["q"] }, ...over });
  test("grants, unknown tools, invalid input and unbuilt tools give structured errors and are logged", async () => {
    const log: ExecutionRecord[] = [];
    const defs = [def({ name: "a" }), def({ name: "b" }), def({ name: "c" })];
    // Grants are filtered by the mode's allowed list, so use names Code allows.
    const tb = new ToolBox({ mode: "code", definitions: new Map(defs.map((d) => [d.name, d])), implementations: { a: { run: async () => ({ ok: true, text: "ok" }) } }, grants: ["a", "b"], log: (r) => log.push(r) });
    const r1 = await tb.execute("a", { q: "x" }, { signal: signal(), taskId: "t" });
    assert.equal(r1.ok, false, "a is not in Code's allowed list, so it can't be granted");
    assert.equal(r1.error?.code, "not_granted");
    const real = new ToolBox({ mode: "code", implementations: codeImplementations({ fs: memoryFs(() => ({ "a.ts": "x" })) }), grants: ["read_file"], log: (r) => log.push(r) });
    assert.equal((await real.execute("write_file", { path: "b", content: "x" }, { signal: signal(), taskId: "t" })).error?.code, "not_granted");
    assert.equal((await real.execute("nope", {}, { signal: signal(), taskId: "t" })).error?.code, "invalid");
    const bad = await real.execute("read_file", { path: "a.ts", start: "1" }, { signal: signal(), taskId: "t" });
    assert.equal(bad.error?.code, "invalid");
    assert.match(bad.text, /input.start must be a number/);
    assert.equal((await real.execute("read_file", { path: "a.ts" }, { signal: signal(), taskId: "t" })).ok, true);
    assert.deepEqual(log.slice(-4).map((r) => r.status), ["not_granted", "invalid", "invalid", "ok"]);
    const cowork = new ToolBox({ mode: "cowork", implementations: coworkBaseImplementations() });
    assert.equal((await cowork.execute("browser_open", { url: "https://example.com" }, { signal: signal(), taskId: "t" })).error?.code, "unavailable", "no executor in this place: refused, never faked");
    assert.equal(cowork.available().some((d) => d.name === "browser_open"), false, "and never offered");
  });

  test("time limits, cancellation, thrown errors, malformed output, secrets in logs", async () => {
    const log: ExecutionRecord[] = [];
    const defs = new Map<string, ToolDefinition>([
      ["web_search", { ...DEFINITIONS.get("web_search")!, timeoutMs: 50 }],
      ["create_document", DEFINITIONS.get("create_document")!],
    ]);
    let seenAbort = false;
    const slow = new ToolBox({ mode: "cowork", definitions: defs, log: (r) => log.push(r), implementations: { web_search: { run: (_i, c) => new Promise((resolve) => { c.signal.addEventListener("abort", () => { seenAbort = true; resolve({ ok: true, text: "late" }); }); }) } } });
    const t = await slow.execute("web_search", { query: "x" }, { signal: signal(), taskId: "t" });
    assert.equal(t.error?.code, "timeout");
    assert.equal(seenAbort, true, "the tool itself is told to stop");
    const ctrl = new AbortController();
    const pending = slow.execute("web_search", { query: "y" }, { signal: ctrl.signal, taskId: "t" });
    ctrl.abort(new Error("stopped by user"));
    assert.equal((await pending.catch(() => ({ ok: false, error: { code: "cancelled" } }))).ok === false, true);
    const throwing = new ToolBox({ mode: "cowork", definitions: defs, log: (r) => log.push(r), implementations: { web_search: { run: async () => { throw new Error("socket hang up"); } }, create_document: { run: async () => ({ ok: true, text: "x", data: { wrong: 1 } }) } } });
    const thrown = await throwing.execute("web_search", { query: "nvapi-abcdefghijklmnopqrstuvwx" }, { signal: signal(), taskId: "t" });
    assert.match(thrown.text, /web_search failed: socket hang up/);
    const malformed = await throwing.execute("create_document", { name: "a.md", type: "markdown", content: "x" }, { signal: signal(), taskId: "t" });
    assert.match(malformed.text, /malformed data/);
    assert.ok(log.some((r) => r.status === "timeout") && log.some((r) => r.status === "cancelled"));
    assert.doesNotMatch(JSON.stringify(log), /nvapi-abc/, "logged inputs have secrets removed");
  });

  test("turning a tool off applies at once, without rebuilding", async () => {
    let chosen: string[] | null = null;
    const tb = new ToolBox({ mode: "cowork", implementations: coworkBaseImplementations(async () => new Response(JSON.stringify({ results: [] }))), grants: () => chosen });
    assert.equal((await tb.execute("web_search", { query: "x" }, { signal: signal(), taskId: "t" })).ok, true);
    chosen = ["create_document"];
    assert.equal((await tb.execute("web_search", { query: "x" }, { signal: signal(), taskId: "t" })).error?.code, "not_granted");
  });

  test("an approval held by the local service passes through to the agent", async () => {
    const tb = new ToolBox({ mode: "code", implementations: { run: { run: async () => { throw new LocalError("needs_approval", "Needs your approval", 403, { approval: { id: "a1" } }); } } } });
    await assert.rejects(tb.execute("run", { command: "npm install" }, { signal: signal(), taskId: "t" }), (e: LocalError) => e.code === "needs_approval");
  });
});

describe("tools through the registry, end to end", () => {
  test("Code: project overview, Git status and diff with real executors", async () => {
    const files = { "package.json": JSON.stringify({ scripts: { dev: "vite", test: "vitest" }, devDependencies: { vite: "5" } }), "pnpm-lock.yaml": "", "src/main.ts": "x", "README.md": "# r" };
    const git = { status: async () => ({ repo: true, branch: "main", files: [{ path: "src/main.ts", index: ".", worktree: "M", conflicted: false, untracked: false }] }), show: async (p: string) => (p === "src/main.ts" ? "old" : null) };
    const reg = codeTools({ fs: memoryFs(() => files), git });
    const ctx = { signal: signal(), taskId: "t" };
    const overview = await reg.get("project_overview")!.run({}, ctx);
    assert.match(overview.text, /Framework: Vite/);
    assert.match(overview.text, /Package manager: pnpm/);
    assert.match(overview.text, /Likely entry points: src\/main\.ts/);
    assert.match(overview.text, /README\.md/);
    assert.match((await reg.get("git_status")!.run({}, ctx)).text, /Branch: main\nM {2}src\/main\.ts/);
    assert.match((await reg.get("git_diff")!.run({ path: "src/main.ts" }, ctx)).text, /-old\n\+x/);
    assert.equal(codeTools({ fs: memoryFs(() => files) }).get("git_status")!.unavailable() !== null, true, "no Git outside real folders");
  });

  test("Cowork: create_document becomes a validated deliverable; file tools need an attached folder", async () => {
    const store = createMemoryStore();
    const tools = new ToolBox({ mode: "cowork", implementations: { ...coworkBaseImplementations(), ...folderImplementations(store, () => null) } }).registry();
    let i = 0;
    const port: ModelPort = {
      label: "f",
      async *stream(messages) {
        const sys = String(messages[0].content);
        if (sys.includes("You are the planner")) { yield '<plan><step id="s1" tools="create_document">Write data</step></plan>'; return; }
        const last = String(messages[messages.length - 1].content);
        yield last.startsWith("Tool results") ? "<step_result>Saved data.json</step_result>" : `<tool_call name="create_document">${JSON.stringify({ name: "data.json", type: "json", content: i++ === 0 ? '{"ok": true}' : "x" })}</tool_call>`;
      },
    };
    const runner = new Runner({ store, tools, makeId: (() => { let n = 0; return () => `id${++n}`; })(), sleep: async () => {} });
    const id = runner.create({ goal: "make data.json", mode: "auto", tools: ["create_document"] }, port);
    await runner.settled();
    const t = store.get(id)!;
    assert.equal(t.status, "completed");
    assert.equal(t.deliverables[0].name, "data.json");
    assert.deepEqual(t.deliverables[0].problems, []);
    const read = await tools.get("read_file")!.run({ path: "a.txt" }, { signal: signal(), taskId: id });
    assert.equal(read.ok, false);
  });
});
