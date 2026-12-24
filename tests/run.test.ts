import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Worker } from "node:worker_threads";
import { frameDocument, jsWorker, modules, pyWorker } from "../lib/code/run-browser";
import { javaForService, neighbours, runOnline, serviceFor } from "../lib/code/run-online";
import { needsPage, pageFor, readsInput, runCommand, runnerFor } from "../lib/code/run";

const SHIM = `const { parentPort } = require("node:worker_threads"); const self = globalThis; self.postMessage = (m) => parentPort.postMessage(m); parentPort.on("message", (data) => self.onmessage({ data }));
self.addEventListener = (n, f) => process0.on("unhandledRejection", (reason) => f({ preventDefault() {}, reason })); const process0 = process; for (const k of ["require", "module", "exports"]) delete self[k];`;

/** Runs a project the way the browser does: a fresh worker each time it asks for a line. */
async function run(files: Record<string, string>, entry: string, lines: string[] = [], ms = 4000) {
  const mods = await modules(files);
  const input: string[] = [];
  let skip = 0;
  let out = "";
  let err = "";
  for (;;) {
    const w = new Worker(`${SHIM}(${jsWorker.toString()})(self)`, { eval: true });
    const how = await new Promise<{ type: string; ok?: boolean }>((resolve) => {
      const t = setTimeout(() => resolve({ type: "endless" }), ms);
      w.on("error", (e) => { clearTimeout(t); err += String(e); resolve({ type: "end", ok: false }); });
      w.on("message", (m) => {
        if (m.type === "out") { out += m.text; if (m.error) err += m.text; }
        if (m.type === "input") skip = m.printed;
        if (m.type === "input" || m.type === "end") { clearTimeout(t); resolve(m); }
      });
      w.postMessage({ mods, entry, input, skip, seed: 7, files: { ...files } });
    });
    await w.terminate();
    if (how.type !== "input" || !lines.length) return { out, err, how: how.type, ok: how.ok };
    input.push(lines.shift()!);
  }
}

describe("JavaScript and TypeScript in the browser", () => {
  test("prints like Node: values, objects, lists, tables", async () => {
    const r = await run({ "a.js": 'console.log("hi", 1, [1, 2], { a: "x", b: { c: null } }); console.log(new Map([["k", 1]]), [undefined], -0, 5n); console.log("%s is %d", "x", 3); console.table([{ a: 1 }]);' }, "a.js");
    assert.equal(r.ok, true, r.out);
    assert.ok(r.out.startsWith("hi 1 [ 1, 2 ] { a: 'x', b: { c: null } }\nMap(1) { 'k' => 1 } [ undefined ] -0 5n\nx is 3\n┌─────────┬───┐\n│ (index) │ a │"), r.out);
  });
  test("files import each other, TypeScript included; JSON too", async () => {
    const r = await run({ "src/main.ts": 'import { add, type Num } from "./lib/math.js";\nimport data from "./data.json";\nconst n: Num = add(1, 2);\nenum Color { Red = 4 }\nconsole.log(n, data.name, Color.Red);\nawait new Promise((r) => setTimeout(r, 5));\nconsole.log("later");', "src/lib/math.ts": "export type Num = number;\nexport const add = (a: number, b: number): Num => a + b;", "src/data.json": '{ "name": "box" }', "broken.ts": "const = ;" }, "src/main.ts");
    assert.deepEqual([r.out, r.ok], ["3 box 4\nlater\n", true]);
  });
  test("input is asked for line by line, nothing is printed twice, and random numbers stay", async () => {
    const code = 'const secret = Math.random();\nconst name = prompt("Name?");\nconsole.log("Hello " + name);\nconst rl = require("readline").createInterface({ input: process.stdin });\nrl.question("Age? ", (a) => { console.log(name, a, secret === Math.random.first || typeof secret); rl.close(); });';
    const r = await run({ "a.js": code }, "a.js", ["Ada", "36"]);
    assert.deepEqual([r.out, r.ok], ["Name? Ada\nHello Ada\nAge? 36\nAda 36 number\n", true]);
    const pick = 'console.log(Math.random()); prompt("x"); console.log(Math.random());';
    const a = (await run({ "a.js": pick }, "a.js", ["1"])).out;
    assert.equal(a.match(/0\.\d+/g)?.length, 2);
  });
  test("mistakes point at the right line of the right file", async () => {
    const thrown = await run({ "a.js": 'const { go } = require("./b");\n\ngo();', "b.js": "exports.go = () => {\n  null.x;\n};" }, "a.js");
    assert.equal(thrown.ok, false);
    assert.match(thrown.err, /TypeError: Cannot read[^\n]*\n[^\n]*b\.js:2:\d+\)\n[^\n]*a\.js:3:\d+\)/);
    const typo = await run({ "a.ts": "let a = 1;\nlet b = ;" }, "a.ts");
    assert.match(typo.err, /SyntaxError: .*\(a\.ts:2:\d+\)/);
    assert.match((await run({ "a.js": 'require("express")' }, "a.js")).err, /The package "express" couldn't be loaded/);
    assert.match((await run({ "a.js": "Promise.reject(new Error('late'))" }, "a.js")).err, /Error: late/);
    assert.match((await run({ "a.js": "setTimeout(() => { throw new Error('timer') }, 1)" }, "a.js")).err, /Error: timer/);
  });
  test("exit codes, assert, project files, timers; an endless loop can be ended", async () => {
    assert.equal((await run({ "a.js": "process.exit(2); console.log('no')" }, "a.js")).ok, false);
    assert.equal((await run({ "a.js": 'require("assert").strictEqual(1, 2)' }, "a.js")).err.includes("AssertionError: Expected 2, got 1"), true);
    assert.equal((await run({ "a.js": 'const fs = require("node:fs"); fs.writeFileSync("n.txt", "new"); console.log(fs.readFileSync("d/t.txt", "utf8"), fs.readFileSync("n.txt", "utf8"), fs.existsSync("zz"))', "d/t.txt": "text" }, "a.js")).out, "text new false\n");
    assert.equal((await run({ "a.js": "let n = 0; const t = setInterval(() => { console.log(++n); if (n === 3) clearInterval(t); }, 2)" }, "a.js")).out, "1\n2\n3\n");
    const loop = await run({ "a.js": 'console.log("start"); for (;;);' }, "a.js", [], 300);
    assert.equal(loop.how, "endless");
  });
  test("the frame can't be broken out of by what a program contains", () => {
    const doc = frameDocument("x", 'const a = "</script><script>alert(1)</script><!--";');
    assert.equal(doc.match(/<\/script>/g)?.length, 1);
    assert.doesNotThrow(() => new Function(`return (${pyWorker.toString()})`));
  });
});

