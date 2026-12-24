import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { execFileSync } from "node:child_process";
import { memoryTree, withoutHidden, type TreeBackend } from "../lib/code/tree";
import { groupTask, joinPath, NEW_TASKS, quoteArg, readSettings, readTasks, readWorkspaceFile, taskCommand, writeWorkspaceFile } from "../lib/code/vscode-files";

test("settings.json: known settings are taken over, the rest ignored", () => {
  const s = readSettings(`{ // ours
    "editor.tabSize": 4, "editor.wordWrap": "on", "editor.fontSize": 15, "editor.lineHeight": 30, "editor.lineNumbers": "off",
    "editor.formatOnSave": true, "editor.stickyScroll.enabled": false, "files.trimTrailingWhitespace": true, "files.autoSave": "afterDelay",
    "files.exclude": { "**/*.map": true, "dist": false }, "search.exclude": { "docs": true }, "workbench.colorTheme": "X", "editor.tabCompletion": "on",
  }`);
  assert.deepEqual(s, { editor: { tabSize: 4, wordWrap: true, fontSize: 15, lineHeight: 2, lineNumbers: false, formatOnSave: true, stickyScroll: false, trimOnSave: true }, hide: ["**/*.map"], skipSearch: ["**/*.map", "docs"], autoSave: true });
  assert.deepEqual(readSettings('{ "editor.fontSize": 900, "editor.tabSize": 3, "editor.wordWrap": 1 }').editor, { fontSize: 32 });
  assert.deepEqual(readSettings("[]"), { editor: {}, hide: [], skipSearch: [], autoSave: undefined });
  assert.throws(() => readSettings("{ nope"));
});

test("hidden files leave the Explorer", async () => {
  const base = { ...memoryTree("x"), list: async () => ["a.js", "a.js.map", "node_modules"].map((name) => ({ name, path: name, kind: "file" as const, size: 0, mtime: 0 })) } as TreeBackend;
  assert.deepEqual((await withoutHidden(base, ["**/*.map", "node_modules"]).list("")).map((e) => e.name), ["a.js"]);
  assert.equal(withoutHidden(base, []), base);
});

describe("tasks.json", () => {
  const ctx = { folder: "/p/my app", file: "src/a.ts", line: 3 };
  const none = () => null;
  const file = (tasks: unknown[], more = {}) => readTasks(JSON.stringify({ tasks, ...more }), "osx");
  test("commands, arguments, folder, environment and this computer's own version", () => {
    const f = file([
      { label: "a", type: "shell", command: "echo", args: ["it's", "${relativeFile}", { value: "x y", quoting: "strong" }] },
      { label: "b", command: "make", osx: { command: "gmake" }, options: { cwd: "${workspaceFolder}/sub", env: { MODE: "a b" } } },
      { type: "npm", script: "build" },
      { label: "p", type: "process", command: "/bin/my tool", args: ["-x"] },
    ]);
    assert.equal(taskCommand(f, "a", ctx, none), "echo 'it'\\''s' src/a.ts 'x y'");
    assert.equal(taskCommand(f, "b", ctx, none), "(cd '/p/my app/sub' && export MODE='a b' && gmake)");
    assert.equal(taskCommand(f, "npm: build", ctx, none), "npm run build");
    assert.equal(taskCommand(f, "p", ctx, none), "'/bin/my tool' -x");
    assert.equal(execFileSync("sh", ["-c", `printf %s ${quoteArg("a'b $HOME \"c\"")}`], { encoding: "utf8" }), "a'b $HOME \"c\"");
  });
  test("tasks that need others run after them; loops and endless ones are explained", () => {
    const f = file([{ label: "all", dependsOn: ["one", "two"] }, { label: "one", command: "1" }, { label: "two", command: "2", dependsOn: "one" }, { label: "x", command: "x", dependsOn: "y" }, { label: "y", command: "y", dependsOn: "x" }, { label: "w", command: "w", dependsOn: "watch" }, { label: "watch", command: "tsc -w", isBackground: true }, { label: "z", type: "gulp" }, { label: "m", command: "m", dependsOn: "gone" }]);
    assert.equal(taskCommand(f, "all", ctx, none), "1 && 1 && 2");
    for (const [name, why] of [["x", /x → y → x wait for each other/], ["w", /keeps running/], ["z", /extension/], ["m", /no task called "gone"/]] as const) assert.throws(() => taskCommand(f, name, ctx, none), why);
  });
  test("values are asked for once; cancelling runs nothing", () => {
    const f = file([{ label: "t", command: "deploy ${input:where} ${input:where}", args: ["${input:tag}"] }], { inputs: [{ id: "where", type: "pickString", description: "Where?", options: ["test", { label: "Live", value: "live" }] }, { id: "tag", type: "promptString", default: "v1" }] });
    const asked: string[] = [];
    assert.equal(taskCommand(f, "t", ctx, (i) => { asked.push(i.id); return i.options[1] ?? i.default ?? ""; }), "deploy live live v1");
    assert.deepEqual(asked, ["where", "tag"]);
    assert.equal(taskCommand(f, "t", ctx, none), null);
    assert.throws(() => taskCommand(file([{ label: "f", command: "cat ${file}" }]), "f", { folder: "/p", file: null }, none), /no value here/);
  });
  test("the build task", () => {
    assert.equal(groupTask(readTasks(NEW_TASKS, "osx"), "build")?.name, "Build");
    assert.equal(groupTask(file([{ label: "a", command: "a", group: "build" }, { label: "b", command: "b", group: "build" }]), "build"), null);
    assert.equal(groupTask(file([{ label: "a", command: "a", group: "test" }]), "test")?.name, "a");
  });
});

test("workspace files, read and written", () => {
  assert.equal(joinPath("/a/b", "../c/./d"), "/a/c/d");
  assert.equal(joinPath("/a", "../../.."), "/");
  assert.deepEqual(readWorkspaceFile('{ "folders": [{ "path": "." }, { "path": "../docs", "name": "Docs" }, { "path": "/x" }, {}], }', "/w/app"), [{ path: "/w/app" }, { path: "/w/docs", name: "Docs" }, { path: "/x" }]);
  const folders = [{ path: "/w/app", name: "app" }, { path: "/w/docs", name: "Guides" }, { path: "/other/x", name: "x" }];
  const text = writeWorkspaceFile(folders, "/w/app");
  assert.match(text, /"\.\.\/docs"/);
  assert.deepEqual(readWorkspaceFile(text, "/w/app"), [{ path: "/w/app" }, { path: "/w/docs", name: "Guides" }, { path: "/other/x" }]);
});
