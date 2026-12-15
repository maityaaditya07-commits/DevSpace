import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { before, beforeEach, describe, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import { diffLines, diffStats } from "../lib/diff";
import { lighten } from "../lib/engine/runner";
import type { ToolCallRecord } from "../lib/engine/types";
import { linkComponent, MD_PLUGINS } from "../lib/markdown";
import { sessionEmail, userKey } from "../lib/store";

// A browser-like localStorage for the modules that use it.
const mem = new Map<string, string>();
before(() => {
  Object.assign(globalThis, {
    localStorage: {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, String(v)),
      removeItem: (k: string) => void mem.delete(k),
      key: (i: number) => [...mem.keys()][i] ?? null,
      get length() { return mem.size; },
    },
  });
});
const signIn = (email: string) => mem.set("session", JSON.stringify({ email, name: email }));

// ---------------------------------------------------------------- chat history

describe("chat history", async () => {
  const chats = await import("../lib/chats");
  const stored = new Map<string, unknown>();
  let failPut = false;
  beforeEach(() => {
    stored.clear();
    failPut = false;
    chats.setChatBackend({
      get: async (k) => stored.get(k) as never,
      put: async (k, v) => { if (failPut) throw new Error("QuotaExceededError"); stored.set(k, structuredClone(v)); },
      remove: async (k) => void stored.delete(k),
    });
  });
  const chat = (id: string, text: string, updated = Date.now()) => ({ id, title: text, messages: [{ role: "user" as const, content: text }], updated });

  test("chats saved by older versions in localStorage move to IndexedDB, and the old copy goes only after", async () => {
    signIn("old@x.test");
    mem.set("u:old@x.test:chats", JSON.stringify([chat("c1", "legacy question", 1)]));
    await chats.loadChats("old@x.test");
    assert.equal(chats.getChat("c1")?.title, "legacy question");
    assert.deepEqual((stored.get("u:old@x.test:chats") as { id: string }[]).map((c) => c.id), ["c1"]);
    assert.equal(mem.has("u:old@x.test:chats"), false, "removed only after it was stored");
  });

  test("a failed save is reported, the chat stays on screen, and the old copy is kept", async () => {
    signIn("full@x.test");
    mem.set("u:full@x.test:chats", JSON.stringify([chat("k1", "keep me", 1)]));
    failPut = true;
    await chats.loadChats("full@x.test");
    assert.equal(mem.has("u:full@x.test:chats"), true, "nothing is lost when storage fails");
    chats.saveChat(chat("k2", "big image chat"));
    await chats.flushChats();
    assert.equal(chats.getChat("k2")?.title, "big image chat");
    assert.match(chats.chatsSaveError(), /Couldn't save your chats[\s\S]*QuotaExceededError/, "shown in Chat, not just the console");
    failPut = false;
    chats.saveChat(chat("k3", "after space was freed"));
    await chats.flushChats();
    assert.deepEqual((stored.get("u:full@x.test:chats") as { id: string }[]).map((c) => c.id).sort(), ["k1", "k2", "k3"]);
    assert.equal(chats.chatsSaveError(), "", "the error clears once saving works again");
  });

  test("accounts never see each other's chats; deleting an account removes only its own", async () => {
    signIn("a@x.test");
    await chats.loadChats("a@x.test");
    chats.saveChat(chat("a1", "A's secret plan"));
    signIn("b@x.test");
    await chats.loadChats("b@x.test");
    assert.equal(chats.getChat("a1"), undefined, "B can't read A's chat");
    chats.saveChat(chat("b1", "B's chat"));
    await chats.flushChats();
    chats.purgeUserChats("a@x.test");
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(stored.has("u:a@x.test:chats"), false);
    assert.equal(stored.has("u:b@x.test:chats"), true);
    assert.equal(chats.getChat("b1")?.title, "B's chat");
  });

  test("everything else a user stores is namespaced by account", () => {
    signIn("c@x.test");
    assert.equal(sessionEmail(), "c@x.test");
    assert.equal(userKey("model"), "u:c@x.test:model");
    signIn("d@x.test");
    assert.equal(userKey("model"), "u:d@x.test:model");
  });
});

// ---------------------------------------------------------------- untrusted model output

describe("model output can't run code in DevSpace", () => {
  const render = (text: string) => renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: MD_PLUGINS, components: { a: linkComponent } }, text));

  test("HTML and script in a reply are shown as text, unsafe links are dropped, links open in a new tab", () => {
    const html = render('Hi <script>alert(1)</script> <img src=x onerror="alert(2)"> [click](javascript:alert(3)) [site](https://example.com) ![x](data:text/html,<script>alert(4)</script>)');
    assert.doesNotMatch(html, /<script/i);
    assert.doesNotMatch(html, /<img[^>]*onerror/i);
    assert.doesNotMatch(html, /href="javascript:/i);
    assert.doesNotMatch(html, /src="data:text\/html/i);
    assert.match(html, /<a href="https:\/\/example.com" target="_blank" rel="noopener noreferrer nofollow">site<\/a>/);
  });

  test("every preview frame is sandboxed; only the live dev-server preview may keep its own origin, and never DevSpace's", () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = path.join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.tsx$/.test(name)) files.push(p);
      }
    };
    walk(path.join(import.meta.dirname, "..", "components"));
    let frames = 0;
    for (const file of files) {
      const src = readFileSync(file, "utf8");
      for (const m of src.matchAll(/<iframe\b[\s\S]*?\/>/g)) {
        frames++;
        assert.match(m[0], /sandbox="/, `${file}: an iframe without a sandbox`);
        if (/allow-same-origin/.test(m[0])) {
          assert.match(file, /LivePreview\.tsx$/, `${file}: allow-same-origin outside the live dev-server preview`);
          assert.match(src, /sameOrigin\s*=[\s\S]*?\.origin === window\.location\.origin/, "the live preview checks it is not DevSpace's own origin");
          assert.match(src, /target && !sameOrigin \?/, "and only frames other origins");
        }
      }
    }
    assert.ok(frames >= 4, `found ${frames} frames`);
  });
});