describe("where files run", () => {
  test("commands for a real folder: quoted, and builds stay out of it", () => {
    assert.equal(runCommand("src/my app.py"), "python3 -u 'src/my app.py'");
    assert.equal(runCommand("a.cpp"), "c++ -std=c++20 a.cpp -o /tmp/devspace-run-a-cpp && /tmp/devspace-run-a-cpp");
    assert.equal(runCommand("-x.js"), "node ./-x.js");
    assert.equal(runCommand("$(rm).rb"), "ruby '$(rm).rb'");
    assert.deepEqual([runCommand("a.html"), runCommand("a.txt"), runnerFor("a.css")], [null, null, null]);
  });
  test("which programs read input, need a page, and which page that is", () => {
    assert.deepEqual([readsInput("a.c", 'scanf("%d", &a);'), readsInput("a.cc", "cin >> x;"), readsInput("a.java", "new Scanner(System.in)"), readsInput("a.c", 'printf("x");'), readsInput("a.zz", "x")], [true, true, true, false, false]);
    assert.ok(needsPage('document.querySelector("a")') && needsPage("window.addEventListener('x', f)") && !needsPage("const mydocument = {}; mydocument.title") && !needsPage("console.log(1)"));
    const files = { "index.html": "", "app/page.html": '<script src="game.js">' };
    assert.deepEqual([pageFor("app/game.js", files), pageFor("x.css", files), pageFor("x.js", {}), pageFor("b.html", files)], ["app/page.html", "index.html", null, "b.html"]);
  });
});

describe("the free services", () => {
  const files = { "src/main.c": "int main() {}", "src/util.c": "int f() { return 1; }", "src/util.h": "int f();", "src/other.c": "int main() {}", "src/.env": "KEY=1", "src/notes.txt": "private", "lib/x.c": "int x;" };
  test("only the neighbours a program needs are sent", () => {
    assert.deepEqual(neighbours("src/main.c", files).map((f) => f.file), ["util.c", "util.h"]);
    assert.deepEqual(neighbours("a.py", files), []);
  });
  test("a public Java class works, with columns unchanged", () => {
    assert.equal(javaForService("public class Main {\n  public static void main(String[] a) {}\n}"), "      ".concat(" class Main {\n  public static void main(String[] a) {}\n}"));
  });
  test("requests and answers", async () => {
    const real = globalThis.fetch;
    const sent: { url: string; body: string }[] = [];
    const answer = (status: number, body: unknown) => { globalThis.fetch = (async (url: string, o: { body: unknown }) => { sent.push({ url, body: String(o.body) }); return new Response(JSON.stringify(body), { status }); }) as typeof fetch; };
    const signal = new AbortController().signal;
    try {
      answer(200, { status: "0", program_message: "hi 7\n" });
      assert.deepEqual(await runOnline("src/main.c", files["src/main.c"], files, "7\n", signal), { output: "hi 7\n", ok: true });
      const body = JSON.parse(sent[0].body);
      assert.deepEqual([body.stdin, body.codes.length, body["compiler-option-raw"], sent[0].body.includes("KEY=1")], ["7\n", 2, "util.c", false]);
      answer(200, { status: "1", compiler_message: "prog.cc:2:1: error: x" });
      assert.deepEqual(await runOnline("a.cpp", "x", {}, "", signal), { output: "a.cpp:2:1: error: x", ok: false });
      answer(200, { Errors: "", Events: [{ Message: "a" }, { Message: "b\n" }], Status: 0 });
      assert.deepEqual([await runOnline("a.go", "x", {}, "", signal), sent.at(-1)!.url], [{ output: "ab\n", ok: true }, "https://play.golang.org/compile"]);
      answer(200, { success: true, stdout: "hi\n", stderr: "   Compiling playground v0.0.1 (/playground)\n    Finished `dev` profile\n     Running `target/debug/playground`\n" });
      assert.deepEqual(await runOnline("a.rs", "x", {}, "", signal), { output: "hi\n", ok: true });
      answer(429, {});
      await assert.rejects(runOnline("a.c", "x", {}, "", signal), /busy/);
    } finally { globalThis.fetch = real; }
    assert.deepEqual([serviceFor("a.go", "1"), serviceFor("a.py", ""), serviceFor("a.kt", "")], ["wandbox.org", null, null]);
  });
});
