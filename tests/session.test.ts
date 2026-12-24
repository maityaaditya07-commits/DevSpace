import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createSink } from "../lib/code/cm";
import { Conflict, Editors, NotFound, type FileBackend, type StateAdapter } from "../lib/code/editors";
import { dropSession, loadSession, saveSession, setSessionBackend, type IdeSession } from "../lib/code/session";
import { textHash } from "../lib/code/text";

function disk(files: Record<string, string>): FileBackend {
  return {
    kind: "browser",
    async read(p) {
      if (files[p] === undefined) throw new NotFound(p);
      return { content: files[p], version: textHash(files[p]) };
    },
    async write(p, content, base) {
      if (base === null ? files[p] !== undefined : textHash(files[p] ?? "") !== base.version) throw new Conflict(p);
      files[p] = content;
      return { content, version: textHash(content) };
    },
    subscribe: () => () => {},
  };
}
const adapter: StateAdapter<{ text: string }> = { create: (_p, c) => ({ text: c }), text: (s) => s.text, equals: (s, c) => s.text === c, replace: (_s, c) => ({ text: c }) };
const paths = (ed: Editors<{ text: string }>) => ed.snapshot().tabs.map((t) => t.path);

describe("tabs and unsaved edits survive closing the IDE", () => {
  test("open tabs, the active one, pins and unsaved text come back", async () => {
    const files: Record<string, string> = { "a.js": "a", "b.js": "b", "c.js": "c" };
    const one = new Editors(disk(files), adapter);
    for (const p of ["a.js", "b.js", "c.js"]) await one.open(p);
    one.pin("c.js", true);
    one.update("b.js", { text: "b, unsaved" });
    one.activate("b.js");
    const kept = JSON.parse(JSON.stringify(one.session())) as ReturnType<typeof one.session>;

    const two = new Editors(disk(files), adapter);
    await two.restore(kept);
    assert.deepEqual(paths(two), ["c.js", "a.js", "b.js"]);
    assert.equal(two.snapshot().active, "b.js");
    assert.equal(two.tab("c.js")!.pinned, true);
    assert.equal(two.state("b.js")!.text, "b, unsaved");
    assert.equal(two.tab("b.js")!.dirty, true);
    assert.equal(files["b.js"], "b", "nothing is written until you save");
    assert.equal(await two.save("b.js"), "saved");
    assert.equal(files["b.js"], "b, unsaved");
  });

  test("a file that changed meanwhile becomes a conflict, never a silent overwrite", async () => {
    const files: Record<string, string> = { "a.js": "a" };
    const one = new Editors(disk(files), adapter);
    await one.open("a.js");
    one.update("a.js", { text: "mine" });
    const kept = one.session();
    files["a.js"] = "theirs";
    const two = new Editors(disk(files), adapter);
    await two.restore(kept);
    assert.equal(two.tab("a.js")!.conflict, true);
    assert.equal(two.state("a.js")!.text, "mine");
    assert.equal(files["a.js"], "theirs");
  });

  test("a deleted file is dropped when saved, and kept as deleted when it had unsaved edits", async () => {
    const files: Record<string, string> = { "a.js": "a", "b.js": "b" };
    const one = new Editors(disk(files), adapter);
    await one.open("a.js");
    await one.open("b.js");
    one.update("b.js", { text: "precious" });
    const kept = one.session();
    delete files["a.js"];
    delete files["b.js"];
    const two = new Editors(disk(files), adapter);
    await two.restore(kept);
    assert.deepEqual(paths(two), ["b.js"]);
    assert.equal(two.tab("b.js")!.deleted, true);
    assert.equal(await two.save("b.js"), "saved");
    assert.equal(files["b.js"], "precious");
  });

  test("a file opened while restoring stays open and active", async () => {
    const two = new Editors(disk({ "a.js": "a", "b.js": "b" }), adapter);
    const opening = two.open("b.js");
    await two.restore({ tabs: [{ path: "a.js" }], active: "a.js" });
    await opening;
    assert.deepEqual(paths(two).sort(), ["a.js", "b.js"]);
    assert.equal(two.snapshot().active, "b.js");
  });

  test("unsaved edits to credential files are never stored", async () => {
    const one = new Editors(disk({ ".env": "K=1" }), adapter);
    await one.open(".env");
    one.update(".env", { text: "K=secret" });
    assert.equal(JSON.stringify(one.session()).includes("secret"), false);
  });

  test("reopening closed tabs, latest first; pinned tabs survive Close Saved", async () => {
    const ed = new Editors(disk({ "a.js": "a", "b.js": "b" }), adapter);
    await ed.open("a.js");
    await ed.open("b.js");
    ed.close("a.js");
    ed.close("b.js");
    await ed.reopen();
    await ed.reopen();
    await ed.reopen(); // nothing left
    assert.deepEqual(paths(ed), ["b.js", "a.js"]);
    ed.pin("a.js", true);
    ed.closeSaved();
    assert.deepEqual(paths(ed), ["a.js"]);
  });

  test("a file shown in another group leaves the first group's tab alone", async () => {
    const ed = new Editors(disk({ "a.js": "a", "b.js": "b" }), adapter);
    await ed.open("a.js");
    await ed.open("b.js", undefined, true);
    assert.deepEqual([paths(ed), ed.snapshot().active], [["a.js", "b.js"], "a.js"]);
    await ed.open("b.js", { line: 1 }, true);
    assert.equal(ed.snapshot().active, "a.js");
  });

  test("the record is saved per session and removed with it", async () => {
    const store = new Map<string, IdeSession>();
    setSessionBackend({ get: async (k) => store.get(k), put: async (k, v) => void store.set(k, v), remove: async (k) => void store.delete(k) });
    await saveSession("one", { tabs: [{ path: "a.js" }], active: "a.js" });
    assert.equal((await loadSession("one"))?.active, "a.js");
    assert.equal(await loadSession("two"), null);
    await dropSession("one");
    assert.equal(await loadSession("one"), null);
  });
});

test("every open editor hears edits, not only the last one opened", () => {
  const sink = createSink();
  const heard: string[] = [];
  const offA = sink.attach(() => heard.push("left"));
  sink.attach(() => heard.push("right"));
  sink.update({} as never);
  assert.deepEqual(heard, ["left", "right"]);
  offA();
  sink.update({} as never);
  assert.deepEqual(heard, ["left", "right", "right"]);
});
