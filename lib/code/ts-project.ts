// A TypeScript/JavaScript project held in memory, for the browser: the compiler's own knowledge of every built-in, and the
// types of the npm packages the code uses, fetched from jsDelivr. Runs in ts-worker.ts; no DOM, so it can be tested.
import type { LanguageService } from "typescript";
import { TsFile, type TsModule } from "../../local/ts-answers.ts";

export type TsQuestion =
  | { op: "diagnostics" | "organizeImports"; path: string }
  | { op: "hover" | "complete" | "signature" | "references"; path: string; line: number; col: number }
  | { op: "definition"; path: string; line: number; col: number; kind: "definition" | "type" | "implementation" }
  | { op: "rename"; path: string; line: number; col: number; newName: string }
  | { op: "symbols"; path: string; query: string };

export const TS_FILE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i;
const NODE = new Set("assert async_hooks buffer child_process cluster console constants crypto dgram dns events fs http http2 https inspector module net os path perf_hooks process punycode querystring readline repl stream string_decoder timers tls tty url util v8 vm wasi worker_threads zlib test".split(" "));
const MAX_BYTES = 6_000_000; // type files of one package; bigger ones go without
const MAX_DEPTH = 3; // packages that packages' types need

type Fetch = (url: string) => Promise<string>;
const get: Fetch = async (url) => {
  const r = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer" });
  if (!r.ok) throw new Error(`${r.status}`);
  return r.text();
};
/** "lodash/fp" → "lodash", "@scope/a/b" → "@scope/a"; null for your own files and addresses. */
export const packageName = (spec: string): string | null => (/^(@[\w.~-]+\/[\w.~-]+|[a-z\d][\w.~-]*)(?:\/|$)/i.exec(spec)?.[1] ?? null);

export class TsProject {
  private ts: TsModule;
  private get: Fetch;
  private mine = new Map<string, string>(); // your files, by path
  private lib = new Map<string, string>(); // built-in and package types, by path
  private dirs = new Set<string>(["/"]);
  private version = 0;
  private versions = new Map<string, number>();
  private service: LanguageService | null = null;
  private libs: Promise<void> | null = null;
  private asked = new Map<string, Promise<void>>(); // packages, once each
  private options: import("typescript").CompilerOptions = {};

  constructor(ts: TsModule, fetchText: Fetch = get) {
    this.ts = ts;
    this.get = fetchText;
    this.configure();
  }

  /** Takes the files that changed; null removes one. */
  update(changed: Record<string, string | null>) {
    for (const [path, text] of Object.entries(changed)) {
      const file = `/${path}`;
      if (text === null) this.mine.delete(file);
      else {
        this.mine.set(file, text);
        this.addDirs(file);
      }
      this.versions.set(file, ++this.version);
      if (path === "tsconfig.json" || path === "jsconfig.json") this.configure();
    }
    this.version++;
  }

  private configure() {
    const { ts } = this;
    const text = this.mine.get("/tsconfig.json") ?? this.mine.get("/jsconfig.json");
    const raw = text ? (ts.parseConfigFileTextToJson("/tsconfig.json", text).config as { compilerOptions?: unknown } | undefined) : undefined;
    const own = raw?.compilerOptions ? ts.convertCompilerOptionsFromJson(raw.compilerOptions, "/").options : {};
    this.options = {
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      strict: !!text,
      moduleDetection: ts.ModuleDetectionKind.Force, // each file has names of its own, as when it runs
      ...own,
      module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
      allowJs: true, noEmit: true, skipLibCheck: true, esModuleInterop: true, resolveJsonModule: true, allowImportingTsExtensions: true,
    };
    this.libs = null; // another target needs other built-ins
  }

  private addDirs(file: string) {
    for (let d = file.replace(/\/[^/]*$/, ""); d && !this.dirs.has(d); d = d.replace(/\/[^/]*$/, "")) this.dirs.add(d);
  }
  private put(file: string, text: string) {
    this.lib.set(file, text);
    this.addDirs(file);
    this.version++;
  }

