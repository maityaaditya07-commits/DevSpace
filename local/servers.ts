// Language servers: the program each language's own community makes to answer questions about code (clangd, gopls,
// rust-analyzer...). They know every library that is installed. DevSpace only starts ones that are already on this computer,
// from the PATH and never from inside the project, and only for a folder you approved.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import type { LspCompletions, LspDiagnostic, LspEdit, LspHover, LspLocation, LspSignature, LspTarget } from "./ts-answers.ts";

type Server = { ext: RegExp; name: string; commands: string[][]; id: (ext: string) => string; options?: unknown };
const one = (id: string) => () => id;
// The first command that is installed is used. Options keep a server from running the project's own build scripts.
export const SERVERS: Server[] = [
  { ext: /\.(c|h|cc|cpp|cxx|hpp|hh|hxx|m|mm)$/i, name: "C and C++", commands: [["clangd", "--background-index=false", "--header-insertion=iwyu"]], id: (e) => ({ c: "c", m: "objective-c", mm: "objective-cpp" })[e] ?? "cpp" },
  { ext: /\.pyi?$/i, name: "Python", commands: [["basedpyright-langserver", "--stdio"], ["pyright-langserver", "--stdio"], ["pylsp"], ["jedi-language-server"]], id: one("python") },
  { ext: /\.go$/i, name: "Go", commands: [["gopls"]], id: one("go") },
  { ext: /\.rs$/i, name: "Rust", commands: [["rust-analyzer"]], id: one("rust"), options: { cargo: { buildScripts: { enable: false } }, procMacro: { enable: false }, checkOnSave: false } },
  { ext: /\.swift$/i, name: "Swift", commands: [["sourcekit-lsp"]], id: one("swift") },
  { ext: /\.rb$/i, name: "Ruby", commands: [["ruby-lsp"], ["solargraph", "stdio"]], id: one("ruby") },
  { ext: /\.php$/i, name: "PHP", commands: [["intelephense", "--stdio"], ["phpactor", "language-server"]], id: one("php") },
  { ext: /\.dart$/i, name: "Dart", commands: [["dart", "language-server", "--protocol=lsp"]], id: one("dart") },
  { ext: /\.lua$/i, name: "Lua", commands: [["lua-language-server"]], id: one("lua") },
  { ext: /\.zig$/i, name: "Zig", commands: [["zls"]], id: one("zig") },
  { ext: /\.cs$/i, name: "C#", commands: [["csharp-ls"]], id: one("csharp") },
  { ext: /\.java$/i, name: "Java", commands: [["jdtls"]], id: one("java"), options: { settings: { java: { import: { gradle: { enabled: false }, maven: { enabled: false } } } } } },
  { ext: /\.kts?$/i, name: "Kotlin", commands: [["kotlin-lsp", "--stdio"], ["kotlin-language-server"]], id: one("kotlin") },
  { ext: /\.hs$/i, name: "Haskell", commands: [["haskell-language-server-wrapper", "--lsp"]], id: one("haskell") },
  { ext: /\.mli?$/i, name: "OCaml", commands: [["ocamllsp"]], id: one("ocaml") },
  { ext: /\.exs?$/i, name: "Elixir", commands: [["elixir-ls"]], id: one("elixir") },
  { ext: /\.(sh|bash)$/i, name: "Shell", commands: [["bash-language-server", "start"]], id: one("shellscript") },
];
export const serverFor = (rel: string): Server | null => SERVERS.find((s) => s.ext.test(rel)) ?? null;

/** The full path of a program on the PATH; nothing from inside `root`, so a project can't bring a program of its own. */
export function findProgram(name: string, root: string, env = process.env.PATH ?? ""): string | null {
  for (const dir of env.split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue;
    const file = path.join(dir, name);
    try {
      fs.accessSync(file, fs.constants.X_OK);
      const real = fs.realpathSync(file);
      if (!`${real}/`.startsWith(`${root}/`) && !file.startsWith(`${root}/`) && fs.statSync(real).isFile()) return file;
    } catch { /* not here */ }
  }
  return null;
}

