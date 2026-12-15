import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Conflict, Editors, NotFound, type FileBackend, type Loaded, type StateAdapter } from "../lib/code/editors";
import { detectEol, detectIndent, detectLanguage, findMatches, formatBuiltIn, fuzzyFilter, replacementFor, textHash } from "../lib/code/text";

// A disk with change events, like the local service or a browser session.
function disk(initial: Record<string, string>) {
  const files = { ...initial };
  const subs = new Set<(p: string, t: "change" | "delete") => void>();
  let writes = 0;
  const backend: FileBackend = {
    kind: "local",
    async read(p) {
      if (files[p] === undefined) throw new NotFound(p);
      return { content: files[p], version: textHash(files[p]) };
    },
    async write(p, content, base: Loaded | null) {
      const cur = files[p];
      if (base === null ? cur !== undefined : cur === undefined || textHash(cur) !== base.version) throw new Conflict(p);
      files[p] = content;
      writes++;
      subs.forEach((fn) => fn(p, "change")); // the watcher echoes our own save
      return { content, version: textHash(content) };
    },
    subscribe(fn) {
      subs.add(fn);
      return () => void subs.delete(fn);
    },
  };
  const outside = async (p: string, content: string | null) => {
    if (content === null) delete files[p];
    else files[p] = content;
    for (const fn of subs) await fn(p, content === null ? "delete" : "change");
    await new Promise((r) => setTimeout(r, 0));
  };
  return { backend, files, outside, writes: () => writes };
}

type S = { text: string; history: string[] };
const adapter: StateAdapter<S> = {
  create: (_p, content) => ({ text: content, history: [] }),
  text: (s) => s.text,
  equals: (s, c) => s.text === c,
  replace: (s, c) => ({ text: c, history: [...s.history, s.text] }),
};
const type = (ed: Editors<S>, p: string, text: string) => ed.update(p, { ...ed.state(p)!, text });
const tab = (ed: Editors<S>, p: string) => ed.tab(p)!;

