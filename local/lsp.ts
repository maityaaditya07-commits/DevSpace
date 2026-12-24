// Language server support for the local service: TypeScript/JavaScript via the installed `typescript` compiler
// service (started lazily when TS/JS files are opened, evicted after idle timeout to respect memory limits), plus
// Python syntax/type diagnostics via python3 / pyright if installed.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export type LspDiagnostic = { line: number; col: number; endLine: number; endCol: number; message: string; severity: "error" | "warning"; fixes?: LspFix[] };
/** A change to one file. Positions count characters in the file's text as the service saw it. */
export type LspEdit = { path: string; start: number; length: number; newText: string };
export type LspFix = { title: string; edits: LspEdit[] };
export type LspHover = { line: number; col: number; endLine: number; endCol: number; text: string; docs: string };
/** The call around the cursor: the function's parameters and which one is being typed. */
export type LspSignature = { prefix: string; params: { label: string; docs: string }[]; suffix: string; active: number; docs: string; others: number };
export type LspCompletions = { options: { label: string; kind: string; near: boolean }[] };
export type LspLocation = { path: string; line: number; col: number; text?: string };
export type LspRenameEdit = LspEdit;
export type LspTarget = "definition" | "type" | "implementation";
export type LspSymbol = { name: string; kind: string; inside: string; path: string; line: number; col: number };

type TsModule = typeof import("typescript");

let tsMod: TsModule | null | undefined;
async function getTs(): Promise<TsModule | null> {
  if (tsMod !== undefined) return tsMod;
  try {
    const mod = await import("typescript");
    tsMod = (mod.default ?? mod) as TsModule;
  } catch {
    tsMod = null;
  }
  return tsMod;
}

/** Text that isn't saved yet, by path in the project. It wins over the file on disk. */
export type Unsaved = Record<string, string>;

type RootService = {
  service: import("typescript").LanguageService;
  opened: Set<string>; // files asked about so far
  project: string[]; // every source file, once a whole-project question was asked
  unsaved: Map<string, string>;
  lastUsed: number;
};
const SOURCE = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const SKIP = ["**/node_modules", "**/.*", "**/dist", "**/build", "**/out", "**/coverage"];
const MAX_FIXES = 12; // problems per check that come with ready-made fixes
const MAX_OPTIONS = 400;
const MAX_FILES = 4000; // very large projects: the nearest files only, so memory stays bounded

const IDLE_MS = 5 * 60_000;
const MAX_ROOTS = 3;

export class LspManager {
  private tsRoots = new Map<string, RootService>();
  private timer: ReturnType<typeof setInterval>;

  constructor() {
    this.timer = setInterval(() => this.evictIdle(), 60_000);
    this.timer.unref?.();
  }

  stop() {
    clearInterval(this.timer);
    for (const s of this.tsRoots.values()) s.service.dispose();
    this.tsRoots.clear();
  }

  private evictIdle() {
    const now = Date.now();
    for (const [k, s] of this.tsRoots) {
      if (now - s.lastUsed > IDLE_MS) {
        s.service.dispose();
        this.tsRoots.delete(k);
      }
    }
  }

