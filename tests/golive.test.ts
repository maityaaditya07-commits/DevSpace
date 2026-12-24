import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { liveText, liveWrite, partialString } from "../lib/code/livewrite";
import { buildPreview } from "../lib/files";
import { resolveUrl, serve } from "../local/static";

const site = () => {
  const top = realpathSync(mkdtempSync(path.join(os.tmpdir(), "devspace-live-")));
  const dir = path.join(top, "site");
  mkdirSync(path.join(dir, "docs"), { recursive: true });
  mkdirSync(path.join(dir, "only"));
  const put = (p: string, t: string) => writeFileSync(path.join(dir, p), t);
  put("index.html", "<body><h1>Hi</h1></body>");
  put("docs/index.html", "docs");
  put("a b.css", "a{}");
  put(".env", "KEY=1");
  put("clip.mp4", "0123456789");
  writeFileSync(path.join(top, "secret.txt"), "s");
  symlinkSync(path.join(top, "secret.txt"), path.join(dir, "link.txt"));
  return { dir, put };
};

describe("Go Live", () => {
  test("only what is in the folder, and nothing hidden", async () => {
    const { dir } = site();
    const at = async (u: string) => { const r = await resolveUrl(dir, u); return r && ("file" in r ? path.relative(dir, r.file) : `${path.relative(dir, r.dir)}/`); };
    assert.deepEqual(await Promise.all(["/", "/docs/?x=1", "/a%20b.css", "/only"].map(at)), ["index.html", "docs/index.html", "a b.css", "only/"]);
    assert.deepEqual(await Promise.all(["/.env", "/../secret.txt", "/%2e%2e/secret.txt", "/link.txt", "/none", "/%zz", "/docs/..%5c..%5csecret.txt"].map(at)), [null, null, null, null, null, null, null]);
  });
  test("serves pages with a refresh, parts of videos, and refuses other names", async (t) => {
    const { dir, put } = site();
    const s = await serve(dir).catch(() => null);
    if (!s) return t.skip("this environment can't open a local port");
    try {
      const get = (p: string, headers: Record<string, string> = {}) => new Promise<{ status: number; body: string; type: string }>((ok, no) => http.get({ port: s.port, host: "127.0.0.1", path: p, headers }, (r) => { let body = ""; r.on("data", (d) => { body += d; }).on("end", () => ok({ status: r.statusCode!, body, type: String(r.headers["content-type"]) })); }).on("error", no));
      assert.match((await get("/")).body, /^<body><h1>Hi<\/h1><script>new EventSource/);
      assert.deepEqual([(await get("/a%20b.css")).type, (await get("/.env")).status, (await get("/", { host: "evil.example" })).status], ["text/css; charset=utf-8", 404, 403]);
      assert.deepEqual(await get("/clip.mp4", { range: "bytes=2-4" }), { status: 206, body: "234", type: "video/mp4" });
      const told = new Promise<string>((ok) => http.get({ port: s.port, host: "127.0.0.1", path: "/__devspace_live" }, (r) => r.on("data", (d) => { if (String(d).startsWith("data")) ok(String(d)); }).on("error", () => {})).on("error", () => {}));
      setTimeout(() => put("index.html", "new"), 200);
      assert.match(await told, /data: 1/);
    } finally { s.close(); }
  });
  test("any page can be previewed in a browser session, with files beside it", () => {
    const files = { "app/page.html": '<link rel="stylesheet" href="../css/a.css"><script src="./b.js?v=1"></script>', "css/a.css": "a{}", "app/b.js": "go()" };
    const html = buildPreview(files, "app/page.html")!;
    assert.ok(html.includes("<style>a{}</style>") && html.includes(">go()</script>"));
    assert.equal(buildPreview(files), null);
  });
});

describe("watching the agent write", () => {
  test("a file as it arrives, piece by piece", () => {
    const reply = 'I will add it.\n<file path="src/a.js">\nconst a = 1;\nlet b;\n</file>\nDone.';
    const at = (n: number) => liveWrite(reply.slice(0, n));
    assert.equal(at(20), null);
    assert.deepEqual(liveWrite('<file path="./src/a.js">\ncon'), { path: "src/a.js", kind: "file", content: "con", done: false });
    assert.deepEqual(liveWrite(reply), { path: "src/a.js", kind: "file", content: "const a = 1;\nlet b;", done: true });
    // The text only ever grows, and a half-typed closing tag is never shown as code.
    let last = "";
    for (let n = reply.indexOf("const"); n <= reply.indexOf("</file>") + 7; n++) {
      const w = at(n);
      assert.ok(w?.kind === "file" && !w.content.includes("</"), String(n));
      assert.ok(w.content.trimEnd().startsWith(last.trimEnd()) || last.trimEnd().startsWith(w.content.trimEnd()));
      last = w.content;
    }
    assert.equal((liveWrite('<file path="a.md">\n```md\nhi') as { content: string }).content, "hi");
  });
  test("an edit: first the place, then the new text in it", () => {
    const base = "one\ntwo\nthree\n";
    const call = '<tool_call name="edit_file">{"path": "a.txt", "old": "two\\n", "new": "2 \\"x\\"\\n\\u0041\\n"}</tool_call>';
    const show = (n: number) => { const w = liveWrite(call.slice(0, n))!; const t = liveText(w, base); return [t.text, t.text.slice(t.from, t.to)]; };
    assert.deepEqual(show(call.indexOf('", "new')), [base, "two\n"]);
    assert.deepEqual(show(call.indexOf('2 \\"') + 1), ["one\n2three\n", "2"]);
    assert.deepEqual(show(call.length), ['one\n2 "x"\nA\nthree\n', '2 "x"\nA\n']);
    assert.deepEqual(liveText(liveWrite(call)!, null), { text: "", from: 0, to: 0 });
  });
  test("the newest of several, and strings that stop anywhere", () => {
    assert.equal(liveWrite('<file path="a">1</file><file path="b">2')!.path, "b");
    assert.equal(liveWrite('<file path="a">1</file><tool_call name="edit_file">{"pat')!.path, "a");
    assert.deepEqual([partialString('{"a": "x\\', "a"), partialString('{"a": "x\\u00', "a"), partialString('{"b": 1', "a")], [{ value: "x", done: false }, { value: "x", done: false }, null]);
  });
});
