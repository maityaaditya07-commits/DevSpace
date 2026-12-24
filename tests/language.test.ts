// Code help and the debugger, through the same HTTP handler the browser talks to.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { newRoot, type AgentConfig, type RootConfig } from "../local/config.ts";
import { DebugManager, type DebugSnapshot, type LaunchOptions, type Point } from "../local/debug.ts";
import { createHandler } from "../local/http.ts";
import { LspManager, type LspDiagnostic, type LspLocation, type LspRenameEdit } from "../local/lsp.ts";
import { Watchers } from "../local/watch.ts";

const token = "t".repeat(43);
const lsp = new LspManager();
const debug = new DebugManager();
let root: RootConfig;
let handle: (r: Request) => Promise<Response>;
const put = (p: string, text: string) => {
  mkdirSync(path.dirname(path.join(root.path, p)), { recursive: true });
  writeFileSync(path.join(root.path, p), text);
};
async function call<T>(route: string, body: object, actor = "user"): Promise<T> {
  const res = await handle(new Request(`http://127.0.0.1:4317${route}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "x-devspace-actor": actor }, body: JSON.stringify({ root: root.id, ...body }) }));
  const data = (await res.json()) as T & { error?: { message: string } };
  if (!res.ok) throw new Error(data.error?.message ?? String(res.status));
  return data;
}

before(() => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), "devspace-lang-")));
  process.env.DEVSPACE_HOME = path.join(base, ".devspace");
  mkdirSync(path.join(base, "my app"));
  root = newRoot(path.join(base, "my app"));
  const config: AgentConfig = { version: 1, token, port: 4317, origins: [], roots: [root] };
  handle = createHandler({ config, watchers: new Watchers(() => ({ close() {} })), lsp, debug, save: async () => {} });
  put("src/math.ts", "export function add(a: number, b: number): number {\n  return a + b;\n}\nconst wrong: number = \"text\";\nconsole.log(wrong);\n");
  put("src/use.ts", 'import { add } from "./math";\nexport const three = add(1, 2);\n');
  put("node_modules/dep/index.ts", 'import { add } from "../../src/math";\nadd(1, 2);\n');
});
after(() => {
  lsp.stop();
  debug.stopAll();
});

describe("code help", () => {
  test("type errors are reported with their line", async () => {
    const { diagnostics } = await call<{ diagnostics: LspDiagnostic[] }>("/lsp/diagnostics", { path: "src/math.ts" });
    assert.equal(diagnostics.length, 1);
    assert.deepEqual([diagnostics[0].line, diagnostics[0].severity], [4, "error"]);
  });

  test("the unsaved text is what gets checked", async () => {
    const { diagnostics } = await call<{ diagnostics: LspDiagnostic[] }>("/lsp/diagnostics", { path: "src/math.ts", unsaved: { "src/math.ts": "export const a: number = 1;\n" } });
    assert.deepEqual(diagnostics, []);
  });

  test("go to definition crosses files", async () => {
    const { locations } = await call<{ locations: LspLocation[] }>("/lsp/definition", { path: "src/use.ts", line: 2, col: 23 });
    assert.deepEqual(locations.map((l) => [l.path, l.line]), [["src/math.ts", 1]]);
  });

  test("references and rename reach files that were never opened, but not node_modules", async () => {
    const refs = await call<{ locations: LspLocation[] }>("/lsp/references", { path: "src/math.ts", line: 1, col: 17 });
    assert.deepEqual([...new Set(refs.locations.map((l) => l.path))].sort(), ["src/math.ts", "src/use.ts"]);
    const { edits } = await call<{ edits: LspRenameEdit[] }>("/lsp/rename", { path: "src/math.ts", line: 1, col: 17, newName: "sum" });
    assert.deepEqual(edits.map((e) => e.path).sort(), ["src/math.ts", "src/use.ts", "src/use.ts"]);
  });

  test("a new file and a change on disk are noticed", async () => {
    put("src/later.ts", 'import { add } from "./math";\nadd(3, 4);\n');
    const refs = await call<{ locations: LspLocation[] }>("/lsp/references", { path: "src/math.ts", line: 1, col: 17 });
    assert.ok(refs.locations.some((l) => l.path === "src/later.ts"));
    put("src/later.ts", "export {};\n");
    utimesSync(path.join(root.path, "src/later.ts"), new Date(), new Date(Date.now() + 5000));
    const again = await call<{ locations: LspLocation[] }>("/lsp/references", { path: "src/math.ts", line: 1, col: 17 });
    assert.ok(!again.locations.some((l) => l.path === "src/later.ts"));
  });

  test("rename positions follow unsaved text in other tabs", async () => {
    const mine = '// a new first line\nimport { add } from "./math";\nexport const three = add(1, 2);\n';
    const { edits } = await call<{ edits: LspRenameEdit[] }>("/lsp/rename", { path: "src/math.ts", line: 1, col: 17, newName: "sum", unsaved: { "src/use.ts": mine } });
    for (const e of edits.filter((x) => x.path === "src/use.ts")) assert.equal(mine.slice(e.start, e.start + e.length), "add");
  });

  test("the agent can't use the user's language tools or debugger", async () => {
    await assert.rejects(call("/lsp/diagnostics", { path: "src/math.ts" }, "agent"), /Only you/);
    await assert.rejects(call("/debug/start", { path: "a.js" }, "agent"), /Only you/);
  });

  test("Cowork's job list answers", async () => {
    const res = await handle(new Request(`http://127.0.0.1:4317/cowork/jobs?root=${root.id}`, { headers: { authorization: `Bearer ${token}` } }));
    assert.equal(res.status, 200);
  });
});

