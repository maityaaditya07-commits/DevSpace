import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { codeSystem } from "../lib/agent";
import { browserHost, checkCommands, claimsChecks, hasEvidence, runCodeTurn, verify, type CodeHost, type Execution, type Progress } from "../lib/code/engine";
import { memoryFs, type CodeFs } from "../lib/code/fs";
import { analyzeProject, excluded, excludeFs, inspectedFiles, keywords, projectBrief, readInstructions, relevantFiles } from "../lib/code/project";
import { codeTools } from "../lib/code/tools";
import type { ModelPort } from "../lib/engine/types";
import type { Files } from "../lib/files";
import { NO_GIT } from "../lib/git";
import type { Workspace } from "../lib/workspace";

const signal = () => new AbortController().signal;
const local = (files: Files): CodeFs => ({ ...memoryFs(() => files), kind: "local" });

const PROJECT: Files = {
  "package.json": JSON.stringify({ type: "module", scripts: { test: "vitest run", lint: "eslint .", typecheck: "tsc --noEmit" }, dependencies: { react: "19" }, devDependencies: { vite: "5", vitest: "2", typescript: "5", eslint: "9" } }),
  "pnpm-lock.yaml": "",
  "tsconfig.json": "{}",
  "eslint.config.js": "export default []",
  "src/main.ts": "import { render } from './render'\nimport { cart } from './cart/store'\n\nexport function start() {\n  const el = document.body\n  if (el) {\n    render(el)\n  }\n  return cart\n}\n",
  "src/cart/store.ts": "export const cart = { items: [] as string[] }\nexport function addItem(name: string) {\n  cart.items.push(name)\n  return cart\n}\n",
  "src/render.ts": "export function render(el: HTMLElement) {\n  el.textContent = 'hi'\n  return el\n}\n",
  "src/checkout.ts": "import { cart } from './cart/store'\nexport const total = () => cart.items.length\n",
  "secrets/prod.json": '{"token": "x"}',
  "README.md": "# Shop",
};