describe("editor tabs", () => {
  test("tabs, dirty state, save and save all", async () => {
    const d = disk({ "a.ts": "a", "b.ts": "b" });
    const ed = new Editors(d.backend, adapter);
    ed.start();
    await ed.open("a.ts");
    await ed.open("b.ts");
    assert.deepEqual(ed.snapshot().tabs.map((t) => t.path), ["a.ts", "b.ts"]);
    assert.equal(ed.snapshot().active, "b.ts");
    type(ed, "a.ts", "a2");
    assert.equal(tab(ed, "a.ts").dirty, true);
    type(ed, "a.ts", "a");
    assert.equal(tab(ed, "a.ts").dirty, false, "undoing back to the saved text is clean again");
    type(ed, "a.ts", "a3");
    type(ed, "b.ts", "b3");
    assert.deepEqual(ed.dirtyPaths(), ["a.ts", "b.ts"]);
    assert.deepEqual(await ed.saveAll(), []);
    assert.deepEqual(d.files, { "a.ts": "a3", "b.ts": "b3" });
    assert.deepEqual(ed.dirtyPaths(), []);
  });

  test("closing protects unsaved edits; state survives switching tabs", async () => {
    const d = disk({ "a.ts": "a", "b.ts": "b" });
    const ed = new Editors(d.backend, adapter);
    ed.start();
    await ed.open("a.ts");
    type(ed, "a.ts", "edited");
    await ed.open("b.ts");
    ed.activate("a.ts");
    assert.equal(ed.state("a.ts")!.text, "edited", "unsaved text kept across tab switches");
    assert.equal(ed.close("a.ts"), "dirty");
    assert.ok(ed.tab("a.ts"));
    assert.equal(ed.close("a.ts", true), "closed");
    assert.equal(ed.snapshot().active, "b.ts");
    ed.cycle(1);
    assert.equal(ed.snapshot().active, "b.ts");
  });

  test("an external change follows the disk when clean, and becomes a conflict when dirty", async () => {
    const d = disk({ "a.ts": "v1", "b.ts": "b" });
    const ed = new Editors(d.backend, adapter);
    ed.start();
    await ed.open("a.ts");
    await ed.open("b.ts");
    await d.outside("a.ts", "agent v2");
    assert.equal(ed.state("a.ts")!.text, "agent v2", "clean editor shows the agent's change");
    assert.deepEqual(ed.state("a.ts")!.history, ["v1"], "the previous text stays in undo history");
    type(ed, "b.ts", "my edit");
    await d.outside("b.ts", "agent edit");
    assert.equal(tab(ed, "b.ts").conflict, true);
    assert.equal(ed.state("b.ts")!.text, "my edit", "unsaved edits are not overwritten");
    assert.equal(await ed.save("b.ts"), "conflict", "and saving does not overwrite the agent either");
    assert.equal(d.files["b.ts"], "agent edit");
    await ed.overwrite("b.ts");
    assert.equal(d.files["b.ts"], "my edit", "only an explicit choice overwrites");
    assert.equal(tab(ed, "b.ts").conflict, false);
  });

  test("the user can take the disk version instead", async () => {
    const d = disk({ "a.ts": "v1" });
    const ed = new Editors(d.backend, adapter);
    ed.start();
    await ed.open("a.ts");
    type(ed, "a.ts", "mine");
    await d.outside("a.ts", "theirs");
    await ed.reload("a.ts");
    assert.equal(ed.state("a.ts")!.text, "theirs");
    assert.equal(tab(ed, "a.ts").dirty, false);
  });

  test("our own save echoes back without reloading or conflict", async () => {
    const d = disk({ "a.ts": "v1" });
    const ed = new Editors(d.backend, adapter);
    ed.start();
    await ed.open("a.ts");
    type(ed, "a.ts", "v2");
    await ed.save("a.ts");
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(tab(ed, "a.ts").conflict, false);
    assert.deepEqual(ed.state("a.ts")!.history, [], "no reload happened");
  });

  test("deletes and renames stay in sync", async () => {
    const d = disk({ "src/a.ts": "a", "src/b.ts": "b", "c.ts": "c" });
    const ed = new Editors(d.backend, adapter);
    ed.start();
    for (const p of ["src/a.ts", "src/b.ts", "c.ts"]) await ed.open(p);
    type(ed, "src/b.ts", "b edited");
    ed.renamed("src", "lib");
    assert.deepEqual(ed.snapshot().tabs.map((t) => t.path), ["lib/a.ts", "lib/b.ts", "c.ts"]);
    assert.equal(ed.state("lib/b.ts")!.text, "b edited");
    ed.removed("lib");
    assert.deepEqual(ed.snapshot().tabs.map((t) => t.path), ["lib/b.ts", "c.ts"], "saved tab closed, unsaved one kept");
    assert.equal(tab(ed, "lib/b.ts").deleted, true);
    await d.outside("c.ts", null);
    assert.equal(tab(ed, "c.ts").deleted, true, "deleted on disk: kept and marked");
    assert.equal(await ed.save("c.ts"), "saved");
    assert.equal(d.files["c.ts"], "c", "saving recreates it");
  });

  test("auto save, when turned on", async () => {
    const d = disk({ "a.ts": "a" });
    const ed = new Editors(d.backend, adapter);
    ed.start();
    ed.setAutoSave(10);
    await ed.open("a.ts");
    type(ed, "a.ts", "auto");
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(d.files["a.ts"], "auto");
  });
});