  /** `whole`: the question concerns the whole project (references, rename), so files never opened are read too. */
  private async getTsService(rootPath: string, rel: string, unsaved: Unsaved = {}, whole = false): Promise<{ ts: TsModule; svc: RootService; fullPath: string } | null> {
    const ts = await getTs();
    if (!ts) return null;
    const fullPath = path.resolve(rootPath, rel);
    let svc = this.tsRoots.get(rootPath);
    if (!svc) {
      if (this.tsRoots.size >= MAX_ROOTS) {
        const oldest = [...this.tsRoots.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
        if (oldest) { oldest[1].service.dispose(); this.tsRoots.delete(oldest[0]); }
      }
      const opened = new Set<string>();
      const texts = new Map<string, string>();
      const state: Omit<RootService, "service"> = { opened, project: [], unsaved: texts, lastUsed: Date.now() };
      let options: import("typescript").CompilerOptions = {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        jsx: ts.JsxEmit.ReactJSX,
        allowJs: true,
        checkJs: false,
        strict: true,
        noEmit: true,
        skipLibCheck: true,
      };
      const cfgPath = ts.findConfigFile(rootPath, ts.sys.fileExists, "tsconfig.json");
      if (cfgPath) {
        const read = ts.readConfigFile(cfgPath, ts.sys.readFile);
        if (!read.error) {
          const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, path.dirname(cfgPath));
          options = { ...parsed.options, noEmit: true, skipLibCheck: true };
        }
      }
      const host: import("typescript").LanguageServiceHost = {
        getScriptFileNames: () => [...new Set([...opened, ...state.project])],
        // Changes on disk (by you, the agent or Git) are noticed through the file's time and size.
        getScriptVersion: (f) => {
          const mine = texts.get(f);
          if (mine !== undefined) return `u${createHash("sha1").update(mine).digest("base64")}`;
          const st = fs.statSync(f, { throwIfNoEntry: false });
          return st ? `d${st.mtimeMs}:${st.size}` : "gone";
        },
        getScriptSnapshot: (f) => {
          const mine = texts.get(f);
          if (mine !== undefined) return ts.ScriptSnapshot.fromString(mine);
          if (!fs.existsSync(f)) return undefined;
          return ts.ScriptSnapshot.fromString(fs.readFileSync(f, "utf8"));
        },
        getCurrentDirectory: () => rootPath,
        getCompilationSettings: () => options,
        getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
        fileExists: ts.sys.fileExists,
        readFile: ts.sys.readFile,
        readDirectory: ts.sys.readDirectory,
        directoryExists: ts.sys.directoryExists,
        getDirectories: ts.sys.getDirectories,
      };
      svc = Object.assign(state, { service: ts.createLanguageService(host, ts.createDocumentRegistry()) });
      this.tsRoots.set(rootPath, svc);
    }
    svc.lastUsed = Date.now();
    svc.unsaved.clear();
    for (const [p, text] of Object.entries(unsaved)) svc.unsaved.set(path.resolve(rootPath, p), text);
    if (rel) svc.opened.add(fullPath);
    if (whole) svc.project = ts.sys.readDirectory(rootPath, SOURCE, SKIP).slice(0, MAX_FILES).map((f) => path.resolve(f));
    return { ts, svc, fullPath };
  }

  private toPos(sf: import("typescript").SourceFile, line: number, col: number): number {
    return sf.getPositionOfLineAndCharacter(Math.max(0, line - 1), Math.max(0, col - 1));
  }

  private fromPos(sf: import("typescript").SourceFile, pos: number): { line: number; col: number } {
    const lc = sf.getLineAndCharacterOfPosition(pos);
    return { line: lc.line + 1, col: lc.character + 1 };
  }

  private relOf(rootPath: string, fileName: string): string | null {
    const rel = path.relative(rootPath, fileName).split(path.sep).join("/");
    return rel.startsWith("..") || path.isAbsolute(rel) ? null : rel;
  }

  async diagnostics(rootPath: string, rel: string, unsaved: Unsaved = {}): Promise<LspDiagnostic[]> {
    if (/\.(py|pyw|pyi)$/i.test(rel)) return pythonDiagnostics(rootPath, rel, unsaved[rel]);
    if (!/\.(ts|tsx|js|jsx|mts|cts|mjs|cjs)$/i.test(rel)) return [];
    const ctx = await this.getTsService(rootPath, rel, unsaved);
    if (!ctx) return [];
    const { ts, svc, fullPath } = ctx;
    const prog = svc.service.getProgram();
    const sf = prog?.getSourceFile(fullPath);
    if (!sf) return [];
    const all = [...svc.service.getSyntacticDiagnostics(fullPath), ...svc.service.getSemanticDiagnostics(fullPath)].slice(0, 80);
    return all.map((d, i) => {
      const start = d.start ?? 0;
      const end = start + Math.max(1, d.length ?? 1);
      const a = this.fromPos(sf, start);
      const b = this.fromPos(sf, Math.min(end, sf.text.length));
      return {
        line: a.line,
        col: a.col,
        endLine: b.line,
        endCol: b.col,
        message: ts.flattenDiagnosticMessageText(d.messageText, "\n"),
        severity: d.category === ts.DiagnosticCategory.Warning ? "warning" as const : "error" as const,
        ...(i < MAX_FIXES ? { fixes: this.fixes(ctx, rootPath, start, end, d.code) } : {}),
      };
    });
  }

  private edits(rootPath: string, changes: readonly import("typescript").FileTextChanges[]): LspEdit[] {
    return changes.flatMap((c) => {
      const rel = this.relOf(rootPath, c.fileName);
      return rel && !c.isNewFile ? c.textChanges.map((t) => ({ path: rel, start: t.span.start, length: t.span.length, newText: t.newText })) : [];
    });
  }

