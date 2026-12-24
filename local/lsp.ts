// Language server support for the local service: TypeScript/JavaScript via the installed `typescript` compiler
// service (started lazily when TS/JS files are opened, evicted after idle timeout to respect memory limits), plus
// other languages through their own language servers (servers.ts) and Python's syntax through python3.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { LanguageServers, serverFor } from "./servers.ts";
import { TsFile, type LspCompletions, type LspDiagnostic, type LspEdit, type LspHover, type LspLocation, type LspSignature, type LspSymbol, type LspTarget, type TsModule } from "./ts-answers.ts";

export type { LspCompletions, LspDiagnostic, LspEdit, LspFix, LspHover, LspLocation, LspSignature, LspSymbol, LspTarget } from "./ts-answers.ts";
export type LspRenameEdit = LspEdit;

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
const TYPED = /\.(ts|tsx|js|jsx|mts|cts|mjs|cjs)$/i;
const SOURCE = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const SKIP = ["**/node_modules", "**/.*", "**/dist", "**/build", "**/out", "**/coverage"];
const MAX_FILES = 4000; // very large projects: the nearest files only, so memory stays bounded

const IDLE_MS = 5 * 60_000;
const MAX_ROOTS = 3;

export class LspManager {
  private tsRoots = new Map<string, RootService>();
  private timer: ReturnType<typeof setInterval>;
  private servers = new LanguageServers(); // the other languages, when their server is installed

  constructor() {
    this.timer = setInterval(() => this.evictIdle(), 60_000);
    this.timer.unref?.();
  }

  stop() {
    clearInterval(this.timer);
    this.servers.stop();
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
  private async getTsService(rootPath: string, rel: string, unsaved: Unsaved = {}, whole = false): Promise<TsFile | null> {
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
    return new TsFile(ts, svc.service, fullPath, (f) => this.relOf(rootPath, f));
  }

  private relOf(rootPath: string, fileName: string): string | null {
    const rel = path.relative(rootPath, fileName).split(path.sep).join("/");
    return rel.startsWith("..") || path.isAbsolute(rel) ? null : rel;
  }

  async diagnostics(rootPath: string, rel: string, unsaved: Unsaved = {}): Promise<LspDiagnostic[]> {
    if (!TYPED.test(rel)) {
      const found = serverFor(rel) ? await this.servers.diagnostics(rootPath, rel, unsaved) : null;
      return found ?? (/\.(py|pyw|pyi)$/i.test(rel) ? pythonDiagnostics(rootPath, rel, unsaved[rel]) : []);
    }
    return (await this.getTsService(rootPath, rel, unsaved))?.diagnostics() ?? [];
  }
  async hover(rootPath: string, rel: string, line: number, col: number, unsaved: Unsaved = {}): Promise<LspHover | null> {
    if (!TYPED.test(rel)) return (await this.servers.hover(rootPath, rel, line, col, unsaved)) ?? null;
    return (await this.getTsService(rootPath, rel, unsaved))?.hover(line, col) ?? null;
  }
  async complete(rootPath: string, rel: string, line: number, col: number, unsaved: Unsaved = {}): Promise<LspCompletions | null> {
    if (!TYPED.test(rel)) return this.servers.complete(rootPath, rel, line, col, unsaved); // null: nobody here knows this language
    return (await this.getTsService(rootPath, rel, unsaved))?.complete(line, col) ?? { options: [] };
  }
  async signature(rootPath: string, rel: string, line: number, col: number, unsaved: Unsaved = {}): Promise<LspSignature | null> {
    if (!TYPED.test(rel)) return (await this.servers.signature(rootPath, rel, line, col, unsaved)) ?? null;
    return (await this.getTsService(rootPath, rel, unsaved))?.signature(line, col) ?? null;
  }
  /** Formats with the language's own server; null when there is none. */
  async format(rootPath: string, rel: string, unsaved: Unsaved = {}): Promise<LspEdit[] | null> {
    return TYPED.test(rel) ? null : this.servers.format(rootPath, rel, unsaved);
  }
  async organizeImports(rootPath: string, rel: string, unsaved: Unsaved = {}): Promise<LspEdit[]> {
    if (!TYPED.test(rel)) return [];
    return (await this.getTsService(rootPath, rel, unsaved))?.organizeImports() ?? [];
  }
  async definition(rootPath: string, rel: string, line: number, col: number, unsaved: Unsaved = {}, kind: LspTarget = "definition"): Promise<LspLocation[]> {
    if (!TYPED.test(rel)) return (await this.servers.definition(rootPath, rel, line, col, unsaved, kind)) ?? [];
    return (await this.getTsService(rootPath, rel, unsaved, kind === "implementation"))?.definition(line, col, kind) ?? [];
  }
  async symbols(rootPath: string, query: string, unsaved: Unsaved = {}): Promise<LspSymbol[]> {
    return (await this.getTsService(rootPath, "", unsaved, true))?.symbols(query) ?? [];
  }
  async references(rootPath: string, rel: string, line: number, col: number, unsaved: Unsaved = {}): Promise<LspLocation[]> {
    if (!TYPED.test(rel)) return (await this.servers.references(rootPath, rel, line, col, unsaved)) ?? [];
    return (await this.getTsService(rootPath, rel, unsaved, true))?.references(line, col) ?? [];
  }
  async rename(rootPath: string, rel: string, line: number, col: number, newName: string, unsaved: Unsaved = {}): Promise<LspRenameEdit[]> {
    if (!TYPED.test(rel)) return (await this.servers.rename(rootPath, rel, line, col, newName, unsaved)) ?? [];
    return (await this.getTsService(rootPath, rel, unsaved, true))?.rename(line, col, newName) ?? [];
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
