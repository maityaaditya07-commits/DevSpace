import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { importRepo, parseRepo } from "../lib/code/github";
import { workReport } from "../lib/code/receipt";
import { pack, shareable, unpack } from "../lib/code/sharelink";
import { makeZip, openZip } from "../lib/code/zip";
import { cleanPick } from "../lib/files";
import type { CodeMsg } from "../lib/workspace";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

describe("share links", () => {
  test("a project comes back the way it was", async () => {
    const p = { title: "Größe ✓", files: { "index.html": "<h1>hi</h1>", "src/a.js": "x\n".repeat(5000), "é.txt": "ü" } };
    const hash = await pack(p);
    assert.ok(/^v1\.[\w-]+$/.test(hash) && hash.length < 500, String(hash.length));
    assert.deepEqual(await unpack(`#${hash}`), p);
  });
  test("private files stay out and keys are blanked", () => {
    const r = shareable({ ".env": "A=1", "config/.env.local": "A=1", ".env.example": "A=", "id_rsa": "x", "a.js": `const k = "nvapi-${"a1B2".repeat(12)}";` });
    assert.deepEqual(r.left, [".env", "config/.env.local", "id_rsa"]);
    assert.equal(r.blanked, 1);
    assert.ok(!r.files["a.js"].includes("a1B2"));
  });
  test("damaged, hostile and oversized links are refused", async () => {
    await assert.rejects(unpack("#v1.abc"), /damaged/);
    await assert.rejects(unpack(""), /damaged/);
    await assert.rejects(unpack(await pack({ title: "x", files: {} })), /damaged/);
    await assert.rejects(unpack(await pack({ title: "x", files: { a: "a".repeat(4_000_000) } })), /too large/);
    assert.deepEqual(Object.keys((await unpack(await pack({ title: "x", files: { "../up.js": "1", "/abs.js": "1", "ok.js": "1" } }))).files), ["ok.js"]);
  });
  test("the ZIP opens again", async () => {
    const files = { "a.txt": "hello", "dir/ü.js": "let a = 'é';\n", "empty": "" };
    const zip = openZip(makeZip(files));
    assert.deepEqual(zip.names, Object.keys(files));
    for (const [k, v] of Object.entries(files)) assert.equal(await zip.text(k), v);
  });
});

describe("import from GitHub", () => {
  test("the ways people write a repository", () => {
    assert.deepEqual(parseRepo("a/b"), { owner: "a", repo: "b" });
    assert.deepEqual(parseRepo(" https://github.com/a/b.git "), { owner: "a", repo: "b" });
    assert.deepEqual(parseRepo("github.com/a/b.js/tree/main/src/x?tab=1"), { owner: "a", repo: "b.js", ref: "main", dir: "src/x" });
    assert.deepEqual(parseRepo("git@github.com:a/b.git"), { owner: "a", repo: "b" });
    for (const bad of ["", "a", "https://gitlab.com/a/b", "a/b/c", "a/..", "../a"]) assert.equal(parseRepo(bad), null, bad);
  });
  test("text files come in; images, builds, links and huge files stay out", async () => {
    const blob = (path: string, size = 10, mode = "100644") => ({ path, type: "blob", mode, size });
    const asked: string[] = [];
    globalThis.fetch = (async (url: string) => {
      asked.push(url);
      if (url.endsWith("/repos/a/b")) return Response.json({ default_branch: "dev" });
      if (url.includes("/git/trees/")) return Response.json({ tree: [blob("README.md"), blob("src/a b.js"), blob("logo.png"), blob("node_modules/x/i.js"), blob("big.txt", 9e6), blob("link", 5, "120000"), blob("bin.dat"), { path: "src", type: "tree", mode: "040000" }] });
      return new Response(url.endsWith("bin.dat") ? "a\0b" : `text of ${url.split("/").pop()}`);
    }) as typeof fetch;
    const r = await importRepo({ owner: "a", repo: "b" });
    assert.deepEqual(Object.keys(r.files).sort(), ["README.md", "src/a b.js"]);
    assert.equal(r.skipped, 4); // a link to another file is not a file
    assert.ok(asked.includes("https://raw.githubusercontent.com/a/b/dev/src/a%20b.js"));
    assert.deepEqual(Object.keys((await importRepo({ owner: "a", repo: "b", ref: "dev", dir: "src" })).files), ["a b.js"]);
  });
  test("problems are said plainly", async () => {
    globalThis.fetch = (async () => new Response("", { status: 404 })) as typeof fetch;
    await assert.rejects(importRepo({ owner: "a", repo: "b" }), /no public repository/);
    globalThis.fetch = (async () => new Response("", { status: 403 })) as typeof fetch;
    await assert.rejects(importRepo({ owner: "a", repo: "b" }), /limited number/);
  });
});

describe("work report", () => {
  const call = (tool: string, status: string, input: Record<string, unknown>, output = "") => ({ id: "1", tool, status, input, output });
  const msgs = (final: unknown[]) => [
    { role: "user", content: "Older" }, { role: "assistant", content: "x" },
    { role: "user", content: "Add a\nbutton" }, { role: "assistant", content: "ok" },
    { role: "user", content: "", tool: true, calls: [call("write_file", "applied", { path: "a.js" }), call("edit_file", "error", { path: "b.js" })] },
    { role: "user", content: "", tool: true, final: true, calls: final },
  ] as unknown as CodeMsg[];
  test("it repeats what was recorded and nothing else", () => {
    const text = workReport(msgs([call("check_syntax", "ok", { path: "a.js" }), call("check_links", "error", { path: "i.html" }, "\nMissing a.css")]), 5);
    assert.match(text, /\*\*Request:\*\* Add a button/);
    assert.match(text, /Files changed \(1\)\n- `a\.js` \(written\)/);
    assert.match(text, /- Passed: syntax of `a\.js`\n- \*\*Failed\*\*: links of `i\.html` \(Missing a\.css\)/);
    assert.match(text, /No automated tests were run/);
    assert.doesNotMatch(text, /Older|b\.js/);
  });
  test("tests that ran are counted", () => {
    assert.doesNotMatch(workReport(msgs([call("run_tests", "ok", {})]), 5), /No automated tests/);
  });
});

test("what a preview reports is not trusted", () => {
  assert.equal(cleanPick(null), null);
  assert.equal(cleanPick({ devspacePick: { selector: 5, html: "" } }), null);
  assert.deepEqual(cleanPick({ devspacePick: { selector: "a\n`b", html: "<b>`</b>", text: 4 } }), { selector: "a b", html: "<b>'</b>", text: "" });
});