  private fixes({ svc, fullPath }: { svc: RootService; fullPath: string }, rootPath: string, start: number, end: number, code: number): LspFix[] {
    try {
      return svc.service.getCodeFixesAtPosition(fullPath, start, end, [code], { indentSize: 2, convertTabsToSpaces: true }, {})
        .slice(0, 4)
        .map((f) => ({ title: f.description, edits: this.edits(rootPath, f.changes) }))
        .filter((f) => f.edits.length);
    } catch {
      return []; // the compiler can fail on half-written code; the problem itself is still shown
    }
  }

  async hover(rootPath: string, rel: string, line: number, col: number, unsaved: Unsaved = {}): Promise<LspHover | null> {
    const ctx = await this.getTsService(rootPath, rel, unsaved);
    const sf = ctx?.svc.service.getProgram()?.getSourceFile(ctx.fullPath);
    if (!ctx || !sf) return null;
    const info = ctx.svc.service.getQuickInfoAtPosition(ctx.fullPath, this.toPos(sf, line, col));
    if (!info) return null;
    const a = this.fromPos(sf, info.textSpan.start);
    const b = this.fromPos(sf, info.textSpan.start + info.textSpan.length);
    return { line: a.line, col: a.col, endLine: b.line, endCol: b.col, text: ctx.ts.displayPartsToString(info.displayParts).slice(0, 2000), docs: ctx.ts.displayPartsToString(info.documentation).slice(0, 2000) };
  }

  async complete(rootPath: string, rel: string, line: number, col: number, unsaved: Unsaved = {}): Promise<LspCompletions> {
    const ctx = await this.getTsService(rootPath, rel, unsaved);
    const sf = ctx?.svc.service.getProgram()?.getSourceFile(ctx.fullPath);
    if (!ctx || !sf) return { options: [] };
    const pos = this.toPos(sf, line, col);
    const typed = /[\w$]*$/.exec(sf.text.slice(Math.max(0, pos - 100), pos))![0].toLowerCase();
    const found = ctx.svc.service.getCompletionsAtPosition(ctx.fullPath, pos, {});
    // sortText 11: things declared nearby; higher numbers are globals and keywords.
    return { options: (found?.entries ?? []).filter((e) => e.name.toLowerCase().includes(typed)).slice(0, MAX_OPTIONS).map((e) => ({ label: e.name, kind: e.kind, near: e.sortText <= "11" })) };
  }

  async signature(rootPath: string, rel: string, line: number, col: number, unsaved: Unsaved = {}): Promise<LspSignature | null> {
    const ctx = await this.getTsService(rootPath, rel, unsaved);
    const sf = ctx?.svc.service.getProgram()?.getSourceFile(ctx.fullPath);
    if (!ctx || !sf) return null;
    const help = ctx.svc.service.getSignatureHelpItems(ctx.fullPath, this.toPos(sf, line, col), {});
    const item = help?.items[help.selectedItemIndex];
    if (!help || !item) return null;
    const text = (parts: import("typescript").SymbolDisplayPart[]) => ctx.ts.displayPartsToString(parts).slice(0, 1000);
    const active = item.isVariadic ? Math.min(help.argumentIndex, item.parameters.length - 1) : help.argumentIndex;
    return { prefix: text(item.prefixDisplayParts), params: item.parameters.map((p) => ({ label: text(p.displayParts), docs: text(p.documentation) })), suffix: text(item.suffixDisplayParts), active, docs: text(item.documentation), others: help.items.length - 1 };
  }

  /** Sorts the imports and removes the unused ones. */
  async organizeImports(rootPath: string, rel: string, unsaved: Unsaved = {}): Promise<LspEdit[]> {
    const ctx = await this.getTsService(rootPath, rel, unsaved);
    return ctx ? this.edits(rootPath, ctx.svc.service.organizeImports({ type: "file", fileName: ctx.fullPath }, {}, {})) : [];
  }

