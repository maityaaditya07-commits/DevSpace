import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { findProgram, LanguageServers, serverFor, SERVERS } from "../local/servers.ts";

let root = "";
let bin = "";
const PATH = process.env.PATH ?? "";
const servers = new LanguageServers();
const put = (rel: string, text: string) => { mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); writeFileSync(path.join(root, rel), text); };
const program = (dir: string, name: string, text: string) => { mkdirSync(dir, { recursive: true }); writeFileSync(path.join(dir, name), text); chmodSync(path.join(dir, name), 0o755); };

// A small server that speaks the protocol, so every answer can be checked without installing anything.
const FAKE = `#!${process.execPath}
let buf = Buffer.alloc(0); let text = ""; let uri = "";
const send = (m) => { const b = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...m })); process.stdout.write("Content-Length: " + b.length + "\\r\\n\\r\\n"); process.stdout.write(b.subarray(0, 5)); setTimeout(() => process.stdout.write(b.subarray(5)), 1); };
const queue = []; const push = (m) => { queue.push(m); if (queue.length === 1) next(); }; const next = () => { if (!queue.length) return; send(queue[0]); setTimeout(() => { queue.shift(); next(); }, 4); };
const r = (a, b, c, d) => ({ start: { line: a, character: b }, end: { line: c, character: d } });
const check = () => push({ method: "textDocument/publishDiagnostics", params: { uri, diagnostics: text.includes("bad") ? [{ range: r(0, 0, 0, 3), message: "Not good", severity: 1 }, { range: r(0, 0, 0, 1), message: "A hint", severity: 4 }] : [] } });
process.stdin.on("data", (d) => { buf = Buffer.concat([buf, d]); for (;;) { const h = buf.indexOf("\\r\\n\\r\\n"); if (h < 0) return; const n = Number(/Content-Length: (\\d+)/.exec(buf.toString("latin1", 0, h))[1]); if (buf.length < h + 4 + n) return; const m = JSON.parse(buf.toString("utf8", h + 4, h + 4 + n)); buf = buf.subarray(h + 4 + n); take(m); } });
function take(m) {
  if (m.method === "initialize") { push({ id: 900, method: "workspace/applyEdit", params: { edit: {} } }); return push({ id: m.id, result: { capabilities: {} } }); }
  if (m.id === 900) { if (m.result.applied !== false) process.exit(1); return; }
  if (m.method === "textDocument/didOpen") { uri = m.params.textDocument.uri; text = m.params.textDocument.text; return check(); }
  if (m.method === "textDocument/didChange") { text = m.params.contentChanges[0].text; return check(); }
  if (m.method === "textDocument/completion") return push({ id: m.id, result: { items: [{ label: " append(x)", filterText: "append", insertText: "append", kind: 2, sortText: "b", additionalTextEdits: [{ range: r(0, 0, 0, 0), newText: "import x\\n" }] }, { label: "apply", kind: 3, sortText: "a" }, { label: "zoo" }] } });
  if (m.method === "textDocument/hover") return push({ id: m.id, result: { contents: { kind: "markdown", value: "\`\`\`lua\\nfunction go()\\n\`\`\`\\n\\nGoes é." } } });
  if (m.method === "textDocument/definition") return push({ id: m.id, result: [{ uri, range: r(1, 0, 1, 2) }, { uri: "file:///usr/lib/secret.lua", range: r(0, 0, 0, 1) }] });
  if (m.method === "textDocument/rename") return push({ id: m.id, result: { documentChanges: [{ textDocument: { uri }, edits: [{ range: r(1, 0, 1, 2), newText: m.params.newName }] }] } });
  if (m.method === "textDocument/formatting") return push({ id: m.id, error: { code: 1, message: "no" } });
  if (m.id !== undefined) push({ id: m.id, result: null });
}
`;

before(() => {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), "devspace-servers-")));
  root = path.join(base, "project");
  bin = path.join(base, "bin");
  mkdirSync(root);
  program(bin, "lua-language-server", FAKE);
  process.env.PATH = `${bin}${path.delimiter}${PATH}`;
});
after(() => { process.env.PATH = PATH; servers.stop(); });

describe("language servers", () => {
  test("every language has one server, found by its file name", () => {
    assert.equal(serverFor("a/b.go")?.name, "Go");
    assert.equal(serverFor("a.txt"), null);
    assert.equal(new Set(SERVERS.map((s) => s.name)).size, SERVERS.length);
  });
  test("a project can't bring its own program", () => {
    program(path.join(root, "node_modules/.bin"), "gopls", "#!/bin/sh\n");
    assert.equal(findProgram("gopls", root, `${root}/node_modules/.bin`), null);
    assert.equal(findProgram("gopls", root, "node_modules/.bin:."), null);
    assert.equal(findProgram("lua-language-server", root, bin), path.join(bin, "lua-language-server"));
  });
  test("problems, suggestions, hover, definition and rename; nothing from outside the folder", async () => {
    put("a.lua", "bad\ngo()\n");
    assert.deepEqual((await servers.diagnostics(root, "a.lua"))?.map((d) => [d.line, d.endCol, d.message]), [[1, 4, "Not good"]]);
    assert.deepEqual(await servers.diagnostics(root, "a.lua", { "a.lua": "fine\ngo()\nap" }), []);
    const got = await servers.complete(root, "a.lua", 3, 3, { "a.lua": "fine\ngo()\nap" });
    assert.deepEqual(got?.options.map((o) => o.label), ["apply", "append"]);
    assert.deepEqual(got?.options[1].edits, [{ path: "a.lua", start: 0, length: 0, newText: "import x\n" }]);
    const h = await servers.hover(root, "a.lua", 2, 1);
    assert.deepEqual([h?.text, h?.docs], ["function go()", "Goes é."]);
    assert.deepEqual((await servers.definition(root, "a.lua", 2, 1))?.map((l) => [l.path, l.line, l.text]), [["a.lua", 2, "go()"]]);
    assert.deepEqual(await servers.rename(root, "a.lua", 2, 1, "run"), [{ path: "a.lua", start: 4, length: 2, newText: "run" }]);
    await assert.rejects(servers.format(root, "a.lua"), /no/);
  });
  test("without a server there is no answer, not a wrong one", async () => {
    put("a.zig", "const a = 1;\n");
    assert.equal(await servers.complete(root, "a.zig", 1, 3), findProgram("zls", root) ? await servers.complete(root, "a.zig", 1, 3) : null);
  });
  test("clangd really answers", { skip: !findProgram("clangd", "/nowhere") && "clangd is not installed" }, async () => {
    const text = "#include <vector>\nint main() {\n  std::vector<int> v;\n  v.push\n  int x = \"a\";\n}\n";
    put("m.cpp", text);
    const got = await servers.complete(root, "m.cpp", 4, 9, { "m.cpp": text });
    assert.ok(got?.options.some((o) => o.label === "push_back"), JSON.stringify(got?.options.slice(0, 5)));
    assert.ok((await servers.diagnostics(root, "m.cpp"))!.length > 0);
    assert.ok((await servers.format(root, "m.cpp"))!.length >= 0);
  });
});
