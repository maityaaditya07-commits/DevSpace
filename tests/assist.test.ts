import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { undo } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { autocorrectWord, cacheKey, cleanCompletion, contextAround, inlinePrompt, Lru, MAX_SUGGESTION_LINES, mayAssist, parseRewrite, rewritePrompt, shouldSuggest } from "../lib/code/assist";
import { editorAdapter, createSink } from "../lib/code/cm";
import { createAssist, ghostField, setGhost } from "../lib/code/ghost";

describe("what is sent to the model", () => {
  test("a small window around the cursor, cut at whole lines", () => {
    const doc = Array.from({ length: 400 }, (_, i) => `line ${i}`).join("\n");
    const pos = doc.indexOf("line 200") + 4;
    const { prefix, suffix } = contextAround(doc, pos, 300, 100);
    assert.ok(prefix.length <= 300 && prefix.endsWith("line"));
    assert.match(prefix, /^line \d+\n/, "starts at a line start");
    assert.ok(suffix.length <= 100 && suffix.startsWith(" 200"));
    const [sys, user] = inlinePrompt("src/a.ts", "typescript", "const x = ", ";");
    assert.match(String(sys.content), /ONLY the text to insert/);
    assert.equal(user.content, "File: src/a.ts\n\nconst x = <CURSOR>;");
  });

  test("never credential files", () => {
    assert.equal(mayAssist(".env"), false);
    assert.equal(mayAssist("config/server.pem"), false);
    assert.equal(mayAssist("src/env.ts"), true);
  });

  test("suggest at the end of a line, not mid-word or in an almost empty file", () => {
    assert.equal(shouldSuggest("  const total = ", "", "function f() {\n  const total = "), true);
    assert.equal(shouldSuggest("  foo(", ");", "function f() {\n  foo("), true, "before closing brackets");
    assert.equal(shouldSuggest("  con", "sole.log()", "function f() {\n  con"), false, "mid-line text after the cursor");
    assert.equal(shouldSuggest("x", "", "x"), false);
  });

  test("rewrite prompts mark the part and say what to do", () => {
    const [sys, user] = rewritePrompt("optimize", "a.py", "python", "for i in range(len(x)): pass", { before: "import x", after: "" }, undefined);
    assert.match(String(sys.content), /faster/);
    assert.match(String(user.content), /<<<REWRITE THIS PART\nfor i in range/);
  });
});

describe("cleaning model output", () => {
  test("strips fences, echoes and chatter; caps length", () => {
    assert.equal(cleanCompletion("```ts\nreturn a + b;\n```", "function add(a, b) {\n  ", "\n}"), "return a + b;");
    assert.equal(cleanCompletion("Sure! Here is the code: return 1", "x", ""), "");
    assert.equal(cleanCompletion("  const total = items.length;", "  const total = ", ""), "items.length;", "repeated line dropped");
    assert.equal(cleanCompletion("sum(a, b));", "  foo(", ");"), "sum(a, b)", "the closing \");\" already follows the cursor: not repeated");
    const long = Array.from({ length: 30 }, (_, i) => `l${i}`).join("\n");
    assert.equal(cleanCompletion(long, "function f() {\n", "").split("\n").length, MAX_SUGGESTION_LINES);
    assert.equal(cleanCompletion("   \n  ", "x", ""), "");
  });

  test("rewrites stream in: code, completion and notes", () => {
    assert.deepEqual(parseRewrite("Working on it"), { code: null, notes: [], complete: false });
    assert.deepEqual(parseRewrite("```js\nconst a = 1;\nconst b"), { code: "const a = 1;\nconst b", notes: [], complete: false });
    const done = parseRewrite("```js\nconst a = 1;\n```\n- Used const\n- Removed a loop\n- Faster\n- extra");
    assert.equal(done.code, "const a = 1;");
    assert.equal(done.complete, true);
    assert.deepEqual(done.notes, ["Used const", "Removed a loop", "Faster"]);
  });

  test("a small cache of recent answers", () => {
    const c = new Lru<string>(2);
    c.set("a", "1");
    c.set("b", "2");
    c.get("a");
    c.set("c", "3");
    assert.equal(c.get("b"), undefined, "least recently used is dropped");
    assert.equal(c.get("a"), "1");
    assert.notEqual(cacheKey("a.ts", "x", "y"), cacheKey("b.ts", "x", "y"));
  });

  test("inline requests stop reading once there is enough", async () => {
    let chunks = 0;
    const assist = createAssist();
    assist.configure({ stream: async function* () { for (let i = 0; i < 1000; i++) { chunks++; yield `line ${i}\n`; } } });
    const out = await assist.complete({ path: "a.ts", language: "typescript", prefix: "x", suffix: "" }, new AbortController().signal);
    assert.ok(out.split("\n").length <= MAX_SUGGESTION_LINES + 3);
    assert.ok(chunks < 20, `stopped after ${chunks} chunks, not 1000`);
    assist.configure({ stream: null });
    assert.equal(await assist.complete({ path: "a.ts", language: "typescript", prefix: "x", suffix: "" }, new AbortController().signal), "", "no model: nothing, no error");
    assert.equal(assist.inline, false, "and inline suggestions are off");
  });
});

