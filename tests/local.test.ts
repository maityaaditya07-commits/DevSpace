import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { before, describe, test } from "node:test";
import { newRoot, type AgentConfig, type RootConfig } from "../local/config.ts";
import * as ops from "../local/fs.ts";
import { createHandler } from "../local/http.ts";
import { checkRoot, cleanRel, FsError, resolveIn } from "../local/paths.ts";
import type { FsEvent } from "../local/protocol.ts";
import { Watchers } from "../local/watch.ts";

let base: string;
let root: RootConfig;
let outside: string;

before(() => {
  base = mkdtempSync(path.join(os.tmpdir(), "devspace-local-"));
  process.env.DEVSPACE_HOME = path.join(base, "home", ".devspace");
  const proj = path.join(base, "home", "proj");
  outside = path.join(base, "outside");
  mkdirSync(path.join(proj, "src"), { recursive: true });
  mkdirSync(path.join(proj, "node_modules", "lib"), { recursive: true });
  mkdirSync(outside);
  writeFileSync(path.join(outside, "secret.txt"), "top secret");
  writeFileSync(path.join(proj, "src", "app.js"), "console.log('hi');\r\nconst x = 1;\r\n");
  writeFileSync(path.join(proj, "node_modules", "lib", "index.js"), "module.exports = 'hi';");
  writeFileSync(path.join(proj, ".env"), "API_KEY=abc");
  writeFileSync(path.join(proj, ".env.example"), "API_KEY=");
  symlinkSync(outside, path.join(proj, "escape"));
  symlinkSync(path.join(proj, "src", "app.js"), path.join(proj, "app-link.js"));
  root = newRoot(realpathSync(proj));
});

const rejects = async (p: Promise<unknown>, code: string) => {
  await assert.rejects(p, (e: unknown) => e instanceof FsError && e.code === code);
};

describe("paths", () => {
  test("relative paths only: no absolute, home, drive or parent paths", () => {
    assert.equal(cleanRel("./src//app.js"), "src/app.js");
    assert.equal(cleanRel(""), "");
    for (const bad of ["/etc/passwd", "~/x", "C:\\x", "\\\\server\\x"]) assert.throws(() => cleanRel(bad), (e: FsError) => e.code === "bad_path", bad);
    for (const bad of ["../x", "src/../../x", "src\\..\\..\\x"]) assert.throws(() => cleanRel(bad), (e: FsError) => e.code === "forbidden", bad);
    assert.throws(() => cleanRel("a\0b"));
  });

  test("symlinks cannot escape the root", async () => {
    await rejects(resolveIn(root.path, "escape/secret.txt"), "forbidden");
    await rejects(resolveIn(root.path, "escape/new/file.txt"), "forbidden");
    await rejects(ops.read(root, "escape/secret.txt", "user"), "forbidden");
    await rejects(ops.write(root, { path: "escape/planted.txt", content: "x" }, "user"), "forbidden");
    assert.deepEqual(readdirSync(outside), ["secret.txt"], "nothing was written outside");
    const inside = await ops.read(root, "app-link.js", "user");
    assert.match(inside.content ?? "", /console\.log/);
  });

  test("approved roots must be project folders", async () => {
    const home = path.join(base, "home");
    mkdirSync(path.join(home, ".ssh"), { recursive: true });
    writeFileSync(path.join(base, "file.txt"), "x");
    await rejects(checkRoot("relative/path", home), "bad_path");
    await rejects(checkRoot(path.join(base, "missing"), home), "not_found");
    await rejects(checkRoot(path.join(base, "file.txt"), home), "not_dir");
    await rejects(checkRoot("/", home), "forbidden");
    await rejects(checkRoot(home, home), "forbidden");
    await rejects(checkRoot(base, home), "forbidden"); // contains the home folder
    await rejects(checkRoot(path.join(home, ".ssh"), home), "forbidden");
    await rejects(checkRoot("/etc", home), "forbidden");
    assert.equal(await checkRoot(path.join(home, "proj"), home), root.path);
  });
});