  /** The language's own types, following what each file refers to. */
  private loadLibs(): Promise<void> {
    return (this.libs ??= (async () => {
      const { ts } = this;
      const seen = new Set<string>();
      const load = async (name: string): Promise<void> => {
        if (seen.has(name)) return;
        seen.add(name);
        const file = `/lib/${name}`;
        if (!this.lib.has(file)) this.put(file, await this.get(`https://cdn.jsdelivr.net/npm/typescript@${ts.version}/lib/${name}`));
        await Promise.all([...this.lib.get(file)!.matchAll(/^\/\/\/\s*<reference\s+lib="([^"]+)"/gm)].map((m) => load(`lib.${m[1].toLowerCase()}.d.ts`)));
      };
      await Promise.all(this.options.lib?.length ? this.options.lib.map(load) : [load(ts.getDefaultLibFileName(this.options))]);
    })().catch((e: unknown) => { this.libs = null; throw e; }));
  }

  // ---------------------------------------------------------------- types of packages

  private wanted(text: string): string[] {
    const { importedFiles } = this.ts.preProcessFile(text, true, true);
    return [...new Set(importedFiles.flatMap(({ fileName }) => {
      if (fileName.startsWith("node:") || NODE.has(fileName.split("/")[0])) return ["@types/node"];
      const p = packageName(fileName);
      return p ? [p] : [];
    }))];
  }
  /** Starts fetching what the project's imports need. Answers don't wait for it: they get better as it arrives. */
  async loadPackages(): Promise<void> {
    const names = new Set<string>();
    for (const [file, text] of this.mine) {
      if (!TS_FILE.test(file)) continue;
      this.wanted(text).forEach((n) => names.add(n));
      if (/\b(process\.|require\(|__dirname|Buffer\.)/.test(text)) names.add("@types/node");
      if (/x$/.test(file) && this.options.jsx !== this.ts.JsxEmit.Preserve) names.add("react");
    }
    let ranges: Record<string, string> = {};
    try {
      const pkg = JSON.parse(this.mine.get("/package.json") ?? "{}") as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
      ranges = { ...pkg.devDependencies, ...pkg.dependencies };
    } catch { /* half-written */ }
    for (const n of names) this.package(n, ranges[n], 0);
    for (let known = -1; known !== this.asked.size; ) { // packages ask for more packages, sometimes for each other
      known = this.asked.size;
      await Promise.all(this.asked.values());
    }
  }
  private package(name: string, range: string | undefined, depth: number) {
    if (!this.asked.has(name)) this.asked.set(name, this.fetchPackage(name, range, depth).catch(() => {}));
  }
  private async fetchPackage(name: string, range: string | undefined, depth: number) {
    const spec = range && /^[\w.^~<>=| *-]+$/.test(range) ? range : "latest";
    const { version } = JSON.parse(await this.get(`https://data.jsdelivr.com/v1/packages/npm/${name}/resolved?specifier=${encodeURIComponent(spec)}`)) as { version: string | null };
    if (!version) return;
    const { files } = JSON.parse(await this.get(`https://data.jsdelivr.com/v1/packages/npm/${name}@${version}?structure=flat`)) as { files: { name: string; size: number }[] };
    let types = files.filter((f) => /\.d\.(ts|mts|cts)$/.test(f.name));
    if (types.some((f) => f.name.endsWith(".d.ts"))) types = types.filter((f) => f.name.endsWith(".d.ts") || !types.some((x) => x.name === f.name.replace(/\.d\.[mc]ts$/, ".d.ts")));
    if (!types.length) {
      if (!name.startsWith("@types/")) this.package(`@types/${name.replace(/^@(.+?)\/(.+)$/, "$1__$2")}`, undefined, depth);
      return;
    }
    if (types.reduce((n, f) => n + f.size, 0) > MAX_BYTES || types.length > 900) return;
    const at = `https://cdn.jsdelivr.net/npm/${name}@${version}`;
    const texts = await Promise.all([{ name: "/package.json" }, ...types].map(async (f) => [f.name, await this.get(at + f.name)] as const));
    const needs = new Set<string>();
    for (const [file, text] of texts) {
      this.put(`/node_modules/${name}${file}`, text);
      if (file !== "/package.json" && depth < MAX_DEPTH) this.wanted(text).forEach((n) => { if (n !== name) needs.add(n); });
    }
    if (name === "@types/node") needs.add("undici-types");
    for (const n of needs) this.package(n, undefined, depth + 1);
  }

  // ---------------------------------------------------------------- answers

  private read(file: string) {
    return this.mine.get(file) ?? this.lib.get(file);
  }
  private languageService(): LanguageService {
    const { ts } = this;
    return (this.service ??= ts.createLanguageService({
      getScriptFileNames: () => [...this.mine.keys()].filter((f) => TS_FILE.test(f)),
      getProjectVersion: () => String(this.version),
      getScriptVersion: (f) => String(this.versions.get(f) ?? 0),
      getScriptSnapshot: (f) => { const t = this.read(f); return t === undefined ? undefined : ts.ScriptSnapshot.fromString(t); },
      getCurrentDirectory: () => "/",
      getCompilationSettings: () => this.options,
      getDefaultLibFileName: (o) => `/lib/${ts.getDefaultLibFileName(o)}`,
      fileExists: (f) => this.read(f) !== undefined,
      readFile: (f) => this.read(f),
      directoryExists: (d) => this.dirs.has(d.replace(/(.)\/$/, "$1")),
      getDirectories: (d) => { const base = d.replace(/\/$/, ""); return [...this.dirs].filter((x) => x.startsWith(`${base}/`) && !x.slice(base.length + 1).includes("/")).map((x) => x.slice(base.length + 1)); },
    }, ts.createDocumentRegistry()));
  }

  async ask(q: TsQuestion): Promise<unknown> {
    await this.loadLibs();
    void this.loadPackages();
    const file = new TsFile(this.ts, this.languageService(), `/${q.path}`, (f) => (this.mine.has(f) ? f.slice(1) : null));
    switch (q.op) {
      // A package whose types aren't there (or not yet) isn't a mistake in your code.
      case "diagnostics": return file.diagnostics().filter((d) => !/^(Cannot find module|Could not find a declaration file for module) '[^.']/.test(d.message) && !/^This JSX tag requires/.test(d.message));
      case "organizeImports": return file.organizeImports();
      case "hover": return file.hover(q.line, q.col);
      case "complete": return file.complete(q.line, q.col);
      case "signature": return file.signature(q.line, q.col);
      case "references": return file.references(q.line, q.col);
      case "definition": return file.definition(q.line, q.col, q.kind);
      case "rename": return file.rename(q.line, q.col, q.newName);
      case "symbols": return file.symbols(q.query);
    }
  }
}