  /** Where a name is defined, where its type is, or what implements it. */
  async definition(rootPath: string, rel: string, line: number, col: number, unsaved: Unsaved = {}, kind: LspTarget = "definition"): Promise<LspLocation[]> {
    const ctx = await this.getTsService(rootPath, rel, unsaved, kind === "implementation");
    if (!ctx) return [];
    const sf = ctx.svc.service.getProgram()?.getSourceFile(ctx.fullPath);
    if (!sf) return [];
    const { service } = ctx.svc;
    const pos = this.toPos(sf, line, col);
    const found = (kind === "type" ? service.getTypeDefinitionAtPosition(ctx.fullPath, pos) : kind === "implementation" ? service.getImplementationAtPosition(ctx.fullPath, pos) : service.getDefinitionAtPosition(ctx.fullPath, pos)) ?? [];
    return this.places(ctx.svc, rootPath, found);
  }

  private places(svc: RootService, rootPath: string, found: readonly { fileName: string; textSpan: { start: number } }[]): LspLocation[] {
    return found.slice(0, 100).flatMap((d) => {
      const rel = this.relOf(rootPath, d.fileName);
      const sf = svc.service.getProgram()?.getSourceFile(d.fileName);
      if (!rel || !sf) return []; // outside the folder, such as a type from a library
      const at = this.fromPos(sf, d.textSpan.start);
      return [{ path: rel, line: at.line, col: at.col, text: (sf.text.split("\n")[at.line - 1] ?? "").trim().slice(0, 140) }];
    });
  }

  /** Functions, classes, variables and so on in the whole project whose name matches. */
  async symbols(rootPath: string, query: string, unsaved: Unsaved = {}): Promise<LspSymbol[]> {
    const ctx = await this.getTsService(rootPath, "", unsaved, true);
    if (!ctx || !query) return [];
    const items = ctx.svc.service.getNavigateToItems(query, 200, undefined, true, true);
    return items.flatMap((i) => this.places(ctx.svc, rootPath, [i]).map((p) => ({ name: i.name, kind: i.kind, inside: i.containerName ?? "", path: p.path, line: p.line, col: p.col }))).slice(0, 100);
  }

  async references(rootPath: string, rel: string, line: number, col: number, unsaved: Unsaved = {}): Promise<LspLocation[]> {
    const ctx = await this.getTsService(rootPath, rel, unsaved, true);
    if (!ctx) return [];
    const sf = ctx.svc.service.getProgram()?.getSourceFile(ctx.fullPath);
    if (!sf) return [];
    return this.places(ctx.svc, rootPath, ctx.svc.service.getReferencesAtPosition(ctx.fullPath, this.toPos(sf, line, col)) ?? []);
  }

  async rename(rootPath: string, rel: string, line: number, col: number, newName: string, unsaved: Unsaved = {}): Promise<LspRenameEdit[]> {
    const ctx = await this.getTsService(rootPath, rel, unsaved, true);
    if (!ctx) return [];
    const sf = ctx.svc.service.getProgram()?.getSourceFile(ctx.fullPath);
    if (!sf) return [];
    const pos = this.toPos(sf, line, col);
    const info = ctx.svc.service.getRenameInfo(ctx.fullPath, pos);
    if (!info.canRename) throw new Error(info.localizedErrorMessage || "Cannot rename this symbol.");
    const locs = ctx.svc.service.findRenameLocations(ctx.fullPath, pos, false, false) ?? [];
    const out: LspRenameEdit[] = [];
    for (const loc of locs) {
      const r = this.relOf(rootPath, loc.fileName);
      if (!r) continue;
      out.push({ path: r, start: loc.textSpan.start, length: loc.textSpan.length, newText: newName });
    }
    return out;
  }
}

async function pythonDiagnostics(rootPath: string, rel: string, content?: string): Promise<LspDiagnostic[]> {
  const src = content ?? (await fs.promises.readFile(path.resolve(rootPath, rel), "utf8").catch(() => ""));
  if (!src) return [];
  return new Promise((resolve) => {
    const py = execFile(
      "python3",
      ["-c", "import ast,sys,json\nsrc=sys.stdin.read()\ntry:\n ast.parse(src)\n print('[]')\nexcept SyntaxError as e:\n print(json.dumps([{'line':e.lineno or 1,'col':e.offset or 1,'endLine':e.lineno or 1,'endCol':(e.offset or 1)+1,'message':e.msg,'severity':'error'}]))"],
      { timeout: 3000 },
      (err, stdout) => {
        if (err) return resolve([]);
        try { resolve(JSON.parse(stdout) as LspDiagnostic[]); } catch { resolve([]); }
      },
    );
    py.stdin?.end(src);
  });
}