describe("filesystem operations", () => {
  test("lists lazily: folders first, ignored folders hidden, outside links flagged", async () => {
    const entries = await ops.list(root, "");
    assert.deepEqual(entries.map((e) => e.name), ["src", ".env", ".env.example", "app-link.js", "escape"]);
    assert.equal(entries.find((e) => e.name === "escape")?.outside, true);
    assert.ok(!entries.some((e) => e.name === "node_modules"));
    assert.ok((await ops.list(root, "", { showIgnored: true })).some((e) => e.name === "node_modules"));
    await rejects(ops.list(root, "nope"), "not_found");
  });

  test("encodings and line endings round-trip byte for byte", async () => {
    const cases: [string, Buffer][] = [
      ["bom.txt", Buffer.from([0xef, 0xbb, 0xbf, 0x68, 0xc3, 0xa9])],
      ["le.txt", Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("héllo", "utf16le")])],
      ["be.txt", Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from("héllo", "utf16le").swap16()])],
      ["latin.txt", Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x80, 0x0d, 0x0a])],
    ];
    for (const [name, bytes] of cases) {
      writeFileSync(path.join(root.path, name), bytes);
      const f = await ops.read(root, name, "user");
      await ops.write(root, { path: name, content: f.content, encoding: f.encoding, bom: f.bom, expectHash: f.hash }, "user");
      assert.deepEqual(readFileSync(path.join(root.path, name)), bytes, name);
    }
    const app = await ops.read(root, "src/app.js", "user");
    assert.match(app.content ?? "", /\r\n/, "CRLF kept");
    await rejects(ops.write(root, { path: "latin.txt", content: "naïve ☃", encoding: "latin1" }, "user"), "encoding");
    writeFileSync(path.join(root.path, "img.bin"), Buffer.from([0x89, 0x50, 0x00, 0x01]));
    const bin = await ops.read(root, "img.bin", "user");
    assert.equal(bin.binary, true);
    assert.equal(bin.content, null);
  });

  test("writes are atomic and refuse to overwrite external changes", async () => {
    const f = await ops.write(root, { path: "src/new/deep.js", content: "a", expectHash: null }, "user");
    await rejects(ops.write(root, { path: "src/new/deep.js", content: "b", expectHash: null }, "user"), "exists");
    writeFileSync(path.join(root.path, "src/new/deep.js"), "edited in another editor");
    await rejects(ops.write(root, { path: "src/new/deep.js", content: "c", expectHash: f.hash }, "user"), "conflict");
    assert.equal(readFileSync(path.join(root.path, "src/new/deep.js"), "utf8"), "edited in another editor");
    assert.ok(!readdirSync(path.join(root.path, "src/new")).some((n) => n.endsWith(".tmp")), "no temp files left");
  });

  test("the agent is refused credential files; the user is not", async () => {
    await rejects(ops.read(root, ".env", "agent"), "sensitive");
    await rejects(ops.write(root, { path: "keys/server.pem", content: "x" }, "agent"), "sensitive");
    assert.equal((await ops.read(root, ".env", "user")).content, "API_KEY=abc");
    assert.equal((await ops.read(root, ".env.example", "agent")).content, "API_KEY=");
    const agentHits = await ops.search(root, "API_KEY", "", "agent");
    assert.deepEqual(agentHits.hits, [".env.example:1: API_KEY="]);
    root.deny = ["private-notes.md"];
    writeFileSync(path.join(root.path, "private-notes.md"), "x");
    await rejects(ops.read(root, "private-notes.md", "agent"), "sensitive");
    root.deny = [];
  });

  test("search and file listing skip ignored folders and stay bounded", async () => {
    const r = await ops.search(root, "hi", "", "user");
    assert.ok(r.hits.some((h) => h.startsWith("src/app.js:1:")));
    assert.ok(!r.hits.some((h) => h.startsWith("node_modules")));
    const all = await ops.files(root, "", 3);
    assert.equal(all.paths.length, 3);
    assert.equal(all.truncated, true);
  });

  test("rename, mkdir, delete to trash and restore", async () => {
    await ops.mkdir(root, "docs/guides");
    await rejects(ops.mkdir(root, "docs"), "exists");
    await ops.write(root, { path: "docs/a.md", content: "# A" }, "user");
    await rejects(ops.rename(root, "docs", "docs/guides/docs", "user"), "bad_path");
    await rejects(ops.rename(root, "docs/a.md", "src/app.js", "user"), "exists");
    await ops.rename(root, "docs/a.md", "docs/b.md", "user");
    await rejects(ops.remove(root, "docs", "user"), "not_empty");
    const t = await ops.remove(root, "docs", "user", true);
    assert.equal(readdirSync(root.path).includes("docs"), false);
    await ops.restore(root, t.id);
    assert.equal(readFileSync(path.join(root.path, "docs/b.md"), "utf8"), "# A");
    await rejects(ops.remove(root, "", "user", true), "forbidden");
  });
});

