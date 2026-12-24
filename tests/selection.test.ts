import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { markdown } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState, type Extension, type StateCommand } from "@codemirror/state";
import { createSink, editorAdapter } from "../lib/code/cm";
import { findDefinitions } from "../lib/code/definition";
import { selectAllMatches, selectNextMatch } from "../lib/code/multi";
import { fileSymbols } from "../lib/code/symbols";

const run = (state: EditorState, command: StateCommand) => {
  let next = state;
  const done = command({ state, dispatch: (tr) => { next = tr.state; } });
  return { state: next, done };
};
const picked = (s: EditorState) => s.selection.ranges.map((r) => r.from);

describe("several cursors", () => {
  // Through the IDE's own editor setup, so this also proves it allows more than one selection.
  const make = (doc: string, at: number) => editorAdapter(createSink()).create("a.js", doc).update({ selection: EditorSelection.cursor(at) }).state;

  test("first the word, then the next match, around the end, until all are selected", () => {
    let s = make("one two one three one", 8);
    s = run(s, selectNextMatch).state;
    assert.equal(s.sliceDoc(s.selection.main.from, s.selection.main.to), "one");
    s = run(s, selectNextMatch).state;
    assert.deepEqual(picked(s), [8, 18]);
    s = run(s, selectNextMatch).state;
    assert.deepEqual(picked(s), [0, 8, 18]);
    assert.equal(run(s, selectNextMatch).done, false);
    const typed = s.update(s.replaceSelection("1")).state;
    assert.equal(typed.doc.toString(), "1 two 1 three 1");
  });

  test("all matches at once; nothing happens on empty space", () => {
    assert.deepEqual(picked(run(make("a b a b a", 0), selectAllMatches).state), [0, 4, 8]);
    assert.equal(run(make("  ", 1), selectNextMatch).done, false);
  });
});

describe("symbols in a file (@ in Go to File)", () => {
  const list = (doc: string, lang: Extension) => fileSymbols(EditorState.create({ doc, extensions: [lang] })).map((s) => `${"  ".repeat(s.depth)}${s.kind} ${s.name}`);
  test("JavaScript, CSS, Markdown and HTML", () => {
    assert.deepEqual(list("class Cart {\n  add() {}\n}\nconst go = () => {};\nfunction end() {}\n", javascript()), ["class Cart", "  method add", "function go", "function end"]);
    assert.deepEqual(list("body { margin: 0; }\n.a,\n.b > c { color: red; }\n", css()), ["rule body", "rule .a, .b > c"]);
    assert.deepEqual(list("# Title\n\ntext\n\n## Part ##\n", markdown()), ["heading Title", "  heading Part"]);
    assert.deepEqual(list('<main id="top"><p>x</p></main>', html()), ["id #top"]);
  });
});

describe("files keep their line endings", () => {
  test("Windows line endings survive editing, saving and comparing", () => {
    const a = editorAdapter(createSink());
    const s = a.create("a.js", "one\r\ntwo\r\n");
    assert.equal(a.text(s), "one\r\ntwo\r\n");
    assert.equal(a.equals(s, "one\r\ntwo\r\n"), true);
    const edited = s.update({ changes: { from: 0, insert: "zero\n" } }).state;
    assert.equal(a.text(edited), "zero\r\none\r\ntwo\r\n");
    assert.equal(a.text(a.replace(edited, "x\r\ny\n")), "x\r\ny\r\n");
    assert.equal(a.text(a.create("b.js", "one\ntwo")), "one\ntwo");
  });
});

describe("finding a definition in a browser session", () => {
  test("functions, variables, methods, CSS and HTML ids; the open file first", () => {
    const files = { "a.js": "import { go } from './b.js';\ngo();\nconst total = 1;\nclass A {\n  save(x) {\n  }\n}\n", "b.js": "export function go() {}\nexport async function other() {}\n", "s.css": ".card:hover { a: b }\n", "i.html": '<div id="top"></div>', "p.py": "def go():\n  pass\n" };
    const at = (name: string, from = "a.js") => findDefinitions(files, name, from).map((d) => `${d.path}:${d.line}:${d.col}`);
    assert.deepEqual(at("go"), ["b.js:1:17", "p.py:1:5"]);
    assert.deepEqual(at("go", "p.py"), ["p.py:1:5", "b.js:1:17"]);
    assert.deepEqual([at("total"), at("save"), at("card"), at("top"), at("nothing"), at("a(b")], [["a.js:3:7"], ["a.js:5:3"], ["s.css:1:2"], ["i.html:1:10"], [], []]);
  });
});
