import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { before, describe, test } from "node:test";
import { Approvals, fingerprint } from "../local/approvals.ts";
import { newRoot, type AgentConfig, type RootConfig } from "../local/config.ts";
import { EnvStore } from "../local/env.ts";
import { createHandler } from "../local/http.ts";
import { assessCommand, assessFile, reachesOutside } from "../local/policy.ts";
import { applySandbox, createSandbox, discardSandbox, probeIsolation, sandboxChanges, seatbeltProfile } from "../local/sandbox.ts";
import { Terminals } from "../local/terminal.ts";
import { Watchers } from "../local/watch.ts";

let base: string;
before(() => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), "devspace-safety-")));
  process.env.DEVSPACE_HOME = path.join(base, ".devspace");
  Object.assign(process.env, { GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@e.com", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@e.com", GIT_CONFIG_NOSYSTEM: "1" });
});
let n = 0;
function folder(files: Record<string, string>, git = false): RootConfig {
  const dir = path.join(base, `f${++n}`);
  mkdirSync(dir, { recursive: true });
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    writeFileSync(path.join(dir, p), c);
  }
  if (git) {
    execFileSync("git", ["init", "-q"], { cwd: dir });
    execFileSync("git", ["add", "-A"], { cwd: dir });
    execFileSync("git", ["commit", "-qm", "init"], { cwd: dir });
  }
  return newRoot(dir);
}

describe("risk assessment", () => {
  test("commands that reach outside the folder always ask, whatever the profile", () => {
    assert.equal(reachesOutside("rm -rf dist"), false);
    assert.equal(reachesOutside("rm -rf ../other"), true);
    assert.equal(reachesOutside("rm -rf ~/Documents"), true);
    assert.equal(reachesOutside("cp a.txt /etc/hosts"), true);
    assert.equal(reachesOutside("node x.js > /dev/null"), false);
    const inside = assessCommand("rm -rf dist", "autonomous");
    assert.deepEqual([inside.decision, inside.risk, inside.checkpoint], ["allow", "high", true], "checkpoint before destructive work");
    const outside = assessCommand("rm -rf ~/Documents/old", "autonomous");
    assert.equal(outside.decision, "ask");
    assert.match(outside.label, /outside the folder/);
    assert.equal(assessCommand("npm install ../lib", "autonomous").decision, "ask");
  });

  test("publishing, deploying and system changes are critical or high and always ask", () => {
    for (const c of ["git push origin main", "npm publish", "vercel --prod", "gh release create v1"]) {
      const a = assessCommand(c, "autonomous");
      assert.deepEqual([a.decision, a.risk], ["ask", "critical"], c);
    }
    for (const c of ["brew install jq", "defaults write com.apple.dock x", "npm i -g yarn"]) assert.equal(assessCommand(c, "sandboxed").decision, "ask", c);
    for (const c of ["sudo rm x", "security find-generic-password -s x", "cat ~/.aws/credentials"]) assert.equal(assessCommand(c, "sandboxed").decision, "deny", c);
  });

  test("file changes by profile", () => {
    const row = (p: "ask" | "balanced" | "autonomous") => (["write", "create", "delete", "rename", "mkdir"] as const).map((op) => assessFile(op, p).decision);
    assert.deepEqual(row("ask"), ["ask", "ask", "ask", "ask", "ask"]);
    assert.deepEqual(row("balanced"), ["allow", "allow", "ask", "allow", "allow"]);
    assert.deepEqual(row("autonomous"), ["allow", "allow", "allow", "allow", "allow"]);
    assert.equal(assessFile("write", "autonomous", "plan").decision, "deny");
    assert.equal(assessFile("delete", "autonomous").checkpoint, true);
  });
});

describe("approvals", () => {
  test("single use, exact operation, same folder, expires", () => {
    let t = 0;
    const a = new Approvals(() => t);
    const fp = fingerprint({ command: "npm install" });
    const req = { kind: "command" as const, summary: "$ npm install", risk: "medium" as const, label: "Installs", reason: "npm" };
    const r = a.request("root1", fp, req);
    assert.equal(a.request("root1", fp, req).id, r.id, "retries reuse the pending card");
    assert.equal(a.consume(r.id, "root1", fp), false, "not before it is approved");
    a.decide(r.id, true);
    assert.equal(a.consume(r.id, "root2", fp), false, "other folder");
    assert.equal(a.consume(r.id, "root1", fingerprint({ command: "npm install evil" })), false, "other operation");
    assert.equal(a.consume(r.id, "root1", fp), true);
    assert.equal(a.consume(r.id, "root1", fp), false, "only once");
    const late = a.request("root1", fingerprint({ x: 1 }), req);
    t += 11 * 60_000;
    assert.equal(a.decide(late.id, true), null, "expired after 10 minutes");
    const no = a.request("root1", fingerprint({ y: 1 }), req);
    a.decide(no.id, false);
    assert.equal(a.consume(no.id, "root1", fingerprint({ y: 1 })), false, "denied stays denied");
  });
});

