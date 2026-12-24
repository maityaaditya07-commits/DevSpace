import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { javascript } from "@codemirror/lang-javascript";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState, Text, type StateCommand } from "@codemirror/state";
import { cleanSettings } from "../lib/code/editor-settings";
import { eventKey, formatKeys, KeyMatcher, resolveBindings } from "../lib/code/keybindings";
import { caseCommand, changeCase, joinLines, removeDuplicates, sortAscending, sortDescending, trimLines } from "../lib/code/lines";
import { bracketDepths, enclosingLines, guideWidth, indentOf, stickyLines } from "../lib/code/scenery";

const doc = (s: string) => Text.of(s.split("\n"));

describe("seeing the structure", () => {
  test("brackets know how deep they are; ones in strings don't count", () => {
    const text = 'f([1, { a: "(" }]);';
    const state = EditorState.create({ doc: text, extensions: javascript() });
    ensureSyntaxTree(state, text.length, 1000);
    assert.deepEqual(bracketDepths(state, 0, text.length).map((b) => text[b.from] + b.depth), ["(0", "[1", "{2", "}2", "]1", ")0"]);
  });

  test("indentation in columns, and blank lines inside a block", () => {
    assert.equal(indentOf("  \tx", 4), 4);
    assert.equal(indentOf("   ", 4), null);
    const d = doc("a {\n    b\n\n    c\n}\n\nd");
    assert.equal(guideWidth(d, 3, 4), 4);
    assert.equal(guideWidth(d, 6, 4), 0);
  });

  test("the lines around a place, outermost first", () => {
    const js = doc("class A {\n  // note\n  run(\n    a,\n  ) {\n    if (a) {\n      go();\n\n      stop();\n    }\n  }\n}\nlast();");
    assert.deepEqual(enclosingLines(js, 9, 2), [1, 3, 6]);
    assert.deepEqual(enclosingLines(js, 13, 2), []);
    const py = doc("def f():\n    # note\n    for x in y:\n        print(x)\n    return 1");
    assert.deepEqual(enclosingLines(py, 4, 4), [1, 3]);
    assert.deepEqual(enclosingLines(py, 5, 4), [1]);
  });

  test("sticky lines leave room for each other", () => {
    const js = doc(["class A {", "  run() {", ...Array.from({ length: 20 }, () => "    x();"), "  }", "}", "end();"].join("\n"));
    const at = (top: number) => stickyLines(js, (row) => Math.min(js.lines, top + row), 2);
    assert.deepEqual(at(1), []);
    assert.deepEqual(at(5), [1, 2]);
    assert.deepEqual(at(25), []);
  });

  test("the new settings are on until you turn them off", () => {
    const s = cleanSettings({ stickyScroll: false });
    assert.deepEqual([s.stickyScroll, s.bracketColors, s.indentGuides], [false, true, true]);
  });
});

describe("line tools", () => {
  const run = (cmd: StateCommand, text: string, ...ranges: [number, number][]) => {
    let state = EditorState.create({ doc: text, extensions: EditorState.allowMultipleSelections.of(true), selection: ranges.length ? EditorSelection.create(ranges.map(([a, b]) => EditorSelection.range(a, b))) : undefined });
    const done = cmd({ state, dispatch: (tr) => { state = tr.state; } });
    return { text: state.doc.toString(), done, picked: state.selection.ranges.map((r) => state.sliceDoc(r.from, r.to)) };
  };

  test("sort: numbers in order, the whole file without a selection, only the chosen lines with one", () => {
    assert.equal(run(sortAscending, "b10\nb9\na\n").text, "a\nb9\nb10\n");
    assert.equal(run(sortDescending, "a\nc\nb").text, "c\nb\na");
    const part = run(sortAscending, "z\nc\nb\na", [2, 6]); // ends at the start of "a"
    assert.equal(part.text, "z\nb\nc\na");
    assert.deepEqual(part.picked, ["b\nc"]);
    assert.equal(run(sortAscending, "a\nb").done, false);
  });

  test("duplicates, trailing spaces, joining", () => {
    assert.equal(run(removeDuplicates, "a\nb\na\nb\nc").text, "a\nb\nc");
    assert.equal(run(trimLines, "a  \n  b\t\nc").text, "a\n  b\nc");
    assert.equal(run(joinLines, "one\n    two\nthree", [0, 0]).text, "one two\nthree");
    assert.equal(run(joinLines, "one\ntwo\n\nthree", [0, 13]).text, "one two three");
    assert.equal(run(joinLines, "last", [0, 0]).done, false);
  });

  test("case", () => {
    assert.deepEqual((["upper", "lower", "title", "camel", "snake", "kebab"] as const).map((c) => changeCase("getHTTPData now", c)), ["GETHTTPDATA NOW", "gethttpdata now", "Gethttpdata Now", "getHttpDataNow", "get_http_data_now", "get-http-data-now"]);
    assert.equal(changeCase("  user name\n  user_id", "camel"), "  userName\n  userId");
    assert.equal(run(caseCommand("upper"), "say hi", [5, 5]).text, "say HI");
    assert.equal(run(caseCommand("snake"), "aB cD", [0, 2], [3, 5]).text, "a_b c_d");
  });
});

test("the space bar can be part of a shortcut", () => {
  const e = { key: " ", code: "Space", metaKey: true, ctrlKey: false, altKey: false, shiftKey: true };
  assert.equal(eventKey(e), "space");
  assert.equal(new KeyMatcher(resolveBindings(null, true), true).press(e), "signature");
  assert.equal(formatKeys("mod+shift+space", true), "⇧⌘Space");
});
