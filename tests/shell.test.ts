import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { NO_GIT } from "../lib/git";
import { isReadOnly, runShell, type ShellState } from "../lib/shell";
import { links } from "../lib/code/links";

const start = (files: Record<string, string> = {}, cwd = ""): ShellState => ({ files, git: NO_GIT, cwd });
const sh = (line: string, files?: Record<string, string>, cwd?: string) => runShell(line, start(files, cwd));

describe("the browser shell", () => {
  const files = { "a.js": "one\ntwo\nthree\n", "b.css": "two\n", "src/c.js": "x\n" };

  test("pipes", async () => {
    assert.equal((await sh("ls | grep js", files)).out, "a.js");
    assert.equal((await sh("cat a.js | grep t | wc -l", files)).out, "2");
    assert.equal((await sh("cat a.js b.css | sort | uniq", files)).out, "one\nthree\ntwo");
    assert.equal((await sh("cat a.js | head -n 1", files)).out, "one");
    assert.equal((await sh("grep nothing a.js | wc -l", files)).out, "0");
  });

  test("operators inside quotes are text", async () => {
    assert.equal((await sh('echo "a | b > c && d; e"')).out, "a | b > c && d; e");
    assert.deepEqual(Object.keys((await sh('echo "a > b"')).files), []);
  });

  test("; always goes on, && only after success, || only after failure", async () => {
    assert.equal((await sh("cat nope; echo next", files)).out, "cat: nope: No such file or directory\nnext");
    assert.equal((await sh("cat nope && echo next", files)).out, "cat: nope: No such file or directory");
    assert.equal((await sh("cat nope || echo saved", files)).out, "cat: nope: No such file or directory\nsaved");
    assert.equal((await sh("echo a || echo b")).out, "a");
    assert.equal((await sh("cat nope; echo ok", files)).ok, true);
    assert.equal((await sh("echo ok; cat nope", files)).ok, false);
  });

  test("mkdir makes a folder you can enter", async () => {
    const r = await sh("mkdir lib && cd lib && touch d.js && ls");
    assert.equal(r.out, "d.js");
    assert.equal(r.cwd, "lib");
    assert.equal((await sh("mkdir src", files)).ok, false, "it exists");
    assert.equal((await sh("mkdir -p src/deep/er && cd src/deep/er", files)).cwd, "src/deep/er");
    assert.equal((await sh("mkdir")).ok, false);
  });

  test("moving and copying files and folders", async () => {
    assert.deepEqual(Object.keys((await sh("mv a.js src", files)).files).sort(), ["b.css", "src/a.js", "src/c.js"]);
    assert.deepEqual(Object.keys((await sh("cp -r src lib", files)).files).sort(), ["a.js", "b.css", "lib/c.js", "src/c.js"]);
    assert.deepEqual(Object.keys((await sh("mv src lib", files)).files).sort(), ["a.js", "b.css", "lib/c.js"]);
    assert.equal((await sh("cp src lib", files)).ok, false, "a folder needs -r");
    assert.deepEqual((await sh("mv a.js a.js", files)).files, files, "onto itself changes nothing");
  });

  test("redirects write what a pipe produced", async () => {
    assert.equal((await sh("cat a.js | grep two > out.txt", files)).files["out.txt"], "two\n");
    assert.equal((await sh("echo 1 > n; echo 2 >> n")).files["n"], "1\n2\n");
  });

  test("npm says where it does work; broken lines are explained", async () => {
    assert.match((await sh("npm install")).out, /Open Folder/);
    for (const line of ["ls |", "&& ls", "echo a >", 'echo "open']) assert.match((await sh(line)).out, /^syntax error/, line);
  });

  test("only lines that change nothing count as read-only", () => {
    for (const ok of ["ls", "cat a | grep b | wc -l", "ls; pwd", "cat a || echo b", 'echo "a > b"', "git status"]) assert.equal(isReadOnly(ok), true, ok);
    for (const no of ["ls; rm a", "ls | sort > out", "cat a || rm a", "mkdir x", "git add .", "ls;rm a", "ls|rm a", "cat a&&rm a", 'echo "open'])
      assert.equal(isReadOnly(no), false, no);
  });
});

describe("links in terminal output", () => {
  const found = (text: string) => links(text, "/Users/me/app").filter((s) => s.link).map((s) => s.link);
  test("addresses and file positions", () => {
    assert.deepEqual(found("ready on http://localhost:3000/a?b=1."), [{ url: "http://localhost:3000/a?b=1" }]);
    assert.deepEqual(found("src/app.ts:12:5 - error"), [{ path: "src/app.ts", line: 12 }]);
    assert.deepEqual(found("    at run (/Users/me/app/src/x.js:3:1)"), [{ path: "src/x.js", line: 3 }]);
    assert.deepEqual(found("./lib/a.py:7"), [{ path: "lib/a.py", line: 7 }]);
    assert.deepEqual(found("at file:///Users/me/app/b.mjs:2:7"), [{ path: "b.mjs", line: 2 }]);
  });
  test("times, versions and files elsewhere are left alone; the text is unchanged", () => {
    assert.deepEqual(found("12:30:45 v1.2.3 node:internal/x:12 /etc/other.conf:3"), []);
    const text = "see src/a.ts:1 and http://x.dev/ now";
    assert.equal(links(text, "/r").map((s) => s.text).join(""), text);
  });
});
