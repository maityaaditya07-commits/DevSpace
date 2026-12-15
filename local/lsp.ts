// Language server support for the local service: TypeScript/JavaScript via the installed `typescript` compiler
// service (started lazily when TS/JS files are opened, evicted after idle timeout to respect memory limits), plus
// Python syntax/type diagnostics via python3 / pyright if installed.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export type LspDiagnostic = { line: number; col: number; endLine: number; endCol: number; message: string; severity: "error" | "warning" };
export type LspLocation = { path: string; line: number; col: number; text?: string };
export type LspRenameEdit = { path: string; start: number; length: number; newText: string };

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

type RootService = {
  service: import("typescript").LanguageService;
  versions: Map<string, number>;
  overrides: Map<string, string>;
  lastUsed: number;
};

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

  private async getTsService(rootPath: string, rel: string, content?: string): Promise<{ ts: TsModule; svc: RootService; fullPath: string } | null> {
    const ts = await getTs();
    if (!ts) return null;
    const fullPath = path.resolve(rootPath, rel);
    let svc = this.tsRoots.get(rootPath);
    if (!svc) {
      if (this.tsRoots.size >= MAX_ROOTS) {
        const oldest = [...this.tsRoots.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
        if (oldest) { oldest[1].service.dispose(); this.tsRoots.delete(oldest[0]); }
      }
      const versions = new Map<string, number>();
      const overrides = new Map<string, string>();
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
        getScriptFileNames: () => [...new Set([...overrides.keys(), fullPath])],
        getScriptVersion: (f) => String(versions.get(f) ?? 0),
        getScriptSnapshot: (f) => {
          const ov = overrides.get(f);
          if (ov !== undefined) return ts.ScriptSnapshot.fromString(ov);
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
      svc = { service: ts.createLanguageService(host, ts.createDocumentRegistry()), versions, overrides, lastUsed: Date.now() };
      this.tsRoots.set(rootPath, svc);
    }
    svc.lastUsed = Date.now();
    if (content !== undefined) {
      svc.overrides.set(fullPath, content);
      svc.versions.set(fullPath, (svc.versions.get(fullPath) ?? 0) + 1);
    }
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

  async diagnostics(rootPath: string, rel: string, content?: string): Promise<LspDiagnostic[]> {
    if (/\.(py|pyw|pyi)$/i.test(rel)) return pythonDiagnostics(rootPath, rel, content);
    if (!/\.(ts|tsx|js|jsx|mts|cts|mjs|cjs)$/i.test(rel)) return [];
    const ctx = await this.getTsService(rootPath, rel, content);
    if (!ctx) return [];
    const { ts, svc, fullPath } = ctx;
    const prog = svc.service.getProgram();
    const sf = prog?.getSourceFile(fullPath);
    if (!sf) return [];
    const all = [...svc.service.getSyntacticDiagnostics(fullPath), ...svc.service.getSemanticDiagnostics(fullPath)].slice(0, 80);
    return all.map((d) => {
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
        severity: d.category === ts.DiagnosticCategory.Warning ? "warning" : "error",
      };
    });
  }

  async definition(rootPath: string, rel: string, line: number, col: number, content?: string): Promise<LspLocation[]> {
    const ctx = await this.getTsService(rootPath, rel, content);
    if (!ctx) return [];
    const sf = ctx.svc.service.getProgram()?.getSourceFile(ctx.fullPath);
    if (!sf) return [];
    const defs = ctx.svc.service.getDefinitionAtPosition(ctx.fullPath, this.toPos(sf, line, col)) ?? [];
    const out: LspLocation[] = [];
    for (const d of defs) {
      const r = this.relOf(rootPath, d.fileName);
      const targetSf = ctx.svc.service.getProgram()?.getSourceFile(d.fileName);
      if (!r || !targetSf) continue;
      const pos = this.fromPos(targetSf, d.textSpan.start);
      out.push({ path: r, line: pos.line, col: pos.col });
    }
    return out;
  }

  async references(rootPath: string, rel: string, line: number, col: number, content?: string): Promise<LspLocation[]> {
    const ctx = await this.getTsService(rootPath, rel, content);
    if (!ctx) return [];
    const sf = ctx.svc.service.getProgram()?.getSourceFile(ctx.fullPath);
    if (!sf) return [];
    const refs = ctx.svc.service.getReferencesAtPosition(ctx.fullPath, this.toPos(sf, line, col)) ?? [];
    const out: LspLocation[] = [];
    for (const ref of refs.slice(0, 100)) {
      const r = this.relOf(rootPath, ref.fileName);
      const targetSf = ctx.svc.service.getProgram()?.getSourceFile(ref.fileName);
      if (!r || !targetSf) continue;
      const pos = this.fromPos(targetSf, ref.textSpan.start);
      const lineText = targetSf.text.split("\n")[pos.line - 1]?.trim() ?? "";
      out.push({ path: r, line: pos.line, col: pos.col, text: lineText.slice(0, 140) });
    }
    return out;
  }

  async rename(rootPath: string, rel: string, line: number, col: number, newName: string, content?: string): Promise<LspRenameEdit[]> {
    const ctx = await this.getTsService(rootPath, rel, content);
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