type Pos = { line: number; character: number };
type Range = { start: Pos; end: Pos };
type TextEdit = { range: Range; newText: string };
type Diag = { range: Range; message: string; severity?: number };
type Item = { label: string; kind?: number; sortText?: string; filterText?: string; insertText?: string; insertTextFormat?: number; detail?: string; textEdit?: { newText: string }; additionalTextEdits?: TextEdit[] };
type Message = { id?: number | string; method?: string; params?: unknown; result?: unknown; error?: { message: string } };

const TIMEOUT = 12_000;
const KINDS = ["", "text", "method", "function", "method", "property", "variable", "class", "interface", "module", "property", "property", "const", "enum", "keyword", "text", "text", "text", "text", "text", "enum member", "const", "class", "var", "keyword", "type"];

/** One running server for one folder. */
class Connection {
  readonly ready: Promise<void>;
  lastUsed = Date.now();
  dead = false;
  private proc: ChildProcessWithoutNullStreams;
  private root: string;
  private buffer = Buffer.alloc(0);
  private next = 0;
  private waiting = new Map<number, { ok: (v: unknown) => void; no: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private open = new Map<string, { version: number; text: string }>();
  private found = new Map<string, Diag[]>();
  private heard = new Map<string, (() => void)[]>();

  constructor(command: string[], root: string, options: unknown) {
    this.root = root;
    this.proc = spawn(command[0], command.slice(1), { cwd: root, stdio: "pipe" });
    this.proc.stdout.on("data", (d: Buffer) => this.read(d));
    this.proc.stderr.resume();
    this.proc.stdin.on("error", () => this.end());
    this.proc.on("error", () => this.end());
    this.proc.on("exit", () => this.end());
    this.ready = this.request("initialize", {
      processId: process.pid,
      rootUri: pathToFileURL(root).href,
      workspaceFolders: [{ uri: pathToFileURL(root).href, name: path.basename(root) }],
      initializationOptions: options,
      capabilities: {
        general: { positionEncodings: ["utf-16"] },
        workspace: { configuration: true, workspaceFolders: true },
        textDocument: {
          synchronization: { didSave: false }, publishDiagnostics: {},
          completion: { completionItem: { snippetSupport: false, documentationFormat: ["plaintext"] } },
          hover: { contentFormat: ["plaintext", "markdown"] }, signatureHelp: { signatureInformation: { documentationFormat: ["plaintext"], parameterInformation: { labelOffsetSupport: true }, activeParameterSupport: true } },
          definition: {}, typeDefinition: {}, implementation: {}, references: {}, rename: {}, formatting: {},
        },
      },
    }, 40_000).then(() => { this.send({ method: "initialized", params: {} }); });
    this.ready.catch(() => this.stop());
  }

  private end() {
    this.dead = true;
    for (const p of this.waiting.values()) { clearTimeout(p.timer); p.no(new Error("The language server stopped.")); }
    this.waiting.clear();
  }
  stop() {
    this.end();
    this.proc.kill();
  }

  private send(m: Message) {
    if (this.dead) return;
    const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...m }));
    this.proc.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
    this.proc.stdin.write(body);
  }
  request<T>(method: string, params: unknown, ms = TIMEOUT): Promise<T> {
    if (this.dead) return Promise.reject(new Error("The language server stopped."));
    return new Promise<T>((ok, no) => {
      const id = ++this.next;
      const timer = setTimeout(() => { this.waiting.delete(id); this.send({ method: "$/cancelRequest", params: { id } }); no(new Error("The language server took too long.")); }, ms);
      this.waiting.set(id, { ok: ok as (v: unknown) => void, no, timer });
      this.send({ id, method, params });
    });
  }

  private read(chunk: Buffer) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const head = this.buffer.indexOf("\r\n\r\n");
      if (head < 0) return;
      const size = Number(/Content-Length: (\d+)/i.exec(this.buffer.toString("latin1", 0, head))?.[1]);
      if (!Number.isInteger(size)) return this.stop();
      if (this.buffer.length < head + 4 + size) return;
      const body = this.buffer.toString("utf8", head + 4, head + 4 + size);
      this.buffer = this.buffer.subarray(head + 4 + size);
      try { this.take(JSON.parse(body) as Message); } catch { /* one unreadable message */ }
    }
  }
  private take(m: Message) {
    if (m.method === "textDocument/publishDiagnostics") {
      const { uri, diagnostics } = m.params as { uri: string; diagnostics: Diag[] };
      const file = this.fileOf(uri);
      this.found.set(file, diagnostics);
      this.heard.get(file)?.forEach((fn) => fn());
      this.heard.delete(file);
    } else if (m.method && m.id !== undefined) {
      // Its questions get an empty answer. It is never allowed to change files by itself.
      const items = (m.params as { items?: unknown[] } | undefined)?.items;
      this.send({ id: m.id, result: m.method === "workspace/configuration" ? (items ?? []).map(() => null) : m.method === "workspace/applyEdit" ? { applied: false } : null });
    } else if (typeof m.id === "number") {
      const p = this.waiting.get(m.id);
      if (!p) return;
      clearTimeout(p.timer);
      this.waiting.delete(m.id);
      if (m.error) p.no(new Error(m.error.message));
      else p.ok(m.result);
    }
  }
  private fileOf(uri: string) {
    try { return fileURLToPath(uri); } catch { return uri; }
  }

  /** Tells the server what a file says now. */
  sync(file: string, text: string, id: string) {
    this.lastUsed = Date.now();
    const uri = pathToFileURL(file).href;
    const was = this.open.get(file);
    if (was?.text === text) return;
    this.found.delete(file);
    this.open.set(file, { version: (was?.version ?? 0) + 1, text });
    if (was) this.send({ method: "textDocument/didChange", params: { textDocument: { uri, version: was.version + 1 }, contentChanges: [{ text }] } });
    else this.send({ method: "textDocument/didOpen", params: { textDocument: { uri, languageId: id, version: 1, text } } });
  }
  knows(file: string) {
    return this.open.has(file);
  }
  /** What it finds wrong; waits a moment for its first look at new text. */
  async diagnostics(file: string, ms = 6000): Promise<Diag[]> {
    if (!this.found.has(file)) await new Promise<void>((ok) => {
      const timer = setTimeout(ok, ms);
      this.heard.set(file, [...(this.heard.get(file) ?? []), () => { clearTimeout(timer); ok(); }]);
    });
    return this.found.get(file) ?? [];
  }
}

