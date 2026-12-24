import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { changedPart, foldRows, lineMarks, sideRows } from "../lib/code/changes";
import { diffLines } from "../lib/diff";
import { gitAdd, gitCommit, gitDiscard, gitStage, gitUnstage, NO_GIT, status } from "../lib/git";

describe("comparing two versions", () => {
  const before = "a\nb\nc\nd";
  const after = "a\nB\nc\nd\ne";
  test("side by side, the lines match up and every line appears once", () => {
    const rows = sideRows(diffLines(before, after));
    assert.deepEqual(rows.map((r) => `${r.left?.n ?? "-"}${r.left?.text ?? ""}|${r.right?.n ?? "-"}${r.right?.text ?? ""}${r.changed ? "*" : ""}`), ["1a|1a", "2b|2B*", "3c|3c", "4d|4d", "-|5e*"]);
  });
  test("long unchanged stretches fold away", () => {
    const rows = [0, 0, 0, 0, 1, 0, 0, 0, 0, 0];
    assert.deepEqual(foldRows(rows, (r) => r === 1, 1), [3, 0, 1, 0, 4]);
    assert.deepEqual(foldRows([0, 0], (r) => r === 1), [2]);
  });
  test("marks beside the line numbers", () => {
    const marks = (a: string, b: string) => [...lineMarks(a, b)].map(([n, m]) => `${n}:${m}`);
    assert.deepEqual(marks(before, after), ["2:changed", "5:added"]);
    assert.deepEqual(marks("a\nb\nc", "a\nc"), ["1:deleted"]);
    assert.deepEqual(marks("a\nb", "b"), ["0:deleted"]);
    assert.deepEqual(marks("x", "x"), []);
  });
  test("the changed part of a line", () => {
    assert.deepEqual(changedPart("let a = 1;", "let a = 22;"), { a: [8, 9], b: [8, 10] });
    assert.deepEqual(changedPart("aa", "aaa"), { a: [2, 2], b: [2, 3] });
  });
});

describe("Git in a browser session", () => {
  const first = gitCommit({ ...NO_GIT, init: true }, { "a.js": "1", "b.js": "1" }, "first", true).git;
  const files = { "a.js": "2", "c.js": "new" };
  const names = (s: ReturnType<typeof status>) => [s.staged.map((c) => c.path), s.unstaged.map((c) => c.path)];
  test("stage and unstage one file at a time", () => {
    let g = gitStage(first, files, "a.js");
    assert.deepEqual(names(status(g, files)), [["a.js"], ["b.js", "c.js"]]);
    g = gitStage(g, files, "b.js"); // a deletion
    assert.deepEqual(names(status(g, files)), [["a.js", "b.js"], ["c.js"]]);
    g = gitUnstage(gitUnstage(g, "b.js"), "a.js");
    assert.equal(g.index, null, "nothing staged is the same as never staging");
    const done = gitCommit(gitStage(first, files, "a.js"), files, "one").git;
    assert.deepEqual(done.commits[1].files, { "a.js": "2", "b.js": "1" }, "only what was staged is committed");
  });
  test("discard puts back the staged or committed version", () => {
    assert.deepEqual(gitDiscard(first, files, "a.js"), { "a.js": "1", "c.js": "new" });
    assert.deepEqual(gitDiscard(first, files, "b.js"), { ...files, "b.js": "1" });
    assert.deepEqual(gitDiscard(first, files, "c.js"), { "a.js": "2" });
    assert.deepEqual(gitDiscard(gitAdd(first, files), { ...files, "a.js": "3" }, "a.js"), files);
  });
});
