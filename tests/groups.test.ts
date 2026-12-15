import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { javascript } from "@codemirror/lang-javascript";
import { python } from "@codemirror/lang-python";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState, Transaction } from "@codemirror/state";
import { filePath, mirrored } from "../lib/code/cm";
import { activateInGroup, closeGroup, closeInGroup, focus, focusedPath, moveTab, NO_SPLIT, openInFocused, reconcile, split, splitNew } from "../lib/code/groups";
import { symbolPath } from "../lib/code/symbols";

describe("editor groups", () => {
  test("split opens a second group with the file, focused; again adds to it; splitNew opens a third", () => {
    let g = split(NO_SPLIT, "a.ts");
    assert.deepEqual(g, { splits: [{ tabs: ["a.ts"], active: "a.ts" }], focus: 1, dir: "row" });
    g = split(g, "b.ts", "column");
    assert.deepEqual(g.splits[0], { tabs: ["a.ts", "b.ts"], active: "b.ts" });
    assert.equal(g.dir, "column");
    g = splitNew(g, "c.ts");
    assert.equal(g.splits.length, 2);
    assert.equal(g.focus, 2);
    assert.deepEqual(g.splits[1], { tabs: ["c.ts"], active: "c.ts" });
    assert.equal(split(NO_SPLIT, null), NO_SPLIT, "nothing to split");
  });

  test("opening a file goes to the focused group", () => {
    const g = split(NO_SPLIT, "a.ts");
    assert.deepEqual(openInFocused(g, "c.ts").splits[0]?.tabs, ["a.ts", "c.ts"]);
    assert.equal(openInFocused(focus(g, 0), "c.ts").splits[0]?.tabs.length, 1, "the first group shows it on its own");
  });

  test("closing in a split group only leaves that group; its last tab closes the group", () => {
    let g = split(split(NO_SPLIT, "a.ts"), "b.ts");
    g = closeInGroup(g, 1, "b.ts");
    assert.deepEqual(g.splits[0], { tabs: ["a.ts"], active: "a.ts" });
    g = closeInGroup(g, 1, "a.ts");
    assert.deepEqual(g, { splits: [], focus: 0, dir: "row" });
  });

  test("moving tabs between groups", () => {
    let g = splitNew(split(NO_SPLIT, "a.ts"), "b.ts");
    g = moveTab(g, 1, 2, "a.ts");
    assert.equal(g.splits.length, 1);
    assert.deepEqual(g.splits[0].tabs, ["b.ts", "a.ts"]);
    assert.equal(g.focus, 1);
    g = moveTab(g, 1, 0, "a.ts");
    assert.equal(g.focus, 0);
    assert.deepEqual(g.splits[0].tabs, ["b.ts"]);
  });

  test("files closed in the first group or deleted leave split groups; renames follow", () => {
    const g = split(split(NO_SPLIT, "src/a.ts"), "src/b.ts");
    assert.deepEqual(reconcile(g, ["src/a.ts"]).splits[0], { tabs: ["src/a.ts"], active: "src/a.ts" });
    assert.equal(reconcile(g, []).splits.length, 0);
    assert.deepEqual(reconcile(g, ["lib/a.ts", "lib/b.ts"], { from: "src", to: "lib" }).splits[0], { tabs: ["lib/a.ts", "lib/b.ts"], active: "lib/b.ts" });
    assert.equal(reconcile(g, ["src/a.ts", "src/b.ts"]), g, "unchanged keeps the same object");
  });

  test("the focused file is what save, find and format act on", () => {
    const g = activateInGroup(split(split(NO_SPLIT, "a.ts"), "b.ts"), 1, "a.ts");
    assert.equal(focusedPath(g, "first.ts"), "a.ts");
    assert.equal(focusedPath(focus(g, 0), "first.ts"), "first.ts");
    assert.equal(focusedPath(closeGroup(g, 1), "first.ts"), "first.ts");
    assert.equal(focus(NO_SPLIT, 1).focus, 0, "no second group to focus");
  });
});

describe("the same file in two groups", () => {
  test("edits in one view are applied to the other's own state; copies are never copied back", () => {
    const make = () => EditorState.create({ doc: "const a = 1;\n", extensions: [filePath.of("a.ts")] });
    let left = make();
    let right = make();
    right = right.update({ selection: { anchor: 3 } }).state; // the right view has its own cursor
    const edit = left.update({ changes: { from: 13, insert: "const b = 2;\n" } });
    left = edit.state;
    // What EditorPane does for the other view: same file, same text before the change -> apply the same changes.
    assert.equal(edit.state.facet(filePath), right.facet(filePath));
    assert.ok(edit.startState.doc.eq(right.doc));
    const copy = right.update({ changes: edit.changes, annotations: [mirrored.of(true), Transaction.addToHistory.of(false)] });
    right = copy.state;
    assert.equal(right.doc.toString(), left.doc.toString());
    assert.equal(right.selection.main.head, 3, "the right view kept its cursor");
    assert.equal(copy.annotation(mirrored), true, "marked, so the left view ignores it");
  });
});

describe("breadcrumb symbols", () => {
  const at = (doc: string, lang: "js" | "py", marker: string) => {
    const s = EditorState.create({ doc, extensions: [lang === "js" ? javascript({ typescript: true }) : python()] });
    ensureSyntaxTree(s, s.doc.length, 5000);
    return symbolPath(s, doc.indexOf(marker)).map((c) => `${c.kind}:${c.name}`);
  };

  test("class › method › named function; anonymous callbacks are skipped", () => {
    const js = "class Cart {\n  add(item) {\n    const total = () => {\n      return 1;\n    };\n  }\n}\nfunction outer() { [1].map((x) => x + 1); }\n";
    assert.deepEqual(at(js, "js", "return 1"), ["class:Cart", "method:add", "function:total"]);
    assert.deepEqual(at(js, "js", "x + 1"), ["function:outer"]);
    assert.deepEqual(at(js, "js", "class Cart"), []);
  });

  test("Python classes and methods", () => {
    assert.deepEqual(at("class Shop:\n    def buy(self):\n        pass\n\ndef main():\n    pass\n", "py", "pass"), ["class:Shop", "method:buy"]);
    assert.deepEqual(at("def main():\n    return 2\n", "py", "return 2"), ["function:main"]);
  });
});