const at = (line: number, col: number): Pos => ({ line: Math.max(0, line - 1), character: Math.max(0, col - 1) });
const offset = (text: string, p: Pos) => {
  let i = 0;
  for (let n = 0; n < p.line; n++) {
    const end = text.indexOf("\n", i);
    if (end < 0) return text.length;
    i = end + 1;
  }
  return Math.min(text.length, i + p.character);
};
const plain = (x: unknown): string => (typeof x === "string" ? x : Array.isArray(x) ? x.map(plain).join("\n") : x && typeof x === "object" && "value" in x ? String((x as { value: unknown }).value) : "").replace(/^```\w*\n?|^---$/gm, "").replace(/\n{3,}/g, "\n\n").trim();

export class LanguageServers {
  private running = new Map<string, Connection>();
  private failed = new Map<string, number>(); // when a server last failed to start; not tried again at once
  private timer: ReturnType<typeof setInterval>;
  constructor() {
    this.timer = setInterval(() => {
      for (const [key, c] of this.running) if (c.dead || Date.now() - c.lastUsed > 10 * 60_000) { c.stop(); this.running.delete(key); }
    }, 60_000);
    this.timer.unref?.();
  }
  stop() {
    clearInterval(this.timer);
    for (const c of this.running.values()) c.stop();
    this.running.clear();
  }

  /** The server for a file, with the file's text sent to it; null when none is installed. */
  private async reach(root: string, rel: string, unsaved: Record<string, string>): Promise<{ c: Connection; file: string; doc: { uri: string }; text: string } | null> {
    const s = serverFor(rel);
    if (!s) return null;
    const key = `${root}\n${s.name}`;
    let c = this.running.get(key);
    if (!c || c.dead) {
      if (Date.now() - (this.failed.get(key) ?? 0) < 60_000) return null;
      const command = s.commands.flatMap(([name, ...args]) => { const found = findProgram(name, root); return found ? [[found, ...args]] : []; })[0];
      if (!command) { this.failed.set(key, Date.now()); return null; }
      if (this.running.size >= 4) {
        const [old, conn] = [...this.running].sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
        conn.stop();
        this.running.delete(old);
      }
      this.running.set(key, (c = new Connection(command, root, s.options)));
    }
    try { await c.ready; } catch { this.failed.set(key, Date.now()); return null; }
    const ext = path.extname(rel).slice(1).toLowerCase();
    for (const [p, text] of Object.entries(unsaved)) if (p !== rel && s.ext.test(p)) c.sync(path.resolve(root, p), text, s.id(path.extname(p).slice(1).toLowerCase()));
    const file = path.resolve(root, rel);
    const text = unsaved[rel] ?? (await fs.promises.readFile(file, "utf8").catch(() => null));
    if (text === null) return null;
    const first = !c.knows(file);
    c.sync(file, text, s.id(ext));
    if (first) await c.diagnostics(file, 5000); // asked before it has read the file, a server answers with nothing
    return { c, file, doc: { uri: pathToFileURL(file).href }, text };
  }

  async diagnostics(root: string, rel: string, unsaved: Record<string, string> = {}): Promise<LspDiagnostic[] | null> {
    const r = await this.reach(root, rel, unsaved);
    if (!r) return null;
    return (await r.c.diagnostics(r.file)).filter((d) => (d.severity ?? 1) <= 2).slice(0, 80).map((d) => ({ line: d.range.start.line + 1, col: d.range.start.character + 1, endLine: d.range.end.line + 1, endCol: d.range.end.character + 1, message: d.message, severity: d.severity === 2 ? "warning" : "error" }));
  }
  async hover(root: string, rel: string, line: number, col: number, unsaved: Record<string, string> = {}): Promise<LspHover | null> {
    const r = await this.reach(root, rel, unsaved);
    const h = r && (await r.c.request<{ contents: unknown; range?: Range } | null>("textDocument/hover", { textDocument: r.doc, position: at(line, col) }));
    const text = h ? plain(h.contents) : "";
    if (!h || !text) return null;
    const range = h.range ?? { start: at(line, col), end: at(line, col + 1) };
    const [first, ...rest] = text.split(/\n\n/);
    return { line: range.start.line + 1, col: range.start.character + 1, endLine: range.end.line + 1, endCol: range.end.character + 1, text: first.slice(0, 2000), docs: rest.join("\n\n").slice(0, 2000) };
  }
  async complete(root: string, rel: string, line: number, col: number, unsaved: Record<string, string> = {}): Promise<LspCompletions | null> {
    const r = await this.reach(root, rel, unsaved);
    if (!r) return null;
    const got = await r.c.request<Item[] | { items: Item[] } | null>("textDocument/completion", { textDocument: r.doc, position: at(line, col), context: { triggerKind: 1 } });
    const items = (Array.isArray(got) ? got : got?.items) ?? [];
    const typed = /[\w$]*$/.exec(r.text.slice(0, offset(r.text, at(line, col))))![0].toLowerCase();
    return {
      options: items
        .map((i) => ({ i, name: (i.textEdit?.newText ?? i.insertText ?? i.label).replace(/^[\s•]+/, ""), match: (i.filterText ?? i.label).trim().toLowerCase() }))
        .filter((x) => x.match.includes(typed) && !/\n/.test(x.name))
        .sort((a, b) => (a.i.sortText ?? a.match).localeCompare(b.i.sortText ?? b.match))
        .slice(0, 300)
        .map(({ i, name }) => ({ label: name.replace(/(\w)\(.*$/, "$1"), kind: KINDS[i.kind ?? 0] ?? "text", near: false, edits: this.toEdits(r.text, rel, i.additionalTextEdits) })),
    };
  }
  async signature(root: string, rel: string, line: number, col: number, unsaved: Record<string, string> = {}): Promise<LspSignature | null> {
    const r = await this.reach(root, rel, unsaved);
    type Sig = { label: string; documentation?: unknown; parameters?: { label: string | [number, number]; documentation?: unknown }[]; activeParameter?: number };
    const h = r && (await r.c.request<{ signatures: Sig[]; activeSignature?: number; activeParameter?: number } | null>("textDocument/signatureHelp", { textDocument: r.doc, position: at(line, col) }).catch(() => null));
    const s = h?.signatures[h.activeSignature ?? 0];
    if (!h || !s) return null;
    const params = (s.parameters ?? []).map((p) => ({ label: typeof p.label === "string" ? p.label : s.label.slice(p.label[0], p.label[1]), docs: plain(p.documentation) }));
    const open = s.label.indexOf("(");
    const close = s.label.lastIndexOf(")");
    return { prefix: open < 0 ? s.label : s.label.slice(0, open + 1), params, suffix: open < 0 ? "" : s.label.slice(close < 0 ? s.label.length : close), active: s.activeParameter ?? h.activeParameter ?? 0, docs: plain(s.documentation).slice(0, 1000), others: h.signatures.length - 1 };
  }
  async definition(root: string, rel: string, line: number, col: number, unsaved: Record<string, string> = {}, kind: LspTarget = "definition"): Promise<LspLocation[] | null> {
    const r = await this.reach(root, rel, unsaved);
    return r && this.places(root, await r.c.request(`textDocument/${kind === "type" ? "typeDefinition" : kind}`, { textDocument: r.doc, position: at(line, col) }), unsaved);
  }
  async references(root: string, rel: string, line: number, col: number, unsaved: Record<string, string> = {}): Promise<LspLocation[] | null> {
    const r = await this.reach(root, rel, unsaved);
    return r && this.places(root, await r.c.request("textDocument/references", { textDocument: r.doc, position: at(line, col), context: { includeDeclaration: true } }), unsaved);
  }
  async rename(root: string, rel: string, line: number, col: number, newName: string, unsaved: Record<string, string> = {}): Promise<LspEdit[] | null> {
    const r = await this.reach(root, rel, unsaved);
    if (!r) return null;
    const w = await r.c.request<{ changes?: Record<string, TextEdit[]>; documentChanges?: { textDocument?: { uri: string }; edits?: TextEdit[] }[] } | null>("textDocument/rename", { textDocument: r.doc, position: at(line, col), newName });
    const files = [...Object.entries(w?.changes ?? {}), ...(w?.documentChanges ?? []).flatMap((d) => (d.textDocument && d.edits ? [[d.textDocument.uri, d.edits] as const] : []))];
    const out: LspEdit[] = [];
    for (const [uri, edits] of files) {
      const p = this.inside(root, uri);
      const text = p === null ? null : unsaved[p] ?? (await fs.promises.readFile(path.resolve(root, p), "utf8").catch(() => null));
      if (p !== null && text !== null) out.push(...this.toEdits(text, p, edits));
    }
    return out;
  }
  async format(root: string, rel: string, unsaved: Record<string, string> = {}): Promise<LspEdit[] | null> {
    const r = await this.reach(root, rel, unsaved);
    if (!r) return null;
    const tab = /^\t/m.test(r.text);
    return this.toEdits(r.text, rel, (await r.c.request<TextEdit[] | null>("textDocument/formatting", { textDocument: r.doc, options: { tabSize: 4, insertSpaces: !tab } })) ?? []);
  }

  private toEdits(text: string, rel: string, edits: TextEdit[] = []): LspEdit[] {
    return edits.map((e) => { const start = offset(text, e.range.start); return { path: rel, start, length: offset(text, e.range.end) - start, newText: e.newText }; });
  }
  /** A place as a path in the folder; null for anything outside it. */
  private inside(root: string, uri: string): string | null {
    try {
      const rel = path.relative(root, fileURLToPath(uri)).split(path.sep).join("/");
      return rel.startsWith("..") || path.isAbsolute(rel) ? null : rel;
    } catch { return null; }
  }
  private async places(root: string, got: unknown, unsaved: Record<string, string>): Promise<LspLocation[]> {
    const list = (Array.isArray(got) ? got : got ? [got] : []) as { uri?: string; range?: Range; targetUri?: string; targetSelectionRange?: Range }[];
    const out: LspLocation[] = [];
    for (const l of list.slice(0, 100)) {
      const p = this.inside(root, l.uri ?? l.targetUri ?? "");
      const start = (l.range ?? l.targetSelectionRange)?.start;
      if (p === null || !start) continue; // in a library, outside the folder
      const text = unsaved[p] ?? (await fs.promises.readFile(path.resolve(root, p), "utf8").catch(() => ""));
      out.push({ path: p, line: start.line + 1, col: start.character + 1, text: (text.split("\n")[start.line] ?? "").trim().slice(0, 140) });
    }
    return out;
  }
}
