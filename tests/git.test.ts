import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { before, describe, test } from "node:test";
import * as g from "../local/git.ts";
import { FsError } from "../local/paths.ts";

const ID = { GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "t@example.com" };
let base: string;
before(() => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), "devspace-git-")));
  Object.assign(process.env, ID, { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(base, "gitconfig") });
  writeFileSync(path.join(base, "gitconfig"), "[init]\n\tdefaultBranch = main\n");
});

let n = 0;
function repo(files: Record<string, string> = { "a.txt": "a\n" }, commit = true) {
  const dir = path.join(base, `r${++n}`);
  mkdirSync(dir);
  execFileSync("git", ["init", "-q"], { cwd: dir });
  for (const [p, c] of Object.entries(files)) write(dir, p, c);
  if (commit) {
    sh(dir, "add", "-A");
    sh(dir, "commit", "-qm", "init");
  }
  return dir;
}
const write = (dir: string, p: string, c: string) => {
  mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
  writeFileSync(path.join(dir, p), c);
};
const read = (dir: string, p: string) => readFileSync(path.join(dir, p), "utf8");
const sh = (dir: string, ...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
const fails = (code: string) => (e: unknown) => e instanceof FsError && e.code === code;
const st = async (dir: string) => {
  const s = await g.status(dir);
  assert.ok(s.repo);
  return s;
};

describe("git status", () => {
  test("not a repository; init", async () => {
    const dir = path.join(base, "plain");
    mkdirSync(dir);
    assert.deepEqual(await g.status(dir), { repo: false });
    await g.init(dir);
    const s = await st(dir);
    assert.equal(s.head, null, "no commits yet");
    await assert.rejects(g.init(dir), fails("exists"));
  });

  test("modified, staged, untracked, deleted, renamed, branch", async () => {
    const dir = repo({ "a.txt": "a\n", "b.txt": "b\n", "c.txt": "c\n", "old name.txt": "x\n" });
    write(dir, "a.txt", "a2\n");
    write(dir, "b.txt", "b2\n");
    sh(dir, "add", "b.txt");
    rmSync(path.join(dir, "c.txt"));
    write(dir, "new folder/n.txt", "n\n");
    sh(dir, "mv", "old name.txt", "new name.txt");
    const s = await st(dir);
    assert.equal(s.branch, "main");
    assert.ok(s.head);
    const by = Object.fromEntries(s.files.map((f) => [f.path, f]));
    assert.deepEqual([by["a.txt"].index, by["a.txt"].worktree, by["a.txt"].unstaged, by["a.txt"].staged], [".", "M", true, false]);
    assert.deepEqual([by["b.txt"].index, by["b.txt"].staged], ["M", true]);
    assert.equal(by["c.txt"].worktree, "D");
    assert.equal(by["new folder/n.txt"].untracked, true, "spaces and untracked folders");
    assert.equal(by["new name.txt"].origPath, "old name.txt");
    assert.equal(by["new name.txt"].index, "R");
  });

  test("a folder inside a larger repository: paths are relative to the folder", async () => {
    const dir = repo({ "top.txt": "t\n", "app/src/x.ts": "x\n" });
    write(dir, "app/src/x.ts", "x2\n");
    write(dir, "top.txt", "t2\n");
    const s = await st(path.join(dir, "app"));
    assert.equal(s.outsideRoot, true);
    assert.deepEqual(s.files.map((f) => f.path), ["src/x.ts"], "changes outside the folder are not shown");
    await g.stage(path.join(dir, "app"), ["src/x.ts"]);
    assert.equal((await st(path.join(dir, "app"))).files[0].staged, true);
  });
});

describe("staging and committing", () => {
  test("stage, unstage, commit; nothing staged and empty messages are refused", async () => {
    const dir = repo();
    write(dir, "a.txt", "changed\n");
    write(dir, "new.txt", "new\n");
    await assert.rejects(g.commit(dir, "msg"), fails("nothing_staged"));
    await g.stage(dir, ["a.txt", "new.txt"]);
    assert.ok((await st(dir)).files.every((f) => f.staged));
    await g.unstage(dir, ["new.txt"]);
    assert.equal((await st(dir)).files.find((f) => f.path === "new.txt")?.untracked, true);
    await assert.rejects(g.commit(dir, "   "), fails("bad_request"));
    const c = await g.commit(dir, "Change a\n\nDetails");
    assert.equal(c.subject, "Change a");
    assert.equal(sh(dir, "log", "-1", "--format=%s").trim(), "Change a", "a real commit in the repository");
    assert.deepEqual((await st(dir)).files.map((f) => f.path), ["new.txt"]);
  });

  test("before the first commit, unstaging works too", async () => {
    const dir = repo({ "a.txt": "a" }, false);
    await g.stage(dir, ["a.txt"]);
    await g.unstage(dir, ["a.txt"]);
    assert.equal((await st(dir)).files[0].untracked, true);
  });

  test("a missing Git identity gets a clear instruction", async () => {
    const dir = repo();
    write(dir, "a.txt", "x\n");
    await g.stage(dir, ["a.txt"]);
    const saved = { ...process.env };
    for (const k of Object.keys(ID)) delete process.env[k];
    writeFileSync(path.join(base, "strict-gitconfig"), "[user]\n\tuseConfigOnly = true\n"); // no guessing from the system user name
    process.env.GIT_CONFIG_GLOBAL = path.join(base, "strict-gitconfig");
    try {
      await assert.rejects(g.commit(dir, "x"), (e: unknown) => e instanceof FsError && e.code === "identity" && /git config --global user.name/.test(e.message));
    } finally {
      Object.assign(process.env, saved);
    }
  });
});

describe("branches and conflicts", () => {
  test("create, switch, list; invalid names and lost work are refused", async () => {
    const dir = repo();
    await g.switchBranch(dir, "feature/x", { create: true });
    assert.equal((await st(dir)).branch, "feature/x");
    await assert.rejects(g.switchBranch(dir, "bad..name", { create: true }), fails("bad_request"));
    await assert.rejects(g.switchBranch(dir, "--force"), fails("bad_request"));
    write(dir, "a.txt", "feature\n");
    await g.stage(dir, ["a.txt"]);
    await g.commit(dir, "feature change");
    await g.switchBranch(dir, "main");
    write(dir, "a.txt", "uncommitted\n");
    await assert.rejects(g.switchBranch(dir, "feature/x"), fails("dirty"));
    assert.equal(read(dir, "a.txt"), "uncommitted\n", "nothing was lost");
    const list = await g.branches(dir);
    assert.deepEqual(list.filter((b) => !b.remote).map((b) => [b.name, b.current]).sort(), [["feature/x", false], ["main", true]]);
  });

  test("merge conflicts are detected; commit is refused until resolved", async () => {
    const dir = repo();
    sh(dir, "switch", "-qc", "other");
    write(dir, "a.txt", "theirs\n");
    sh(dir, "commit", "-qam", "theirs");
    sh(dir, "switch", "-q", "main");
    write(dir, "a.txt", "ours\n");
    sh(dir, "commit", "-qam", "ours");
    try { sh(dir, "merge", "other"); } catch { /* conflict */ }
    const s = await st(dir);
    assert.equal(s.operation, "merge");
    assert.deepEqual(s.files.filter((f) => f.conflicted).map((f) => f.path), ["a.txt"]);
    assert.equal(g.hasMarkers(read(dir, "a.txt")), true);
    await assert.rejects(g.commit(dir, "merge"), fails("conflicts"));
    write(dir, "a.txt", "both\n");
    assert.equal(g.hasMarkers("both\n"), false);
    await g.stage(dir, ["a.txt"]);
    await g.commit(dir, "Merge other");
    assert.equal((await st(dir)).operation, null);
  });

  test("the files of a commit, and a file as it was then", async () => {
    const dir = repo({}, false);
    writeFileSync(path.join(dir, "a.txt"), "1\n");
    await g.stage(dir, ["a.txt"]);
    const one = await g.commit(dir, "one");
    writeFileSync(path.join(dir, "a.txt"), "2\n");
    writeFileSync(path.join(dir, "b c.txt"), "new\n");
    await g.stage(dir, ["a.txt", "b c.txt"]);
    const two = await g.commit(dir, "two");
    assert.deepEqual(await g.commitFiles(dir, two.hash), [{ path: "a.txt", change: "M" }, { path: "b c.txt", change: "A" }]);
    assert.deepEqual(await g.commitFiles(dir, one.hash), [{ path: "a.txt", change: "A" }]);
    assert.deepEqual([await g.show(dir, "a.txt", `${two.hash}^`), await g.show(dir, "a.txt", two.hash), await g.show(dir, "a.txt", `${one.hash}^`)], ["1\n", "2\n", null]);
    await assert.rejects(g.show(dir, "a.txt", "--output=x"), /Unknown version/);
    await assert.rejects(g.commitFiles(dir, "HEAD; ls"), /Unknown commit/);
  });

  test("file versions for diffs: HEAD and staged", async () => {
    const dir = repo({ "a.txt": "head\n" });
    write(dir, "a.txt", "staged\n");
    await g.stage(dir, ["a.txt"]);
    write(dir, "a.txt", "working\n");
    assert.equal(await g.show(dir, "a.txt", "HEAD"), "head\n");
    assert.equal(await g.show(dir, "a.txt", "index"), "staged\n");
    assert.equal(await g.show(dir, "missing.txt", "HEAD"), null);
    await g.discard(dir, ["a.txt"]);
    assert.equal(read(dir, "a.txt"), "staged\n", "discard goes back to the staged version");
  });
});

describe("checkpoints", () => {
  test("a checkpoint captures the folder without touching branch, staging or files", async () => {
    const dir = repo({ "a.txt": "a\n", ".gitignore": "node_modules\n" });
    write(dir, "a.txt", "work in progress\n");
    write(dir, "b.txt", "staged\n");
    sh(dir, "add", "b.txt");
    write(dir, "node_modules/big.js", "ignored\n");
    const before = { status: sh(dir, "status", "--porcelain"), head: sh(dir, "rev-parse", "HEAD"), log: sh(dir, "log", "--oneline") };
    const cp = await g.createCheckpoint(dir, "Before: add login");
    assert.deepEqual({ status: sh(dir, "status", "--porcelain"), head: sh(dir, "rev-parse", "HEAD"), log: sh(dir, "log", "--oneline") }, before);
    assert.equal(read(dir, "a.txt"), "work in progress\n");
    assert.equal(sh(dir, "show", `${cp.commit}:a.txt`), "work in progress\n");
    assert.throws(() => sh(dir, "show", `${cp.commit}:node_modules/big.js`), "ignored files are not copied");
    assert.equal((await g.listCheckpoints(dir))[0].label, "Before: add login");
  });

  test("restore brings files back, moves new files to the trash, and can itself be undone", async () => {
    const dir = repo({ "a.txt": "a\n", "keep.txt": "k\n", "gone.txt": "g\n" });
    write(dir, "a.txt", "checkpointed\n");
    const cp = await g.createCheckpoint(dir, "cp");
    write(dir, "a.txt", "agent broke it\n");
    rmSync(path.join(dir, "gone.txt"));
    write(dir, "src/new.ts", "created later\n");
    const changes = await g.checkpointChanges(dir, cp.id);
    assert.deepEqual(changes.sort((x, y) => x.path.localeCompare(y.path)), [{ path: "a.txt", change: "M" }, { path: "gone.txt", change: "D" }, { path: "src/new.ts", change: "A" }]);
    const trashed: string[] = [];
    const r = await g.restoreCheckpoint(dir, cp.id, async (rel) => { trashed.push(rel); rmSync(path.join(dir, rel)); });
    assert.equal(read(dir, "a.txt"), "checkpointed\n");
    assert.equal(read(dir, "gone.txt"), "g\n");
    assert.deepEqual(trashed, ["src/new.ts"]);
    assert.equal(existsSync(path.join(dir, "src/new.ts")), false);
    assert.equal(sh(dir, "show", `refs/devspace/checkpoints/${r.before}:a.txt`), "agent broke it\n", "the state before restoring was saved");
    assert.deepEqual(await g.checkpointChanges(dir, cp.id), []);
    await assert.rejects(g.restoreCheckpoint(dir, "../../HEAD", async () => {}), fails("bad_request"));
  });
});

describe("parts, tags and moving commits", () => {
  const lines = (...x: string[]) => `${x.join("\n")}\n`;

  test("one block or one line is staged; the rest waits", async () => {
    const dir = repo({ "a.txt": lines("1", "2", "3", "4", "5", "6") });
    write(dir, "a.txt", lines("one", "2", "3", "4", "five", "6", "seven"));
    const { sideRows, blocksOf, takeRows, rowsAt } = await import("../lib/code/changes");
    const { diffLines } = await import("../lib/diff");
    const index = (await g.show(dir, "a.txt", "index"))!;
    const rows = sideRows(diffLines(index, read(dir, "a.txt")));
    const ids = blocksOf(rows);
    assert.deepEqual([...new Set(ids)], [0, -1, 1, 2]);
    await g.stageText(dir, "a.txt", takeRows(rows, (_, i) => ids[i] === 0), index);
    assert.equal(sh(dir, "show", ":a.txt"), lines("one", "2", "3", "4", "5", "6"));
    assert.equal(read(dir, "a.txt"), lines("one", "2", "3", "4", "five", "6", "seven"), "the file itself is untouched");
    const f = (await st(dir)).files[0];
    assert.deepEqual([f.staged, f.unstaged], [true, true]);
    await assert.rejects(g.stageText(dir, "a.txt", "x", index), fails("changed"));
    // by the lines of the newer text
    assert.deepEqual([...rowsAt(rows, 5, 5)].map((i) => rows[i].right?.text), ["five"]);
    assert.equal(rowsAt(rows, 2, 4).size, 0);
    const gone = sideRows(diffLines("a\nb\nc", "a\nc"));
    assert.deepEqual([...rowsAt(gone, 1, 1)].map((i) => gone[i].left?.text), ["b"]);
  });

  test("new files, other encodings and links are only staged whole; scripts stay executable", async () => {
    const dir = repo({ "run.sh": "a\n" }, false);
    sh(dir, "add", "-A");
    sh(dir, "update-index", "--chmod=+x", "run.sh");
    sh(dir, "commit", "-qm", "init");
    await g.stageText(dir, "run.sh", "b\n", "a\n");
    assert.match(sh(dir, "ls-files", "-s", "run.sh"), /^100755/);
    write(dir, "new.txt", "x");
    await assert.rejects(g.stageText(dir, "new.txt", "x", null), fails("bad_request"));
    await assert.rejects(g.stageText(dir, "run.sh", "caf\uFFFD", "b\n"), fails("not_text"));
  });

  test("a folder inside a larger repository", async () => {
    const dir = repo({ "app/a.txt": "1\n" });
    await g.stageText(path.join(dir, "app"), "a.txt", "2\n", "1\n");
    assert.equal(sh(dir, "show", ":app/a.txt"), "2\n");
  });

  test("tags", async () => {
    const dir = repo();
    const head = sh(dir, "rev-parse", "HEAD").trim();
    await g.createTag(dir, "v1.0.0", "HEAD", "First\n\nmore");
    await g.createTag(dir, "plain", head);
    const list = (await g.tags(dir)).sort((a, b) => a.name.localeCompare(b.name));
    assert.deepEqual(list.map((t) => [t.name, t.message, head.startsWith(t.commit)]), [["plain", "", true], ["v1.0.0", "First", true]]);
    for (const bad of ["", "-d", "a b", "x..y"]) await assert.rejects(g.createTag(dir, bad), fails("bad_request"));
    await assert.rejects(g.createTag(dir, "ok", "nowhere"), fails("not_found"));
    await assert.rejects(g.createTag(dir, "plain"), fails("git"));
    await g.deleteTag(dir, "plain");
    assert.deepEqual((await g.tags(dir)).map((t) => t.name), ["v1.0.0"]);
  });

  const forked = () => {
    const dir = repo({ "a.txt": "base\n" });
    sh(dir, "switch", "-qc", "side");
    write(dir, "a.txt", "side\n");
    sh(dir, "commit", "-qam", "side work");
    sh(dir, "switch", "-q", "main");
    write(dir, "b.txt", "b\n");
    sh(dir, "add", "-A");
    sh(dir, "commit", "-qm", "main work");
    return dir;
  };

  test("merge, rebase, cherry-pick and revert", async () => {
    let dir = forked();
    assert.equal((await g.operate(dir, "merge", "start", "side")).conflicts, false);
    assert.equal(sh(dir, "log", "-1", "--format=%s").trim(), "Merge branch 'side'");
    dir = forked();
    const side = sh(dir, "rev-parse", "side").trim();
    await g.operate(dir, "cherry-pick", "start", side);
    assert.equal(read(dir, "a.txt"), "side\n");
    await g.operate(dir, "revert", "start", "HEAD");
    assert.equal(read(dir, "a.txt"), "base\n");
    dir = forked();
    sh(dir, "switch", "-q", "side");
    await g.operate(dir, "rebase", "start", "main");
    assert.deepEqual(sh(dir, "log", "--format=%s").trim().split("\n"), ["side work", "main work", "init"]);
    await assert.rejects(g.operate(dir, "merge", "start", "--abort"), fails("bad_request"));
    await assert.rejects(g.operate(dir, "merge", "start", "nowhere"), fails("not_found"));
  });

  test("conflicts wait for you: stop puts everything back, continue finishes", async () => {
    const dir = forked();
    write(dir, "a.txt", "main\n");
    sh(dir, "commit", "-qam", "clash");
    const before = sh(dir, "rev-parse", "HEAD");
    assert.equal((await g.operate(dir, "merge", "start", "side")).conflicts, true);
    assert.equal((await st(dir)).operation, "merge");
    await g.operate(dir, "merge", "abort");
    assert.deepEqual([sh(dir, "rev-parse", "HEAD"), read(dir, "a.txt"), (await st(dir)).operation], [before, "main\n", null]);
    sh(dir, "switch", "-q", "side");
    assert.equal((await g.operate(dir, "rebase", "start", "main")).conflicts, true);
    write(dir, "a.txt", "both\n");
    await g.stage(dir, ["a.txt"]);
    assert.equal((await g.operate(dir, "rebase", "continue")).conflicts, false);
    assert.deepEqual([sh(dir, "log", "-1", "--format=%s").trim(), read(dir, "a.txt"), (await st(dir)).operation], ["side work", "both\n", null]);
    write(dir, "a.txt", "unsaved\n");
    await assert.rejects(g.operate(dir, "rebase", "start", "main~1"), fails("git"));
    assert.equal(read(dir, "a.txt"), "unsaved\n");
  });

  test("a file's commits follow it through a rename", async () => {
    const dir = repo({ "old.txt": lines("a", "b", "c", "d") });
    sh(dir, "mv", "old.txt", "new.txt");
    sh(dir, "commit", "-qm", "rename");
    write(dir, "new.txt", lines("a", "b", "c", "D"));
    write(dir, "other.txt", "x");
    sh(dir, "add", "-A");
    sh(dir, "commit", "-qm", "edit");
    assert.deepEqual((await g.fileLog(dir, "new.txt")).map((c) => [c.subject, c.path, c.before]), [["edit", "new.txt", "new.txt"], ["rename", "new.txt", "old.txt"], ["init", "old.txt", null]]);
    assert.deepEqual(await g.fileLog(dir, "nothing.txt"), []);
  });
});