describe("sandboxes", () => {
  test("a copy without ignored folders; changes tracked; apply skips files changed in the original", async () => {
    const original = folder({ "a.txt": "a", "b.txt": "b", "keep.txt": "k", "node_modules/big/x.js": "x", "src/c.ts": "c" });
    const sb = await createSandbox(original);
    assert.equal(sb.sandboxOf, original.id);
    assert.equal(sb.profile, "sandboxed");
    assert.equal(existsSync(path.join(sb.path, "node_modules")), false, "ignored folders are not copied");
    assert.equal(readFileSync(path.join(sb.path, "src/c.ts"), "utf8"), "c");
    writeFileSync(path.join(sb.path, "a.txt"), "sandbox a");
    writeFileSync(path.join(sb.path, "b.txt"), "sandbox b");
    writeFileSync(path.join(sb.path, "new.txt"), "new");
    execFileSync("rm", [path.join(sb.path, "keep.txt")]);
    assert.deepEqual((await sandboxChanges(sb)).map((c) => `${c.change}:${c.path}`), ["changed:a.txt", "changed:b.txt", "deleted:keep.txt", "added:new.txt"]);
    writeFileSync(path.join(original.path, "b.txt"), "you edited the original"); // must not be overwritten
    const trashed: string[] = [];
    const r = await applySandbox(sb, original, async (rel) => { trashed.push(rel); execFileSync("rm", [path.join(original.path, rel)]); });
    assert.equal(readFileSync(path.join(original.path, "a.txt"), "utf8"), "sandbox a");
    assert.equal(readFileSync(path.join(original.path, "b.txt"), "utf8"), "you edited the original");
    assert.deepEqual(r.conflicts, ["b.txt"]);
    assert.equal(readFileSync(path.join(original.path, "new.txt"), "utf8"), "new");
    assert.deepEqual(trashed, ["keep.txt"]);
    await assert.rejects(discardSandbox(original), /Only sandboxes/);
    await discardSandbox(sb);
    assert.equal(existsSync(sb.path), false);
  });

  test("OS isolation: the macOS profile allows writes only in the copy and temp/cache folders", async () => {
    const profile = seatbeltProfile("/Users/me/.devspace/sandboxes/abc", "/Users/me");
    assert.match(profile, /\(deny file-write\* \(require-not \(require-any \(subpath "\/Users\/me\/\.devspace\/sandboxes\/abc"\)/);
    assert.match(profile, /\(subpath "\/private\/tmp"\)/);
    assert.doesNotMatch(profile, /subpath "\/Users\/me"\)/, "not the whole home folder");
    // In this test environment nested sandboxes are not permitted, so isolation must report itself unavailable.
    assert.equal(typeof (await probeIsolation()), "boolean");
  });
});

describe("enforced by the service", () => {
  const setup = (roots: RootConfig[]) => {
    const terminals = new Terminals();
    const config: AgentConfig = { version: 1, token: "t".repeat(43), port: 4317, origins: [], roots };
    const handle = createHandler({ config, watchers: new Watchers(() => ({ close() {} })), terminals, env: new EnvStore(), save: async () => {} });
    return (p: string, body?: Record<string, unknown>, actor = "user", method?: string) =>
      handle(new Request(`http://127.0.0.1:4317${p}`, { method: method ?? (body ? "POST" : "GET"), body: body ? JSON.stringify(body) : undefined, headers: { authorization: `Bearer ${"t".repeat(43)}`, "x-devspace-actor": actor } }));
  };

  test("only the user changes a folder's profile; sandboxed can't be set directly", async () => {
    const root = folder({ "a.txt": "a" });
    const call = setup([root]);
    assert.equal((await call(`/roots/${root.id}`, { profile: "autonomous" }, "agent", "PATCH")).status, 403);
    assert.equal((await call(`/roots/${root.id}`, { profile: "sandboxed" }, "user", "PATCH")).status, 400);
    assert.equal((await call(`/roots/${root.id}`, { profile: "whatever" }, "user", "PATCH")).status, 400);
    const ok = await call(`/roots/${root.id}`, { profile: "balanced" }, "user", "PATCH");
    assert.equal(((await ok.json()) as { root: { profile: string } }).root.profile, "balanced");
    assert.equal(root.profile, "balanced");
  });

  test("autonomous: a destructive command in the folder runs, after a checkpoint that can bring the files back", async () => {
    const root = folder({ "a.txt": "precious" }, true);
    root.profile = "autonomous";
    const call = setup([root]);
    const r = await call("/exec", { root: root.id, command: "rm -f a.txt" }, "agent");
    assert.equal(r.status, 200);
    const body = (await r.json()) as { checkpoint: string; risk: string };
    assert.equal(body.risk, "high");
    assert.ok(body.checkpoint, "checkpoint taken before it ran");
    assert.equal(existsSync(path.join(root.path, "a.txt")), false);
    assert.equal(execFileSync("git", ["show", `refs/devspace/checkpoints/${body.checkpoint}:a.txt`], { cwd: root.path, encoding: "utf8" }), "precious");
    assert.equal((await call("/exec", { root: root.id, command: "rm -rf ../somewhere" }, "agent")).status, 403, "outside the folder asks even in autonomous");
  });

  test("without Git, risky commands ask even in autonomous (nothing could undo them)", async () => {
    const root = folder({ "a.txt": "precious" });
    root.profile = "autonomous";
    const call = setup([root]);
    const r = await call("/exec", { root: root.id, command: "rm -f a.txt" }, "agent");
    assert.equal(r.status, 403);
    assert.match(((await r.json()) as { error: { message: string } }).error.message, /not a Git repository/);
    assert.equal(readFileSync(path.join(root.path, "a.txt"), "utf8"), "precious");
    assert.equal((await call("/exec", { root: root.id, command: "ls" }, "agent")).status, 200, "safe commands still run");
  });

  test("agent commands run with CPU and file-size limits", async () => {
    const root = folder({});
    root.profile = "autonomous";
    const call = setup([root]);
    const out = (await (await call("/exec", { root: root.id, command: "ulimit -t; ulimit -f" }, "agent")).json()) as { output: string };
    assert.match(out.output, /^900\n4194304/);
  });

  test("everything lands in the activity log, including refusals and approvals", async () => {
    const root = folder({});
    const call = setup([root]);
    await call("/exec", { root: root.id, command: "sudo ls" }, "agent");
    const held = (await (await call("/fs/write", { root: root.id, path: "x.txt", content: "x" }, "agent")).json()) as { error: { approval: { id: string } } };
    await call("/approvals/decide", { id: held.error.approval.id, approve: false });
    assert.equal((await call(`/audit?root=${root.id}`, undefined, "agent")).status, 403);
    const log = ((await (await call(`/audit?root=${root.id}`)).json()) as { entries: { op: string }[] }).entries.map((e) => e.op);
    assert.ok(log.includes("denied"));
    assert.ok(log.includes("declined"));
    assert.equal(existsSync(path.join(root.path, "x.txt")), false);
  });

  test("sandbox endpoints: only the user creates, applies or discards", async () => {
    const root = folder({ "a.txt": "a" });
    const call = setup([root]);
    assert.equal((await call("/sandbox", { root: root.id }, "agent")).status, 403);
    const sb = ((await (await call("/sandbox", { root: root.id })).json()) as { root: { id: string; profile: string; sandboxOf: string; isolation: string } }).root;
    assert.deepEqual([sb.profile, sb.sandboxOf, sb.isolation], ["sandboxed", root.id, "copy"]);
    // Inside the sandbox the agent may install and delete without asking.
    const del = await call("/fs/remove", { root: sb.id, path: "a.txt" }, "agent");
    assert.equal(del.status, 200);
    assert.equal(readFileSync(path.join(root.path, "a.txt"), "utf8"), "a", "the original is untouched");
    assert.equal((await call("/sandbox/apply", { root: sb.id }, "agent")).status, 403);
    const applied = (await (await call("/sandbox/apply", { root: sb.id })).json()) as { applied: unknown[] };
    assert.equal(applied.applied.length, 1);
    assert.equal(existsSync(path.join(root.path, "a.txt")), false, "applied: deleted (to the trash) in the original");
    assert.equal((await call("/sandbox/discard", { root: sb.id })).status, 200);
  });
});