// ---------------------------------------------------------------- performance

describe("performance limits", () => {
  test("a one-line edit in a 50,000-line file is an exact diff, computed quickly", () => {
    const before = Array.from({ length: 50_000 }, (_, i) => `line ${i}`).join("\n");
    const after = before.replace("line 25000\n", "line 25000 (edited)\n");
    const t = performance.now();
    const d = diffLines(before, after);
    const ms = performance.now() - t;
    assert.deepEqual(diffStats(d), { added: 1, removed: 1 });
    assert.equal(d.length, 50_001);
    assert.ok(ms < 500, `took ${Math.round(ms)} ms`);
  });

  test("diffs stay correct at the edges", () => {
    const show = (a: string, b: string) => diffLines(a, b).map((l) => l.t + l.text).join("|");
    assert.equal(show("", "x"), "+x");
    assert.equal(show("a\nb", "a\nb"), " a| b");
    assert.equal(show("a\nb", "x\na\nb"), "+x| a| b");
    assert.equal(show("a\nb", "a\nb\ny"), " a| b|+y");
    assert.equal(show("a\nb\nc", "a\nc"), " a|-b| c");
    assert.equal(show("x\nx\nx", "x\nx"), " x| x|-x");
  });

  test("long Cowork tasks keep only the newest few screenshots", () => {
    const shot = (i: number): ToolCallRecord => ({ id: `c${i}`, key: `k${i}`, stepId: "s", tool: "browser_screenshot", args: {}, status: "ok", startedAt: i, result: { ok: true, text: `shot ${i}`, data: { image: "x".repeat(150_000) } } });
    const small: ToolCallRecord = { id: "s", key: "s", stepId: "s", tool: "web_search", args: {}, status: "ok", startedAt: 0, result: { ok: true, text: "hits", data: [{ url: "https://a" }] } };
    const out = lighten([small, ...Array.from({ length: 6 }, (_, i) => shot(i))]);
    assert.deepEqual(out.map((c) => c.result?.data !== undefined), [true, false, false, false, true, true, true]);
    assert.match(out[1].result!.text, /no longer stored/);
    assert.deepEqual(out[0], small, "small results are untouched");
  });
});

describe("the real terminal", () => {
  test("the PTY helper can't shadow Python's own modules, and runs isolated", () => {
    const local = path.join(import.meta.dirname, "..", "local");
    // A helper named like a standard module (pty.py) made `import pty` load itself: the PTY never worked.
    const stdlib = new Set(["pty", "os", "sys", "select", "signal", "fcntl", "termios", "struct", "io", "json"]);
    for (const f of readdirSync(local).filter((n) => n.endsWith(".py"))) assert.equal(stdlib.has(f.replace(/\.py$/, "")), false, `${f} shadows a standard module`);
    const term = readFileSync(path.join(local, "terminal.ts"), "utf8");
    assert.equal((term.match(/spawn\((?:python|this\.o\.pty!\.python), \["-I",/g) ?? []).length, 2, "the probe and the sessions both run Python isolated");
  });
});