describe("text helpers", () => {
  test("find: literal, case, whole word, regex, invalid regex", () => {
    const text = "foo Foo food foo.bar";
    assert.equal(findMatches(text, { text: "foo" }).matches.length, 4);
    assert.equal(findMatches(text, { text: "foo", caseSensitive: true }).matches.length, 3);
    assert.equal(findMatches(text, { text: "foo", wholeWord: true }).matches.length, 3);
    assert.deepEqual(findMatches(text, { text: "fo+d", regex: true }).matches, [{ from: 8, to: 12 }]);
    assert.equal(findMatches(text, { text: ".", regex: false }).matches.length, 1);
    assert.ok(findMatches(text, { text: "(", regex: true }).error);
    assert.equal(findMatches("aaa", { text: "x*", regex: true }).matches.length, 0, "empty matches don't loop");
    assert.equal(replacementFor("foo.bar", { text: "(\\w+)\\.(\\w+)", regex: true }, "$2.$1"), "bar.foo");
  });

  test("language detection", () => {
    assert.equal(detectLanguage("src/app.tsx"), "tsx");
    assert.equal(detectLanguage("x.mts"), "typescript");
    assert.equal(detectLanguage("tsconfig.json"), "json");
    assert.equal(detectLanguage(".eslintrc"), "json");
    assert.equal(detectLanguage("Dockerfile"), "shell");
    assert.equal(detectLanguage("bin/run", "#!/usr/bin/env node"), "javascript");
    assert.equal(detectLanguage("script", "#!/usr/bin/env python3"), "python");
    assert.equal(detectLanguage("notes"), "plaintext");
    assert.equal(detectLanguage("Comp.svelte"), "html");
  });

  test("quick open ranks names, then fuzzy paths", () => {
    const paths = ["src/components/Button.tsx", "src/lib/button-utils.ts", "docs/BUILD.md", "src/app.tsx"];
    assert.deepEqual(fuzzyFilter(paths, "button").slice(0, 2), ["src/components/Button.tsx", "src/lib/button-utils.ts"], "shorter name match first");
    assert.equal(fuzzyFilter(paths, "scb")[0], "src/components/Button.tsx", "word starts (src/components/Button) beat scattered letters");
    assert.deepEqual(fuzzyFilter(paths, "zzz"), []);
  });

  test("JSON formatting keeps indentation and line endings; reports errors", () => {
    assert.deepEqual(formatBuiltIn('{"a":1,"b":[1,2]}', "json"), { text: '{\n  "a": 1,\n  "b": [\n    1,\n    2\n  ]\n}' });
    assert.deepEqual(formatBuiltIn('{\r\n    "a":1}\r\n', "json"), { text: '{\r\n    "a": 1\r\n}\r\n' });
    assert.ok("error" in (formatBuiltIn("{a:1}", "json") as object));
    assert.equal(formatBuiltIn("x", "typescript"), null);
    assert.equal(detectIndent("\tx"), "\t");
    assert.equal(detectEol("a\r\nb"), "CRLF");
  });
});

describe("CodeMirror layer", async () => {
  const { editorAdapter, createSink, setFind, findField, syntaxErrors } = await import("../lib/code/cm");
  const { undo } = await import("@codemirror/commands");
  const { jsonParseLinter } = await import("@codemirror/lang-json");
  const a = editorAdapter(createSink());

  test("outside changes replace only what changed and stay undoable", () => {
    const s = a.create("x.ts", "const a = 1;\nconst b = 2;\n");
    const moved = s.update({ selection: { anchor: 5 } }).state;
    const next = a.replace(moved, "const a = 1;\nconst b = 3;\n");
    assert.equal(next.selection.main.head, 5, "the cursor stays where it was");
    let st = next;
    undo({ state: st, dispatch: (tr) => { st = tr.state; } });
    assert.equal(st.doc.toString(), "const a = 1;\nconst b = 2;\n");
    assert.equal(a.equals(next, "const a = 1;\nconst b = 3;\n"), true);
  });

  test("find highlights follow edits", () => {
    let s = a.create("x.ts", "foo bar foo");
    s = s.update({ effects: setFind.of({ query: { text: "foo" }, current: 0 }) }).state;
    assert.equal(s.field(findField).count, 2);
    s = s.update({ changes: { from: 11, insert: " foo" } }).state;
    assert.equal(s.field(findField).count, 3);
    s = s.update({ effects: setFind.of(null) }).state;
    assert.equal(s.field(findField).count, 0);
  });

  test("syntax errors are found instantly; valid code has none", () => {
    assert.equal(syntaxErrors(a.create("ok.ts", "const x: number = 1;\nfunction f() { return x; }\n"), "typescript").length, 0);
    const bad = syntaxErrors(a.create("bad.ts", "function f( {\n  return 1;\n"), "typescript");
    assert.ok(bad.length > 0);
    assert.match(bad[0].message, /Syntax error/);
    assert.ok(syntaxErrors(a.create("bad.py", "def f(:\n  pass\n"), "python").length > 0);
    assert.equal(syntaxErrors(a.create("notes.md", "# ((("), "markdown").length, 0, "no false errors for unchecked languages");
    const json = jsonParseLinter()({ state: a.create("a.json", '{"a": 1,}') } as never);
    assert.equal(json.length, 1);
  });
});
