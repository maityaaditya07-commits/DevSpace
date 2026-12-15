import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { before, describe, test } from "node:test";
import { copyName, moveTarget, pasteTarget } from "../lib/code/tree";
import { newRoot, type AgentConfig, type RootConfig } from "../local/config.ts";
import { createHandler } from "../local/http.ts";
import { Watchers } from "../local/watch.ts";

describe("naming copies and moves", () => {
  test("copies get VS Code's names", () => {
    assert.equal(copyName("a.js", new Set(["a.js"])), "a copy.js");
    assert.equal(copyName("a.js", new Set(["a.js", "a copy.js"])), "a copy 2.js");
    assert.equal(copyName("a copy.js", new Set(["a.js", "a copy.js"])), "a copy 2.js", "copying a copy doesn't pile up 'copy copy'");
    assert.equal(copyName("Makefile", new Set(["Makefile"])), "Makefile copy");
    assert.equal(copyName(".env.example", new Set([".env.example"])), ".env copy.example");
    assert.equal(copyName("src.v2", new Set(["src.v2"]), true), "src.v2 copy", "folders keep dots in their names");
    assert.equal(copyName("new.js", new Set(["a.js"])), "new.js", "a free name is kept");
    assert.equal(pasteTarget("src/a.js", "lib", ["a.js"], false), "lib/a copy.js");
    assert.equal(pasteTarget("src/a.js", "", [], false), "a.js");
  });

  test("moves: into a folder, never into itself, nothing to do in the same place", () => {
    assert.deepEqual(moveTarget("src/a.js", "lib"), { to: "lib/a.js" });
    assert.deepEqual(moveTarget("src/a.js", ""), { to: "a.js" });
    assert.deepEqual(moveTarget("src/a.js", "src"), { same: true });
    assert.match((moveTarget("src", "src/deep") as { error: string }).error, /into itself/);
    assert.match((moveTarget("src", "src") as { error: string }).error, /into itself/);
    assert.deepEqual(moveTarget("src", "srcs"), { to: "srcs/src" }, "a folder whose name starts the same is a different folder");
  });
});

describe("copying in a real folder (local service)", () => {
  let base: string;
  let root: RootConfig;
  let outside: string;
  const TOKEN = "t".repeat(43);
  let call: (p: string, body?: Record<string, unknown>, actor?: string) => Promise<Response>;
  before(() => {
    base = realpathSync(mkdtempSync(path.join(os.tmpdir(), "devspace-files-")));
    process.env.DEVSPACE_HOME = path.join(base, ".devspace");
    const dir = path.join(base, "project");
    mkdirSync(path.join(dir, "src", "deep"), { recursive: true });
    writeFileSync(path.join(dir, "src", "a.js"), "export const a = 1;\n");
    writeFileSync(path.join(dir, "src", "deep", "b.js"), "b\n");
    writeFileSync(path.join(dir, ".env"), "SECRET=1\n");
    outside = path.join(base, "outside.txt");
    writeFileSync(outside, "private\n");
    symlinkSync(outside, path.join(dir, "src", "link.txt"));
    root = newRoot(dir);
    const config: AgentConfig = { version: 1, token: TOKEN, port: 4317, origins: [], roots: [root] };
    const handle = createHandler({ config, watchers: new Watchers(() => ({ close() {} })), save: async () => {} });
    call = (p, body, actor = "user") => handle(new Request(`http://127.0.0.1:4317${p}`, { method: body ? "POST" : "GET", body: body ? JSON.stringify(body) : undefined, headers: { authorization: `Bearer ${TOKEN}`, "x-devspace-actor": actor } }));
  });

  test("a file and a whole folder are copied; nothing is overwritten", async () => {
    const r = await call("/fs/copy", { root: root.id, from: "src/a.js", to: "src/a copy.js" });
    assert.equal(r.status, 200);
    assert.equal(readFileSync(path.join(root.path, "src", "a copy.js"), "utf8"), "export const a = 1;\n");
    assert.equal((await call("/fs/copy", { root: root.id, from: "src", to: "lib" })).status, 200);
    assert.equal(readFileSync(path.join(root.path, "lib", "deep", "b.js"), "utf8"), "b\n");
    const again = await call("/fs/copy", { root: root.id, from: "src/a.js", to: "src/a copy.js" });
    assert.equal(again.status, 409, "the existing copy is not overwritten");
  });

  test("a folder can't be copied into itself; paths can't leave the folder", async () => {
    assert.equal((await call("/fs/copy", { root: root.id, from: "src", to: "src/deep/again" })).status, 400);
    assert.equal((await call("/fs/copy", { root: root.id, from: "../outside.txt", to: "stolen.txt" })).status, 403);
    assert.equal(existsSync(path.join(root.path, "stolen.txt")), false);
  });

  test("a link to outside the folder can't be copied (its content would come in); links inside stay links", async () => {
    const r = await call("/fs/copy", { root: root.id, from: "src/link.txt", to: "link2.txt" });
    assert.equal(r.status, 403);
    assert.equal(existsSync(path.join(root.path, "link2.txt")), false);
    // A folder holding a link that stays inside: the copy keeps it as a link.
    mkdirSync(path.join(root.path, "linked"));
    symlinkSync(path.join(root.path, "src", "a.js"), path.join(root.path, "linked", "to-a.js"));
    assert.equal((await call("/fs/copy", { root: root.id, from: "linked", to: "linked2" })).status, 200);
    const copied = path.join(root.path, "linked2", "to-a.js");
    assert.equal(lstatSync(copied).isSymbolicLink(), true);
    assert.equal(readlinkSync(copied), path.join(root.path, "src", "a.js"));
  });

  test("the agent can't copy credential files, and every copy is in the activity log", async () => {
    const r = await call("/fs/copy", { root: root.id, from: ".env", to: "env-copy.txt" }, "agent");
    assert.notEqual(r.status, 200);
    assert.equal(existsSync(path.join(root.path, "env-copy.txt")), false);
    const log = (await (await call(`/audit?root=${root.id}`)).json()) as { entries: { op: string; to?: string }[] };
    assert.ok(log.entries.some((e) => e.op === "copy" && e.to === "lib"));
  });
});