/** Some sandboxes forbid opening a port, which Node's debugger needs. */
const canListen = await new Promise<boolean>((ok) => {
  const s = net.createServer().once("error", () => ok(false)).listen(0, "127.0.0.1", () => s.close(() => ok(true)));
});

describe("debugger", { skip: canListen ? false : "this environment can't open a local port" }, () => {
  const until = async (id: string, want: DebugSnapshot["status"], check: (s: DebugSnapshot) => boolean = () => true) => {
    for (const end = Date.now() + 8000; Date.now() < end; await new Promise((r) => setTimeout(r, 40))) {
      const s = debug.state(id);
      if (s.status === want && check(s)) return s;
    }
    throw new Error(`never ${want}: ${JSON.stringify(debug.state(id))}`);
  };
  const start = (file: string, lines: number[]) => call<{ session: DebugSnapshot }>("/debug/start", { path: file, breakpoints: { [file]: lines.map((line) => ({ line })) } }).then((r) => r.session);

  test("stops at a breakpoint, shows variables, steps, and says when the program has ended", async () => {
    put("count.js", "function twice(n) {\n  const result = n * 2;\n  return result;\n}\nconsole.log(\"got\", twice(21));\n");
    const { id } = await start("count.js", [3]);
    const at = await until(id, "paused", (s) => s.vars.length > 0);
    assert.deepEqual([at.frames[0].file, at.frames[0].line, at.frames[0].functionName], ["count.js", 3, "twice"]);
    assert.deepEqual(at.vars.filter((v) => ["n", "result"].includes(v.name)).map((v) => `${v.name}=${v.value}`).sort(), ["n=21", "result=42"]);
    await debug.action(id, "stepOut");
    await until(id, "paused");
    await debug.action(id, "resume");
    const end = await until(id, "stopped");
    assert.ok(end.output.includes("got 42"));
    assert.ok(!end.output.some((l) => /Debugger (listening|attached)|nodejs\.org|Waiting for the debugger/.test(l)), "no debugger noise");
  });

  test("breakpoints in another file, added while running; expressions are worked out where it stopped", async () => {
    put("lib.mjs", "export function area(w, h) {\n  const box = { w, h };\n  return box.w * box.h;\n}\n");
    put("main.mjs", 'import { area } from "./lib.mjs";\nlet n = 1;\nn++;\nconsole.log(area(n, 3), "done");\n');
    const { id } = await start("main.mjs", [3]);
    await until(id, "paused", (s) => s.frames[0]?.line === 3);
    await call("/debug/breakpoints", { id, path: "lib.mjs", points: [{ line: 3 }] });
    await debug.action(id, "resume");
    const at = await until(id, "paused", (s) => s.frames[0]?.file === "lib.mjs");
    assert.equal(at.frames[0].line, 3);
    const ask = (expression: string) => call<{ value: string; failed: boolean }>("/debug/evaluate", { id, expression });
    assert.deepEqual(await ask("w + h"), { value: "5", failed: false });
    assert.deepEqual(await ask("box"), { value: "{ w: 2, h: 3 }", failed: false });
    assert.deepEqual(await ask("[w, 'x']"), { value: "[2, x]", failed: false });
    assert.match((await ask("nope")).value, /ReferenceError/);
    await call("/debug/breakpoints", { id, path: "lib.mjs", points: [] });
    await debug.action(id, "resume");
    assert.ok((await until(id, "stopped")).output.includes("6 done"));
    assert.equal((await ask("1")).failed, true);
  });

  const launch = (path: string, points: Point[], options: LaunchOptions = {}) => call<{ session: DebugSnapshot }>("/debug/start", { path, breakpoints: { [path]: points }, options }).then((r) => r.session.id);

  test("conditions, hit counts and messages; a turned off or broken one never stops", async () => {
    put("loop.js", "const seen = { total: 0 };\nfor (let i = 0; i < 6; i++) {\n  seen.total += i;\n}\nconsole.log(\"end\", seen.total);\n");
    const value = async (id: string) => (await call<{ value: string }>("/debug/evaluate", { id, expression: "i" })).value;
    let id = await launch("loop.js", [{ line: 3, condition: "i === 4" }]);
    await until(id, "paused");
    assert.equal(await value(id), "4");
    await debug.action(id, "resume");
    await until(id, "stopped");
    id = await launch("loop.js", [{ line: 3, hits: 3 }, { line: 5, off: true }]);
    await until(id, "paused");
    assert.equal(await value(id), "2");
    debug.stop(id);
    id = await launch("loop.js", [{ line: 3, log: "i is {i}, {seen} so far 100%", condition: "i > 3" }, { line: 5, condition: "i ===" }]);
    const { output } = await until(id, "stopped");
    assert.ok(output.includes("i is 4, { total: 6 } so far 100%") && output.includes("i is 5, { total: 10 } so far 100%"), output.join("|"));
    assert.ok(output.some((l) => /loop\.js:5 was skipped: SyntaxError/.test(l)));
    assert.ok(output.includes("end 15"));
  });

  test("stops where an error is thrown; arguments, folder and environment arrive", async () => {
    put("sub/show.mjs", "console.log(process.argv.slice(2).join(), process.env.MODE, process.cwd().endsWith(\"sub\"));\nthrow new TypeError(\"bad\");\n");
    const id = await launch("sub/show.mjs", [], { args: ["a", "b c"], env: { MODE: "test" }, cwd: "sub", stopOnError: "all" });
    await until(id, "paused");
    await debug.action(id, "resume");
    const at = await until(id, "paused", (s) => !!s.thrown);
    assert.deepEqual([at.frames[0].line, at.thrown], [2, "TypeError: bad"]);
    await debug.action(id, "resume");
    assert.ok((await until(id, "stopped")).output.includes("a,b c test true"));
    put("oops.cjs", "try { throw new Error(\"handled\"); } catch {}\nnull.x;\n");
    const other = await launch("oops.cjs", [], { stopOnError: "uncaught" });
    await until(other, "paused");
    await debug.action(other, "resume");
    assert.match((await until(other, "paused", (s) => !!s.thrown)).thrown!, /TypeError: Cannot read/);
    debug.stop(other);
    await assert.rejects(launch("sub/show.mjs", [], { cwd: "../.." }));
  });

  test("without breakpoints it stops on the first line; a crash is reported", async () => {
    put("boom.mjs", "const a = 1;\nthrow new Error(\"boom \" + a);\n");
    const { id } = await start("boom.mjs", []);
    const first = await until(id, "paused");
    assert.equal(first.frames[0].line, 1);
    await debug.action(id, "resume");
    const end = await until(id, "stopped");
    assert.ok(end.output.some((l) => l.includes("boom 1")));
  });
});