describe("project intelligence", () => {
  test("detects framework, package manager, entry points, style and tooling from bounded samples", async () => {
    const f = await analyzeProject(memoryFs(() => PROJECT));
    assert.equal(f.framework, "Vite");
    assert.equal(f.packageManager, "pnpm");
    assert.deepEqual(f.entries, ["src/main.ts"]);
    assert.equal(f.conventions.language, "TypeScript");
    assert.equal(f.conventions.indent, "2 spaces");
    assert.equal(f.conventions.quotes, "single");
    assert.equal(f.conventions.semicolons, false);
    assert.equal(f.conventions.modules, "ES modules");
    assert.equal(f.conventions.tests, "Vitest");
    assert.ok(f.conventions.tools.includes("ESLint"));
  });

  test("relevant files: named paths first, then names and contents; common words ignored", async () => {
    assert.deepEqual(keywords("Please add a discount to the cart checkout"), ["discount", "cart", "checkout"]);
    const r = await relevantFiles(memoryFs(() => PROJECT), "Fix addItem in src/cart/store.ts so the checkout total updates");
    assert.equal(r[0].path, "src/cart/store.ts");
    assert.match(r[0].why, /named in the request/);
    assert.ok(r.some((x) => x.path === "src/checkout.ts"));
    assert.equal(r.some((x) => x.path === "pnpm-lock.yaml"), false);
  });

  test("DEV.md comes first, AGENTS.md and CLAUDE.md still work, @file lines are inlined", async () => {
    assert.equal((await readInstructions(memoryFs(() => ({ "DEV.md": "dev rules", "AGENTS.md": "agents" }))))?.file, "DEV.md");
    assert.equal((await readInstructions(memoryFs(() => ({ "CLAUDE.md": "c", "AGENTS.md": "a" }))))?.file, "AGENTS.md");
    const compat = await readInstructions(memoryFs(() => ({ "CLAUDE.md": "@docs/style.md\n", "docs/style.md": "Use tabs." })));
    assert.equal(compat?.file, "CLAUDE.md");
    assert.match(compat!.text, /Use tabs\./);
  });

  test("excluded paths are invisible to every tool: not listed, searched, read or written", async () => {
    assert.equal(excluded(["secrets/"])("secrets/prod.json"), true);
    assert.equal(excluded(["*.pem"])("a/b/key.pem"), true);
    assert.equal(excluded(["src/**/store.ts"])("src/cart/store.ts"), true);
    assert.equal(excluded(["secrets/"])("src/secrets.ts"), false);
    const fs = excludeFs(memoryFs(() => PROJECT), ["secrets/"]);
    const reg = codeTools({ fs });
    const ctx = { signal: signal(), taskId: "t" };
    assert.doesNotMatch((await reg.get("list_files")!.run({}, ctx)).text, /secrets/);
    assert.equal((await reg.get("search")!.run({ pattern: "token" }, ctx)).text, "No matches.");
    const read = await reg.get("read_file")!.run({ path: "secrets/prod.json" }, ctx);
    assert.equal(read.ok, false);
    assert.match(read.text, /excluded/);
    assert.equal((await reg.get("write_file")!.run({ path: "secrets/new.json", content: "{}" }, ctx)).ok, false);
  });

  test("the brief: facts, Git state, unread relevant files, the user's instructions and exclusions", async () => {
    const git = { status: async () => ({ repo: true, branch: "main", files: [{ path: "src/render.ts", index: ".", worktree: "M", conflicted: false, untracked: false }] }), show: async () => null };
    const b = await projectBrief(memoryFs(() => PROJECT), "change the cart store", { git, settings: { instructions: "Never touch billing.", exclude: ["secrets/"] } });
    assert.match(b.text, /Framework: Vite/);
    assert.match(b.text, /branch main, 1 uncommitted change\(s\): src\/render\.ts/);
    assert.match(b.text, /NOT read them yet[\s\S]*src\/cart\/store\.ts/);
    assert.match(b.text, /Never touch billing\./);
    assert.match(b.text, /Excluded from you by the user[^\n]*secrets\//);
  });

  test("only files read with read_file count as inspected", () => {
    const call = (tool: string, path: string, status: Execution["status"] = "ok"): Execution => ({ id: path, tool, input: { path }, status, output: "", startedAt: 0, finishedAt: 0 });
    const msgs = [{ role: "user" as const, tool: true, content: "", calls: [call("read_file", "a.ts"), call("read_file", "missing.ts", "error"), call("list_files", "b.ts"), call("read_file", "./c.ts")] }];
    assert.deepEqual(inspectedFiles(msgs), ["a.ts", "c.ts"]);
  });
});

// ---------------------------------------------------------------- the loop

const ws = (files: Files): Workspace => ({ id: "w", title: "t", files, msgs: [{ role: "user", content: "Do it", checkpoint: "c" }], decisions: {}, checkpoints: {}, git: NO_GIT, updated: 0 });
function memHost(files: Files) {
  let w = ws(files);
  return Object.assign(browserHost({ get: () => w, update: (fn) => { w = fn(w); }, checkSyntax: async () => null }), { ws: () => w });
}
const model = (replies: string[]): ModelPort => {
  let i = 0;
  return { label: "fake", async *stream() { yield replies[Math.min(i++, replies.length - 1)]; } };
};
let n = 0;
const run = (h: CodeHost, port: ModelPort, extra: { onProgress?: (p: Progress) => void } = {}) =>
  runCodeTurn({ host: h, port, mode: "auto", system: (files) => codeSystem({ mode: "auto", power: "medium", files }), signal: signal(), sleep: async () => {}, makeId: () => `y${++n}`, ...extra });

describe("agent loop guarantees", () => {
  test("claims of passing tests need a real run", () => {
    assert.equal(claimsChecks("Done. All tests pass."), true);
    assert.equal(claimsChecks("The type check is clean now."), true);
    assert.equal(claimsChecks("I did not run the tests, so they may not pass."), false);
    assert.equal(claimsChecks("Tests should pass once you install."), false);
    assert.equal(claimsChecks("```\n5 tests passed\n```\nUpdated the README."), false);
    const ok = (tool: string, command?: string): Execution => ({ id: "1", tool, input: command ? { command } : {}, status: "ok", output: "", startedAt: 0, finishedAt: 0 });
    assert.equal(hasEvidence([ok("run_tests")]), true);
    assert.equal(hasEvidence([ok("run", "npx vitest run")]), true);
    assert.equal(hasEvidence([ok("run", "ls")]), false);
    assert.equal(hasEvidence([{ ...ok("run_tests"), status: "error" }]), false);
  });

  test("an unbacked claim is sent back once, then marked for the user", async () => {
    const h = memHost({ "a.md": "x" });
    const r = await run(h, model(["Everything works and all tests pass."]));
    assert.equal(r.status, "done");
    assert.equal(r.unbackedClaim, true);
    const msgs = h.ws().msgs;
    assert.ok(msgs.some((m) => m.tool && /none have run since the user's request/.test(m.content)), "the model was told");
    assert.match(msgs[msgs.length - 1].note ?? "", /none ran for this request/);
  });

  test("a claim backed by a real test run is accepted", async () => {
    const h = memHost({ "test.js": "ok" });
    Object.assign(h, { shell: async (_c: string, s: { files: Files; git: typeof NO_GIT }) => ({ ...s, cwd: "", out: "ok", ok: true }) });
    const r = await run(h, model(['<tool_call name="run_tests">{}</tool_call>', "All tests pass."]));
    assert.equal(r.unbackedClaim, undefined);
  });

  test("progress is reported; the turn ends with DevSpace's own review of the net changes", async () => {
    const h = memHost({ "a.txt": "one\n" });
    const seen: Progress[] = [];
    await run(h, model(['<tool_call name="read_file">{"path": "a.txt"}</tool_call>', '<tool_call name="edit_file">{"path": "a.txt", "old": "one", "new": "two"}</tool_call>\n<file path="b.txt">new</file>', "Changed a.txt and added b.txt."]), { onProgress: (p) => seen.push(p) });
    assert.deepEqual([...new Set(seen.map((p) => p.phase))], ["thinking", "reading", "editing", "checking"]);
    assert.ok(seen.some((p) => p.round === 2 && p.detail === "a.txt"));
    const review = h.ws().msgs.flatMap((m) => m.calls ?? []).find((c) => c.tool === "review_diff");
    assert.match(review!.output, /Changed 2 files[\s\S]*a\.txt: \+1 −1[\s\S]*b\.txt: created/);
  });

  test("real folders: type check and lint run after code changes, only when the profile allows them", async () => {
    const files: Files = { ...PROJECT };
    const ran: string[] = [];
    const host: CodeHost = {
      get: () => ws(files),
      update: () => {},
      fs: local(files),
      apply: async () => {},
      checkSyntax: async () => null,
      shell: async (command, s) => { ran.push(command); return { ...s, cwd: "", out: command.includes("tsc") || command.includes("typecheck") ? "src/main.ts(3,1): error TS2304" : "ok", ok: !/typecheck/.test(command) }; },
      commandPolicy: { decide: (c) => ({ decision: /lint/.test(c) ? "ask" : "allow", label: "x", reason: "y" }) },
    };
    assert.deepEqual(await checkCommands(local(files)), [{ tool: "typecheck", command: "npm run typecheck" }, { tool: "lint", command: "npm run lint" }]);
    const checks = await verify(host, ["src/main.ts"], signal(), () => 0, () => "z");
    assert.deepEqual(ran, ["npm test", "npm run typecheck"], "lint needs approval under this profile, so it is skipped");
    const tc = checks.find((c) => c.tool === "typecheck")!;
    assert.equal(tc.status, "error");
    assert.match(tc.output, /TS2304/);
    ran.length = 0;
    await verify(host, ["README.md"], signal(), () => 0, () => "z");
    assert.deepEqual(ran, ["npm test"], "no type check when no code changed");
    assert.deepEqual(await checkCommands(memoryFs(() => files)), [], "browser sessions have no real toolchain");
  });

  test("the engine applies the user's exclusions to every tool call in a turn", async () => {
    const h = memHost({ "a.js": "x", "secrets/k.txt": "hidden-value" });
    h.exclude = ["secrets/"];
    await run(h, model(['<tool_call name="read_file">{"path": "secrets/k.txt"}</tool_call>\n<file path="secrets/k.txt">overwritten</file>', "I could not read it."]));
    const calls = h.ws().msgs.flatMap((m) => m.calls ?? []);
    assert.deepEqual(calls.filter((c) => c.tool !== "review_diff").map((c) => `${c.tool}:${c.status}`), ["read_file:error", "write_file:error"]);
    assert.equal(h.ws().files["secrets/k.txt"], "hidden-value");
    assert.doesNotMatch(JSON.stringify(h.ws().msgs), /hidden-value/);
  });

  test("excluded paths stay out of the model's view of a browser project", () => {
    const sys = codeSystem({ mode: "auto", power: "medium", files: { "a.js": "visible", "secrets/k.txt": "hidden-value" }, exclude: excluded(["secrets/"]) });
    assert.match(sys, /visible/);
    assert.doesNotMatch(sys, /hidden-value/);
  });
});
