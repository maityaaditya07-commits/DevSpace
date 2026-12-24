import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { before, describe, test } from "node:test";
import { newRoot, type AgentConfig, type RootConfig } from "../local/config.ts";
import { STATIC, staticCommand, detectProject, DevServers, findUrl, isLoopback } from "../local/dev.ts";
import { EnvStore } from "../local/env.ts";
import { createHandler } from "../local/http.ts";
import { Terminals } from "../local/terminal.ts";
import { Watchers } from "../local/watch.ts";

let base: string;
before(() => {
  base = realpathSync(mkdtempSync(path.join(os.tmpdir(), "devspace-devtools-")));
  process.env.DEVSPACE_HOME = path.join(base, ".devspace");
  Object.assign(process.env, { GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@e.com", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@e.com", GIT_CONFIG_NOSYSTEM: "1" });
});
let n = 0;
function project(files: Record<string, string>): RootConfig {
  const dir = path.join(base, `p${++n}`);
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    writeFileSync(path.join(dir, p), c);
  }
  mkdirSync(dir, { recursive: true });
  return newRoot(dir);
}
const until = async (check: () => boolean, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 25))) if (check()) return;
  throw new Error("timed out waiting");
};

describe("dev server detection", () => {
  test("finds the local URL in real dev server output", () => {
    assert.equal(findUrl("  VITE v5.0.0  ready in 300 ms\n\n  ➜  Local:   http://localhost:5173/\n  ➜  Network: use --host to expose"), "http://localhost:5173/");
    assert.equal(findUrl("   ▲ Next.js 15.0.0\n   - Local:        http://localhost:3001\n   - Network:      http://192.168.1.4:3001"), "http://localhost:3001/");
    assert.equal(findUrl("Serving HTTP on 127.0.0.1 port 54012 (http://127.0.0.1:54012/) ..."), "http://127.0.0.1:54012/");
    assert.equal(findUrl("\x1b[32mserver listening on http://0.0.0.0:8080/app\x1b[0m"), "http://localhost:8080/app");
    assert.equal(findUrl("Compiled successfully!\nYou can now view app in the browser.\n  Local:            http://localhost:3000\n"), "http://localhost:3000/");
    assert.equal(findUrl("see https://nextjs.org/docs for details"), null, "only local addresses");
    assert.equal(findUrl("http://localhost"), null, "a port is required");
  });

  test("previews only point at this computer", () => {
    assert.equal(isLoopback("http://localhost:5173/"), true);
    assert.equal(isLoopback("http://127.0.0.1:1/"), true);
    assert.equal(isLoopback("http://evil.example/"), false);
    assert.equal(isLoopback("file:///etc/passwd"), false);
    assert.equal(isLoopback("javascript:alert(1)"), false);
  });

  test("package manager, framework and the command to run", async () => {
    const vite = project({ "package.json": JSON.stringify({ scripts: { build: "vite build", dev: "vite", test: "vitest" }, devDependencies: { vite: "5" } }), "pnpm-lock.yaml": "" });
    assert.deepEqual(await detectProject(vite.path).then((p) => [p.packageManager, p.framework, p.suggested, p.scripts[0].name]), ["pnpm", "Vite", "pnpm run dev", "dev"]);
    const next = project({ "package.json": JSON.stringify({ scripts: { start: "next start" }, dependencies: { next: "15", react: "19" } }) });
    assert.deepEqual(await detectProject(next.path).then((p) => [p.packageManager, p.framework, p.suggested]), ["npm", "Next.js", "npm run start"]);
    const site = project({ "index.html": "<h1>hi</h1>" });
    const s = await detectProject(site.path);
    assert.equal(s.staticSite, true);
    assert.equal(s.suggested, STATIC);
    assert.match(staticCommand(), /static\.ts' \.$/);
    const none = project({ "notes.md": "x" });
    assert.equal((await detectProject(none.path)).suggested, null);
  });
});

describe("dev server lifecycle (real processes)", () => {
  // A stand-in server: prints an address like a dev server and keeps running (ports can't be opened in this sandbox).
  const fakeServer = `node -e "console.log('  ➜  Local:   http://localhost:5199/'); setInterval(() => {}, 1000)"`;

  test("start, detect the address, refuse a second start, stop", async () => {
    const root = project({ "package.json": JSON.stringify({ scripts: { dev: fakeServer } }) });
    const dev = new DevServers(new Terminals());
    const started = await dev.start(root);
    assert.equal(started.command, "npm run dev");
    await until(() => dev.status(root.id).state === "running");
    assert.equal(dev.status(root.id).url, "http://localhost:5199/");
    await assert.rejects(dev.start(root), /already running/);
    dev.stop(root.id);
    await until(() => dev.status(root.id).state === "exited");
  });

  test("a server that crashes shows as failed, with its output", async () => {
    const root = project({ "package.json": JSON.stringify({ scripts: { dev: `node -e "console.error('Error: Cannot find module vite'); process.exit(1)"` } }) });
    const dev = new DevServers(new Terminals());
    await dev.start(root);
    await until(() => dev.status(root.id).state === "failed");
    assert.match(dev.status(root.id).output, /Cannot find module vite/);
    assert.equal(dev.status(root.id).code, 1);
  });

  test("unknown scripts and projects without a start command are refused", async () => {
    const dev = new DevServers(new Terminals());
    await assert.rejects(dev.start(project({ "package.json": JSON.stringify({ scripts: { dev: "x" } }) }), "nope"), /no "nope" script/);
    await assert.rejects(dev.start(project({ "a.md": "x" })), /No way to start/);
  });
});

describe("Source Control and dev server endpoints", () => {
  const setup = (root: RootConfig) => {
    const terminals = new Terminals();
    const config: AgentConfig = { version: 1, token: "t".repeat(43), port: 4317, origins: [], roots: [root] };
    const handle = createHandler({ config, watchers: new Watchers(() => ({ close() {} })), terminals, env: new EnvStore(), dev: new DevServers(terminals), save: async () => {} });
    return (p: string, body?: Record<string, unknown>, actor = "user") =>
      handle(new Request(`http://127.0.0.1:4317${p}`, { method: body ? "POST" : "GET", body: body ? JSON.stringify({ root: root.id, ...body }) : undefined, headers: { authorization: `Bearer ${"t".repeat(43)}`, "x-devspace-actor": actor } }));
  };

  test("only the user, only paths inside the folder", async () => {
    const root = project({ "a.txt": "a" });
    const call = setup(root);
    assert.equal((await call(`/git/status?root=${root.id}`, undefined, "agent")).status, 200, "the agent may read status");
    assert.equal((await call("/git/stage", { paths: ["a.txt"] }, "agent")).status, 403, "but not change anything");
    assert.deepEqual(await (await call(`/git/status?root=${root.id}`)).json(), { repo: false });
    assert.equal((await call("/git/init", {})).status, 200);
    assert.equal((await call("/git/stage", { paths: ["../outside.txt"] })).status, 403);
    assert.equal((await call("/git/stage", { paths: [""] })).status, 400);
    assert.equal((await call("/git/stage", { paths: ["a.txt"] })).status, 200);
    const commit = await call("/git/commit", { message: "first" });
    assert.equal(commit.status, 200);
    assert.match(((await commit.json()) as { hash: string }).hash, /^[0-9a-f]{40}$/);
    const log = readFileSync(path.join(process.env.DEVSPACE_HOME!, "logs", "audit.log"), "utf8");
    assert.match(log, /"op":"git_commit"/);
  });

  test("discard is recoverable: a checkpoint for tracked files, the trash for untracked ones", async () => {
    const root = project({ "a.txt": "original" });
    const call = setup(root);
    await call("/git/init", {});
    await call("/git/stage", { paths: ["a.txt"] });
    await call("/git/commit", { message: "first" });
    writeFileSync(path.join(root.path, "a.txt"), "precious edit");
    writeFileSync(path.join(root.path, "scratch.txt"), "untracked");
    const r = (await (await call("/git/discard", { paths: ["a.txt", "scratch.txt"] })).json()) as { checkpoint: string };
    assert.equal(readFileSync(path.join(root.path, "a.txt"), "utf8"), "original");
    assert.equal(existsSync(path.join(root.path, "scratch.txt")), false);
    assert.equal(execFileSync("git", ["show", `refs/devspace/checkpoints/${r.checkpoint}:a.txt`], { cwd: root.path, encoding: "utf8" }), "precious edit", "the discarded edit can be restored");
    const restored = await call("/git/restore", { id: r.checkpoint });
    assert.equal(restored.status, 200);
    assert.equal(readFileSync(path.join(root.path, "a.txt"), "utf8"), "precious edit");
  });

  test("a conflict can't be marked resolved while markers remain", async () => {
    const root = project({ "a.txt": "x" });
    const call = setup(root);
    await call("/git/init", {});
    writeFileSync(path.join(root.path, "a.txt"), "<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> other\n");
    const r = await call("/git/resolve", { path: "a.txt" });
    assert.equal(r.status, 409);
    assert.match(((await r.json()) as { error: { message: string } }).error.message, /conflict markers/);
  });
});