describe("help while typing", () => {
  test("hover shows the type; suggestions know the members; imports get sorted", async () => {
    const { hover } = await call<{ hover: { text: string; line: number } }>("/lsp/hover", { path: "src/use.ts", line: 2, col: 23 });
    assert.match(hover.text, /add\(a: number, b: number\): number/);
    const text = 'const list = [1];\nlist.ma';
    const { completions: { options } } = await call<{ completions: { options: { label: string }[] } }>("/lsp/complete", { path: "src/new.ts", line: 2, col: 8, unsaved: { "src/new.ts": text } });
    assert.ok(options.some((o) => o.label === "map"));
    assert.ok(options.every((o) => o.label.toLowerCase().includes("ma")));
    const messy = 'import { add } from "./math";\nimport fs from "node:fs";\nadd(1, 2);\n';
    const { edits } = await call<{ edits: LspRenameEdit[] }>("/lsp/organize-imports", { path: "src/use.ts", unsaved: { "src/use.ts": messy } });
    const after = [...edits].sort((a, b) => b.start - a.start).reduce((t, e) => t.slice(0, e.start) + e.newText + t.slice(e.start + e.length), messy);
    assert.equal(after, 'import { add } from "./math";\nadd(1, 2);\n');
  });

  test("types, implementations and names anywhere in the project", async () => {
    put("src/pets.ts", "export interface Pet { speak(): string }\nexport class Dog implements Pet { speak() { return \"woof\"; } }\nexport class Cat implements Pet { speak() { return \"meow\"; } }\nexport const rex: Pet = new Dog();\n");
    const go = (line: number, col: number, kind: string) => call<{ locations: { path: string; line: number; text?: string }[] }>("/lsp/definition", { path: "src/pets.ts", line, col, kind }).then((r) => r.locations.map((l) => l.line));
    assert.deepEqual(await go(4, 14, "type"), [1]);
    assert.deepEqual((await go(1, 19, "implementation")).sort(), [2, 3]);
    assert.deepEqual(await go(4, 14, "definition"), [4]);
    const { symbols } = await call<{ symbols: { name: string; kind: string; path: string; line: number }[] }>("/lsp/symbols", { query: "speak" });
    assert.deepEqual(symbols.map((x) => x.line).sort(), [1, 2, 3]);
    assert.equal(symbols[0].path, "src/pets.ts");
  });

  test("parameter hints follow the argument being typed", async () => {
    const ask = async (text: string) => (await call<{ signature: { prefix: string; params: { label: string }[]; active: number } | null }>("/lsp/signature", { path: "src/hint.ts", line: 2, col: text.length + 1, unsaved: { "src/hint.ts": `function area(width: number, height: number) { return width * height; }\n${text}` } })).signature;
    const first = await ask("area(");
    assert.equal(first?.prefix, "area(");
    assert.deepEqual([first?.params.map((p) => p.label), first?.active], [["width: number", "height: number"], 0]);
    assert.equal((await ask("area(2, "))?.active, 1);
    assert.equal(await ask("area(2, 3);"), null);
  });

  test("a problem comes with its fix: a missing import is added", async () => {
    const text = "export const four = add(2, 2);\n";
    const { diagnostics } = await call<{ diagnostics: LspDiagnostic[] }>("/lsp/diagnostics", { path: "src/four.ts", unsaved: { "src/four.ts": text, "src/math.ts": "export function add(a: number, b: number) { return a + b; }\n" } });
    const fix = diagnostics[0].fixes?.find((f) => /import/i.test(f.title));
    assert.ok(fix, JSON.stringify(diagnostics));
    assert.match(fix.edits[0].newText, /import \{ add \} from "\.\/math"/);
  });
});
