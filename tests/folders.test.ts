import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { Conflict, Editors, NotFound, type FileBackend, type Loaded, type StateAdapter } from "../lib/code/editors";
import { addRecent, extraKey, extraName, multiBackend, splitKey, type Recent } from "../lib/code/folders";
import { textHash } from "../lib/code/text";

function disk(initial: Record<string, string>) {
  const files = { ...initial };
  const subs = new Set<(p: string, t: "change" | "delete") => void>();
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
      return { content, version: textHash(content) };
    },
    subscribe(fn) {
      subs.add(fn);
      return () => void subs.delete(fn);
    },
  };
  const outside = async (p: string, content: string) => {
    files[p] = content;
    for (const fn of subs) await fn(p, "change");
    await new Promise((r) => setTimeout(r, 0));
  };
  return { backend, files, outside, watchers: () => subs.size };
}

type S = { text: string };
const adapter: StateAdapter<S> = { create: (_p, c) => ({ text: c }), text: (s) => s.text, equals: (s, c) => s.text === c, replace: (_s, c) => ({ text: c }) };

describe("recent projects", () => {
  test("most recent first, one entry per folder, at most ten", () => {
    const f = (n: number) => ({ rootId: `r${n}`, name: `p${n}`, path: `/x/p${n}` });
    let list: Recent[] = [];
    for (let i = 0; i < 12; i++) list = addRecent(list, f(i), i);
    assert.equal(list.length, 10);
    assert.equal(list[0].path, "/x/p11");
    list = addRecent(list, f(5), 99);
    assert.equal(list[0].path, "/x/p5");
    assert.equal(list.filter((r) => r.path === "/x/p5").length, 1, "reopening moves it to the top, no duplicate");
  });
});

describe("folders in one workspace", () => {
  test("section names are unique and can't break the key format", () => {
    assert.equal(extraName("docs", ["app"]), "docs");
    assert.equal(extraName("docs", ["app", "docs"]), "docs 2");
    assert.equal(extraName("app", ["app", "docs"]), "app 2", "never the first folder's own name");
    assert.equal(extraName("a/b⧉c", []), "a-b-c");
    assert.deepEqual(splitKey(extraKey("docs", "guide/intro.md")), { name: "docs", rel: "guide/intro.md" });
    assert.equal(splitKey("src/app.ts"), null, "the first folder's paths are unchanged");
  });

  test("reads, writes and change events go to the folder the key names", async () => {
    const app = disk({ "README.md": "app readme" });
    const docs = disk({ "README.md": "docs readme" });
    const { backend } = multiBackend(app.backend, new Map([["docs", docs.backend]]));
    assert.equal((await backend.read("README.md")).content, "app readme");
    assert.equal((await backend.read(extraKey("docs", "README.md"))).content, "docs readme");
    const base = await backend.read(extraKey("docs", "README.md"));
    await backend.write(extraKey("docs", "README.md"), "edited", base);
    assert.equal(docs.files["README.md"], "edited");
    assert.equal(app.files["README.md"], "app readme", "the same name in the other folder is untouched");
    const seen: string[] = [];
    backend.subscribe((p) => seen.push(p));
    await docs.outside("new.md", "x");
    await app.outside("main.ts", "y");
    assert.deepEqual(seen, [extraKey("docs", "new.md"), "main.ts"]);
  });

  test("adding and removing folders keeps the same layer and re-subscribes watchers", async () => {
    const app = disk({});
    const docs = disk({ "a.md": "a" });
    const multi = multiBackend(app.backend);
    const seen: string[] = [];
    const off = multi.backend.subscribe((p) => seen.push(p));
    multi.setExtras(new Map([["docs", docs.backend]]));
    assert.equal(docs.watchers(), 1);
    await docs.outside("b.md", "b");
    assert.deepEqual(seen, [extraKey("docs", "b.md")]);
    multi.setExtras(new Map());
    assert.equal(docs.watchers(), 0, "a removed folder is no longer watched");
    await assert.rejects(multi.backend.read(extraKey("docs", "a.md")), /no longer in this workspace/);
    off();
    assert.equal(app.watchers(), 0);
  });

  test("the editor opens, edits and saves a file in an extra folder; outside changes reach it", async () => {
    const app = disk({ "main.ts": "main" });
    const docs = disk({ "notes.md": "v1" });
    const multi = multiBackend(app.backend);
    const ed = new Editors(multi.backend, adapter);
    ed.start();
    await ed.open("main.ts");
    multi.setExtras(new Map([["docs", docs.backend]])); // added later: open tabs stay open
    const key = extraKey("docs", "notes.md");
    await ed.open(key);
    assert.equal(ed.state(key)?.text, "v1");
    assert.ok(ed.tab("main.ts"), "the first folder's tab is still open");
    ed.update(key, { text: "v2" });
    await ed.save(key);
    assert.equal(docs.files["notes.md"], "v2");
    await docs.outside("notes.md", "v3 from elsewhere");
    assert.equal(ed.state(key)?.text, "v3 from elsewhere", "a clean tab follows the disk");
  });
});

test("an extra folder's key is shown without its internal marker", async () => {
  const { displayPath } = await import("../lib/code/folders");
  assert.equal(displayPath(extraKey("docs", "guide/intro.md")), "docs/guide/intro.md");
  assert.equal(displayPath("src/a.ts"), "src/a.ts");
});