describe("autocorrect", () => {
  test("common keyword typos, never your own names", () => {
    const fix = (w: string, l: "typescript" | "python" = "typescript") => autocorrectWord(w, l, new Set());
    assert.deepEqual(["fucntion", "retrun", "cosnt", "improt", "lenght", "awiat", "fasle"].map((w) => fix(w)), ["function", "return", "const", "import", "length", "await", "false"]);
    assert.deepEqual(["cast", "sell", "thus", "myVar", "data", "item"].map((w) => fix(w)), [null, null, null, null, null, null]);
    assert.equal(fix("slef", "python"), "self");
    assert.equal(fix("retrun", "markdown" as never), null, "only in code");
  });

  // A real editor state with the assistant's extensions; typing is a user "input.type" transaction.
  const hooks = createAssist();
  const adapter = editorAdapter(createSink(), hooks);
  const type = (s: EditorState, text: string) => s.update({ changes: { from: s.doc.length, insert: text }, selection: { anchor: s.doc.length + text.length }, userEvent: "input.type" }).state;

  test("corrects when the word is finished, and Ctrl/Cmd+Z brings the typo back", () => {
    hooks.configure({ autocorrect: true });
    let s = adapter.create("a.ts", "function f() {\n  ");
    s = type(s, "retrun");
    assert.match(s.doc.toString(), /retrun$/, "not while still typing the word");
    s = type(s, " ");
    assert.match(s.doc.toString(), /return $/);
    let undone = s;
    undo({ state: s, dispatch: (tr) => { undone = tr.state; } });
    assert.equal(undone.doc.toString(), "function f() {\n  retrun", "undo brings back exactly what was typed");
  });

  test("not in strings or comments, not for words used elsewhere, not when turned off", () => {
    hooks.configure({ autocorrect: true });
    assert.match(type(type(adapter.create("a.ts", 'const s = "'), "retrun"), " ").doc.toString(), /"retrun $/);
    assert.match(type(type(adapter.create("a.ts", "// "), "retrun"), " ").doc.toString(), /retrun $/);
    assert.match(type(type(adapter.create("a.ts", "const retrun = 1;\n"), "retrun"), ";").doc.toString(), /retrun;$/);
    hooks.configure({ autocorrect: false });
    assert.match(type(type(adapter.create("a.ts", ""), "retrun"), " ").doc.toString(), /retrun $/);
  });
});

describe("ghost text", () => {
  const s0 = EditorState.create({ doc: "const x = ", extensions: [ghostField] });
  const withGhost = s0.update({ effects: setGhost.of({ pos: 10, text: "items.length;" }) }).state;

  test("typing what it says keeps the rest; anything else dismisses it", () => {
    const typed = withGhost.update({ changes: { from: 10, insert: "ite" } }).state;
    assert.deepEqual(typed.field(ghostField), { pos: 13, text: "ms.length;" });
    assert.equal(withGhost.update({ changes: { from: 10, insert: "z" } }).state.field(ghostField), null);
    assert.equal(withGhost.update({ selection: { anchor: 2 } }).state.field(ghostField), null, "moving away dismisses");
    assert.equal(withGhost.update({ changes: { from: 10, insert: "items.length;" } }).state.field(ghostField), null, "fully typed: gone");
  });
});
