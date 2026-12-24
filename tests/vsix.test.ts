import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { deflateRawSync } from "node:zlib";
import { CompletionContext } from "@codemirror/autocomplete";
import { EditorState } from "@codemirror/state";
import { mergeSnippets, snippetSource } from "../lib/code/snippets";
import { readVsix, shortcutsFromVsCode } from "../lib/code/vscode";
import { openZip } from "../lib/code/zip";

/** A minimal ZIP: even files stored as they are, odd ones compressed. */
function zip(files: Record<string, string>): Uint8Array<ArrayBuffer> {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let at = 0;
  Object.entries(files).forEach(([name, text], i) => {
    const raw = Buffer.from(text);
    const data = i % 2 ? deflateRawSync(raw) : raw;
    const n = Buffer.from(name);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(i % 2 ? 8 : 0, 8); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(i % 2 ? 8 : 0, 10); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    local.push(h, n, data);
    central.push(c, n);
    at += 30 + n.length + data.length;
  });
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16);
  return new Uint8Array(Buffer.concat([...local, dir, end]));
}
const ext = (manifest: object, files: Record<string, string> = {}) => zip({ "extension/package.json": JSON.stringify({ name: "x", publisher: "me", version: "1.2.3", ...manifest }), ...Object.fromEntries(Object.entries(files).map(([k, v]) => [`extension/${k}`, v])) });

describe("VS Code packages", () => {
  test("stored and compressed files are read; broken archives are refused", async () => {
    const z = openZip(zip({ "a.txt": "plain", "b/é.txt": "packed ".repeat(500) }));
    assert.deepEqual(z.names, ["a.txt", "b/é.txt"]);
    assert.equal(await z.text("a.txt"), "plain");
    assert.equal((await z.text("b/é.txt"))!.length, 3500);
    assert.equal(await z.text("nope"), null);
    assert.throws(() => openZip(new Uint8Array(10)), /not a valid/);
    assert.throws(() => openZip(new TextEncoder().encode("hello, this is not a zip archive at all")), /not a valid/);
  });

  test("themes (with the file they build on), snippets and shortcuts", async () => {
    const got = await readVsix(ext({
      displayName: "%title%", main: "./code.js",
      contributes: {
        themes: [{ label: "Night", path: "./themes/night.json" }, { label: "Old", path: "./themes/old.tmTheme" }],
        snippets: [{ language: "typescriptreact", path: "./s.json" }, { language: "cobol", path: "./s.json" }],
        keybindings: [{ command: "editor.action.rename", key: "ctrl+r ctrl+r", mac: "cmd+r cmd+r" }, { command: "x.unknown", key: "f1" }],
      },
    }, {
      "package.nls.json": '{ "title": "My Pack" }',
      "themes/night.json": '{ "include": "../base.json", "colors": { "sideBar.background": "#000011" } }',
      "base.json": '{ "colors": { "editor.background": "#000022", "editor.foreground": "#eeeeff", }, "tokenColors": [{ "scope": "string", "settings": { "foreground": "#88ff88" } }] }',
      "s.json": '{ "Hook": { "prefix": "us", "body": "useState($1)" } }',
    }), true);
    assert.deepEqual([got.id, got.name, got.version], ["me.x", "My Pack", "1.2.3"]);
    assert.deepEqual(got.themes!.map((t) => [t.id, t.name, t.colors.bg, t.colors.side, t.colors["syn-str"]]), [["me.x:vs-night", "Night", "#000022", "#000011", "#88ff88"]]);
    assert.deepEqual(got.snippets!.map((s) => [s.prefix, s.lang]), [["us", "tsx"]]);
    assert.deepEqual(got.keys, { lspRename: "cmd+r cmd+r" });
  });

  test("an extension that is only code is refused, and says so", async () => {
    await assert.rejects(readVsix(ext({ displayName: "Runner", main: "./a.js", contributes: { commands: [] } }), true), /Runner has no themes.*code, which DevSpace doesn't run/);
    await assert.rejects(readVsix(zip({ "other.txt": "" }), true), /not a VS Code extension/);
  });

  test("a keybindings.json", () => {
    const list = [{ key: "ctrl+k ctrl+down", command: "workbench.action.splitEditorDown" }, { key: "ctrl+p", command: "-workbench.action.quickOpen" }, { key: "ctrl+", command: "actions.find" }, null, { command: 3 }];
    assert.deepEqual(shortcutsFromVsCode(list, false), { splitDown: "mod+k mod+arrowdown", quickOpen: "" });
    assert.deepEqual(shortcutsFromVsCode([{ key: "ctrl+g", command: "workbench.action.gotoLine" }], true), { goto: "ctrl+g" });
    assert.deepEqual(shortcutsFromVsCode({}, true), {});
  });

  test("one file listed for four languages gives each snippet once", async () => {
    const langs = ["javascript", "javascriptreact", "typescript", "typescriptreact"];
    const got = await readVsix(ext({ contributes: { snippets: langs.map((language) => ({ language, path: "./s.json" })) } }, {
      "s.json": JSON.stringify(Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`S${i}`, { prefix: `s${i}`, body: `x${i}()`, scope: langs.join(",") }]))),
    }), true);
    assert.equal(got.snippets!.length, 600);
    assert.ok(got.snippets!.every((s) => s.lang === "javascript"));
    const one = { id: "a", prefix: "a", label: "a", body: "a" };
    assert.deepEqual(mergeSnippets([{ ...one, lang: "tsx" }, { ...one, lang: "python" }]).map((s) => s.lang), ["tsx", "python"]);
  });

  test("the editor keeps the same suggestion source while you type, and it answers", async () => {
    const { editorAdapter, createSink } = await import("../lib/code/cm");
    let state = editorAdapter(createSink()).create("a.js", "") as EditorState;
    const sources = () => state.languageDataAt<unknown>("autocomplete", 0);
    assert.ok(sources().includes(snippetSource("javascript")));
    state = state.update({ changes: { from: 0, insert: "clg" }, selection: { anchor: 3 } }).state;
    assert.ok(sources().includes(snippetSource("javascript")));
    const got = await snippetSource("javascript")(new CompletionContext(state, 3, false));
    assert.ok(got?.options.some((o) => o.label === "clg"));
  });
});