describe("HTTP API", () => {
  const config = (): AgentConfig => ({ version: 1, token: "t".repeat(43), port: 4317, origins: ["http://localhost:3000"], roots: [root] });
  const call = (handle: (r: Request) => Promise<Response>, pathname: string, init: RequestInit & { token?: string | null; host?: string; origin?: string; actor?: string } = {}) => {
    const headers = new Headers(init.headers);
    if (init.token !== null) headers.set("authorization", `Bearer ${init.token ?? "t".repeat(43)}`);
    if (init.origin) headers.set("origin", init.origin);
    if (init.actor) headers.set("x-devspace-actor", init.actor);
    return handle(new Request(`http://${init.host ?? "127.0.0.1:4317"}${pathname}`, { ...init, headers }));
  };

  test("only the app's origin, on loopback, with the token", async () => {
    const handle = createHandler({ config: config(), watchers: new Watchers(() => ({ close() {} })), save: async () => {} });
    assert.equal((await call(handle, "/roots", { origin: "https://evil.example" })).status, 403);
    assert.equal((await call(handle, "/roots", { host: "evil.example:4317" })).status, 403, "DNS rebinding");
    assert.equal((await call(handle, "/roots", { token: null })).status, 401);
    assert.equal((await call(handle, "/roots", { token: "x".repeat(43) })).status, 401);
    const pre = await call(handle, "/fs/read", { method: "OPTIONS", token: null, origin: "http://localhost:3000" });
    assert.equal(pre.headers.get("access-control-allow-private-network"), "true");
    assert.equal(pre.headers.get("access-control-allow-origin"), "http://localhost:3000");
    const ok = await call(handle, "/roots", { origin: "http://localhost:3000" });
    assert.equal(ok.status, 200);
    assert.equal(((await ok.json()) as { roots: unknown[] }).roots.length, 1);
  });

  test("approve, list, read and write; the agent can't approve folders; changes are audited", async () => {
    const cfg = config();
    cfg.roots = [];
    const handle = createHandler({ config: cfg, watchers: new Watchers(() => ({ close() {} })), save: async () => {} });
    const body = (v: unknown) => ({ method: "POST", body: JSON.stringify(v) });
    assert.equal((await call(handle, "/roots", { ...body({ path: root.path }), actor: "agent" })).status, 403);
    const approved = (await (await call(handle, "/roots", body({ path: root.path }))).json()) as { root: { id: string } };
    const id = approved.root.id;
    const listed = (await (await call(handle, `/fs/list?root=${id}&path=src`)).json()) as { entries: { name: string }[] };
    assert.deepEqual(listed.entries.map((e) => e.name), ["new", "app.js"]);
    const read = (await (await call(handle, `/fs/read?root=${id}&path=src/app.js`)).json()) as { file: { hash: string } };
    const w = await call(handle, "/fs/write", body({ root: id, path: "src/app.js", content: "ok\r\n", expectHash: read.file.hash }));
    assert.equal(w.status, 200);
    assert.equal((await call(handle, "/fs/write", body({ root: id, path: "src/app.js", content: "x", expectHash: read.file.hash }))).status, 409);
    assert.equal((await call(handle, `/fs/read?root=${id}&path=.env`, { actor: "agent" })).status, 403);
    assert.equal((await call(handle, `/fs/read?root=nope&path=a`)).status, 404);
    assert.equal((await call(handle, "/fs/write", { method: "POST", body: "not json" })).status, 400);
    assert.equal((await call(handle, `/fs/read?root=${id}&path=../../etc/passwd`)).status, 403);
    const log = readFileSync(path.join(process.env.DEVSPACE_HOME!, "logs", "audit.log"), "utf8");
    assert.match(log, /"op":"write".*"path":"src\/app.js"/);
  });

  test("the change stream sends status and events", async () => {
    let emit: (f: string | null) => void = () => {};
    const watchers = new Watchers((_dir, onChange) => { emit = onChange; return { close() {} }; });
    const handle = createHandler({ config: config(), watchers, save: async () => {} });
    const ctrl = new AbortController();
    const res = await call(handle, `/watch?root=${root.id}`, { signal: ctrl.signal });
    const reader = res.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    assert.match(first, /event: status\ndata: \{"watching":true\}/);
    writeFileSync(path.join(root.path, "src", "watched.js"), "1");
    emit(path.join("src", "watched.js"));
    const next = new TextDecoder().decode((await reader.read()).value);
    assert.match(next, /"path":"src\/watched.js","type":"change","kind":"file"/);
    ctrl.abort();
  });
});

describe("watchers", () => {
  test("debounced events, ignored paths skipped, deletes detected, fallback on watch errors", async () => {
    let emit: (f: string | null) => void = () => {};
    let fail: (e: Error) => void = () => {};
    const w = new Watchers((_d, onChange, onError) => { emit = onChange; fail = onError; return { close() {} }; });
    w.start(root);
    const got: FsEvent[] = [];
    w.subscribe(root.id, (e) => got.push(e));
    emit("node_modules/lib/index.js");
    emit("src/.app.js.devspace-0a1b2c3d.tmp");
    emit("src/app.js");
    emit("src/app.js");
    emit("gone.txt");
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(got.map((e) => `${e.path}:${e.type}`).sort(), ["gone.txt:delete", "src/app.js:change"]);
    assert.equal(w.since(root.id, got[0].seq).length, 1);
    fail(Object.assign(new Error("too many"), { code: "EMFILE" }));
    assert.equal(w.status(root.id).watching, false);
    assert.match(w.status(root.id).watchError ?? "", /re-checking/);
  });
});
