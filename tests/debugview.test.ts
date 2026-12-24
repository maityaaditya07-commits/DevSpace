import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { breakpointLines, breakpointsIn, cleanPoints, putBreakpoint, setBreakpoints } from "../lib/code/breakpoints";
import { createSink, editorAdapter } from "../lib/code/cm";
import { expandVars, NEW_LAUNCH, readLaunch, resolveLaunch } from "../lib/code/launch";
import { pointCondition } from "../local/debug";
import { parseTests } from "../lib/code/testresults";

const short = (out: string) => parseTests(out, "/p").map((t) => `${t.skipped ? "-" : t.ok ? "+" : "x"} ${t.name}${t.at ? ` @${t.at.path}:${t.at.line}` : ""}`);

describe("test results", () => {
  test("Node's runner: nested suites are not counted as tests; failures have a place", () => {
    const out = `▶ math
  ✔ adds (0.3ms)
  ▶ deep
    ✖ divides (1.2ms)
  ✖ deep (2ms)
  ﹣ later (0.1ms) # SKIP
✖ math (3.1ms)
✔ alone (0.2ms)
ℹ tests 4

✖ failing tests:

test at src/math.test.js:9:5
✖ divides (1.2ms)
  AssertionError: x
      at TestContext.<anonymous> (file:///p/src/math.test.js:10:12)`;
    assert.deepEqual(short(out), ["+ adds", "x divides @src/math.test.js:9", "- later", "+ alone"]);
  });
  test("Vitest, Jest, pytest and TAP", () => {
    assert.deepEqual(short("\x1b[32m ✓\x1b[39m src/a.test.ts > adds 2ms\n × src/a.test.ts > breaks 5ms\n   → no\n ❯ src/a.test.ts:4:9"), ["+ src/a.test.ts > adds", "x src/a.test.ts > breaks @src/a.test.ts:4"]);
    assert.deepEqual(short("PASS src/x.test.js\n  sum\n    ✓ adds (2 ms)\n    ✕ fails (1 ms)\n    ○ skipped later"), ["+ adds", "x fails", "- skipped later"]);
    assert.deepEqual(short("tests/test_a.py::test_ok PASSED [ 50%]\ntests/test_a.py::T::test_no FAILED [100%]"), ["+ test_ok", "x T › test_no"]);
    assert.deepEqual(short("TAP version 13\nok 1 - one\nnot ok 2 - two\nok 3 - three # SKIP"), ["+ one", "x two", "- three"]);
    assert.deepEqual(short("Error: Cannot find module"), []);
  });
});

test("breakpoints stay on their lines while you edit", () => {
  const adapter = editorAdapter(createSink());
  let s = adapter.create("a.js", "one\ntwo\nthree\nfour").update({ effects: setBreakpoints.of([2, 4, 99]) }).state;
  assert.deepEqual(breakpointLines(s), [2, 4]);
  s = s.update({ changes: { from: 0, insert: "zero\n" } }).state;
  assert.deepEqual(breakpointLines(s), [3, 5]);
  s = s.update({ changes: { from: s.doc.line(3).from - 1, to: s.doc.line(5).from } }).state; // lines 3 to 5 become one
  assert.deepEqual(breakpointLines(s), [2]);
  assert.deepEqual(breakpointLines(adapter.create("a.css", "a")), []);
});

test("what a breakpoint does stays with it; old saved ones still work", () => {
  const adapter = editorAdapter(createSink(), undefined, undefined, () => [2, { line: 3, condition: " x > 1 ", hits: 1, junk: 1 }, { line: 0 }, "no"]);
  let s = adapter.create("a.js", "one\ntwo\nthree\nfour");
  assert.deepEqual(breakpointsIn(s), [{ line: 2 }, { line: 3, condition: "x > 1" }]);
  s = s.update({ effects: putBreakpoint(s, 2, { log: "hi" }) }).state;
  s = s.update({ changes: { from: 0, insert: "\n" } }).state;
  assert.deepEqual(breakpointsIn(s), [{ line: 3, log: "hi" }, { line: 4, condition: "x > 1" }]);
  s = s.update({ effects: putBreakpoint(s, 3, null) }).state;
  assert.deepEqual(breakpointLines(s), [4]);
  assert.deepEqual(cleanPoints(null), []);
  assert.equal(pointCondition({ line: 1 }, "a:1"), "");
});

describe("launch.json", () => {
  const ctx = { folder: "/p/app", file: "src/a.test.ts", line: 7 };
  test("variables", () => {
    assert.deepEqual(expandVars("${workspaceFolder}/${relativeFileDirname}/${fileBasenameNoExtension}${fileExtname}:${lineNumber} ${env:HOME}", { ...ctx, env: { HOME: "/h" } }), { text: "/p/app/src/a.test.ts:7 /h", missing: [] });
    assert.deepEqual(expandVars("${file} ${input:x}", { folder: "/p", file: null }).missing, ["${file}", "${input:x}"]);
  });
  test("a configuration becomes a program with its options", () => {
    const [mine, python, attach] = readLaunch(`{ // notes are fine
      "configurations": [
        { "type": "node", "request": "launch", "name": "A", "program": "\${workspaceFolder}/server.js", "args": ["--port", "80"], "cwd": "\${workspaceFolder}/src", "env": { "X": "\${fileBasename}" }, "stopOnEntry": true },
        { "type": "python", "request": "launch", "name": "B", "program": "x" },
        { "type": "node", "request": "attach", "name": "C" }, 5,
      ] }`);
    assert.deepEqual(resolveLaunch(mine, ctx), { path: "server.js", options: { args: ["--port", "80"], nodeArgs: [], cwd: "src", env: { X: "a.test.ts" }, stopOnEntry: true } });
    assert.throws(() => resolveLaunch(python, ctx), /Node\.js programs, not "python"/);
    assert.throws(() => resolveLaunch(attach, ctx), /launch a program/);
    assert.throws(() => resolveLaunch({ name: "D", raw: { program: "/etc/x.js" } }, ctx), /outside this folder/);
    const [fresh] = readLaunch(NEW_LAUNCH);
    assert.equal(resolveLaunch(fresh, ctx).path, "src/a.test.ts");
    assert.throws(() => resolveLaunch(fresh, { ...ctx, file: null }), /Open a file first/);
  });
});
