// Project intelligence for the Code agent: what the repository is, how its code is written, which files matter for the
// task, and which files the agent has actually read. Everything is bounded: file names, a few samples and search hits,
// never the whole tree.
import { cleanPath } from "../files";
import type { CodeMsg } from "../workspace";
import type { CodeFs } from "./fs";
import type { CodeToolHost } from "./tools";

/** The project's own settings for the agent (kept on the workspace). */
export type ProjectSettings = { instructions?: string; exclude?: string[] };

export type Conventions = {
  language: string; // TypeScript, JavaScript, Python, …
  indent?: string; // "2 spaces", "4 spaces", "tabs"
  quotes?: "single" | "double";
  semicolons?: boolean;
  modules?: "ES modules" | "CommonJS";
  tests?: string; // the test framework
  tools: string[]; // linters, formatters, type checking
};

export type ProjectFacts = {
  files: number;
  truncated: boolean;
  top: string[];
  framework: string;
  packageManager: string;
  scripts: Record<string, string>;
  deps: string[];
  entries: string[];
  instructionFiles: string[];
  conventions: Conventions;
};

type Pkg = { scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string>; type?: string };

const FRAMEWORKS: [string, string][] = [["next", "Next.js"], ["vite", "Vite"], ["@sveltejs/kit", "SvelteKit"], ["astro", "Astro"], ["nuxt", "Nuxt"], ["@remix-run/dev", "Remix"], ["react-scripts", "Create React App"], ["@angular/cli", "Angular"], ["express", "Express"], ["fastify", "Fastify"], ["vue", "Vue"], ["svelte", "Svelte"], ["react", "React"], ["django", "Django"], ["flask", "Flask"], ["fastapi", "FastAPI"]];
const TESTS: [string, string][] = [["vitest", "Vitest"], ["jest", "Jest"], ["mocha", "Mocha"], ["@playwright/test", "Playwright"], ["cypress", "Cypress"], ["ava", "AVA"]];
/** DEV.md is DevSpace's own; AGENTS.md and CLAUDE.md are read for compatibility, in this order. */
export const INSTRUCTION_FILES = ["DEV.md", "AGENTS.md", "CLAUDE.md"];
const CODE = /\.(m?[jt]sx?|cjs|py|vue|svelte|go|rs|rb|java|kt|swift|c|cc|cpp|h|cs|php)$/i;
const SKIP = /(^|\/)(node_modules|dist|build|out|coverage|vendor|\.next|\.git|__pycache__)\/|\.min\.|\.lock$|-lock\.|\.map$/;

const readSafe = (fs: CodeFs, path: string, limit = 20_000) => fs.read(path).then((t) => t?.slice(0, limit), () => undefined);

/** Facts about the project from its file names, manifest and a few sample files. */
export async function analyzeProject(fs: CodeFs): Promise<ProjectFacts> {
  const { paths, truncated } = await fs.list("");
  const names = paths.map((p) => p.path);
  const has = (n: string) => names.includes(n);
  const pkgText = await readSafe(fs, "package.json", 200_000);
  let pkg: Pkg = {};
  try { pkg = pkgText ? (JSON.parse(pkgText) as Pkg) : {}; } catch { /* not valid JSON */ }
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const py = names.filter((n) => n.endsWith(".py"));
  const pyReqs = (await readSafe(fs, "requirements.txt")) ?? (await readSafe(fs, "pyproject.toml")) ?? "";
  const depNames = [...Object.keys(deps), ...[...pyReqs.matchAll(/^\s*"?([A-Za-z][\w.-]*)/gm)].map((m) => m[1].toLowerCase()).filter((d) => !/^(name|version|description|requires|build|project|tool|dependencies)$/.test(d))];
  const framework = FRAMEWORKS.find(([d]) => depNames.includes(d))?.[1] ?? (py.length ? "Python" : has("index.html") ? "Static site" : "");
  const packageManager = has("pnpm-lock.yaml") ? "pnpm" : has("yarn.lock") ? "yarn" : names.some((n) => n.startsWith("bun.lock")) ? "bun" : pkgText ? "npm" : has("poetry.lock") ? "poetry" : has("uv.lock") ? "uv" : pyReqs ? "pip" : "";
  const entries = names.filter((n) => /^(src\/)?(index|main|app|server)\.(t|j)sx?$|^app\/(page|layout)\.tsx?$|^pages\/index\.(t|j)sx?$|^(src\/)?(main|app|manage|__main__)\.py$|^index\.html$/.test(n)).slice(0, 10);
  const instructionFiles = names.filter((n) => /^(DEV|AGENTS|CLAUDE|README|CONTRIBUTING)\.md$/i.test(n));
  const top = [...new Set(names.map((n) => (n.includes("/") ? n.split("/")[0] + "/" : n)))].slice(0, 40);
  return { files: names.length, truncated, top, framework, packageManager, scripts: pkg.scripts ?? {}, deps: depNames, entries, instructionFiles, conventions: await conventionsOf(fs, names, pkg, deps) };
}

async function conventionsOf(fs: CodeFs, names: string[], pkg: Pkg, deps: Record<string, string>): Promise<Conventions> {
  const code = names.filter((n) => CODE.test(n) && !SKIP.test(n));
  const count = (re: RegExp) => code.filter((n) => re.test(n)).length;
  const ts = count(/\.tsx?$/i), js = count(/\.(m?jsx?|cjs)$/i), py = count(/\.py$/i);
  const language = ts && ts >= js ? "TypeScript" : js ? "JavaScript" : py ? "Python" : code.length ? (code[0].split(".").pop() ?? "").toUpperCase() : "";
  // Sample a few ordinary source files (not tests or config) for style.
  const samples = code.filter((n) => !/(test|spec|config)\b/i.test(n)).sort((a, b) => Number(/^(src|lib|app)\//.test(b)) - Number(/^(src|lib|app)\//.test(a))).slice(0, 6);
  let tabs = 0, two = 0, four = 0, single = 0, double = 0, semi = 0, bare = 0, esm = 0, cjs = 0;
  for (const p of samples) {
    const text = (await readSafe(fs, p)) ?? "";
    for (const line of text.split("\n").slice(0, 300)) {
      const lead = /^( +|\t+)\S/.exec(line)?.[1];
      if (lead?.[0] === "\t") tabs++;
      else if (lead) {
        if (lead.length % 4 === 2) two++;
        else four++;
      }
      const q = /\b(?:from|import|require\()\s*(['"])/.exec(line)?.[1];
      if (q === "'") single++;
      if (q === '"') double++;
      if (/^\s*(import|export|const|let|var|return)\b/.test(line) && !/[{(,[]\s*$/.test(line)) {
        if (/;\s*(\/\/.*)?$/.test(line)) semi++;
        else bare++;
      }
      if (/^\s*(import|export)\s/.test(line)) esm++;
      if (/\brequire\(/.test(line)) cjs++;
    }
  }
  const has = (n: string) => names.includes(n) || names.some((x) => x.startsWith(n));
  const tools = [
    (has("eslint.config") || has(".eslintrc") || "eslint" in deps) && "ESLint",
    (has(".prettierrc") || has("prettier.config") || "prettier" in deps) && "Prettier",
    (has("biome.json") || "@biomejs/biome" in deps) && "Biome",
    names.includes("tsconfig.json") && "TypeScript compiler (tsconfig.json)",
    names.includes(".editorconfig") && "EditorConfig",
    (has("ruff.toml") || has(".ruff")) && "Ruff",
    has("tailwind.config") && "Tailwind",
  ].filter((t): t is string => !!t);
  const testScript = pkg.scripts?.test ?? "";
  const tests = TESTS.find(([d]) => d in deps)?.[1] ?? (/node\s+--test/.test(testScript) ? "node:test" : names.some((n) => /(^|\/)(test_[^/]*|[^/]*_test)\.py$/.test(n)) ? "pytest" : undefined);
  const lines = tabs + two + four;
  return {
    language,
    indent: lines < 5 ? undefined : tabs > lines / 2 ? "tabs" : two > (two + four) * 0.15 ? "2 spaces" : "4 spaces",
    quotes: single + double < 3 ? undefined : single > double ? "single" : "double",
    semicolons: semi + bare < 5 || language === "Python" ? undefined : semi > bare,
    modules: esm + cjs < 3 || language === "Python" ? undefined : pkg.type === "module" || esm >= cjs ? "ES modules" : "CommonJS",
    tests,
    tools,
  };
}

/** The facts as the model reads them. */
export function describeProject(f: ProjectFacts): string {
  const c = f.conventions;
  const style = [c.language, c.indent && `${c.indent} indentation`, c.quotes && `${c.quotes} quotes`, c.semicolons !== undefined && (c.semicolons ? "semicolons" : "no semicolons"), c.modules].filter(Boolean).join(", ");
  const scripts = Object.entries(f.scripts);
  return [
    `Files: ${f.files}${f.truncated ? "+" : ""}. Top level: ${f.top.join(", ")}`,
    f.framework && `Framework: ${f.framework}`,
    f.packageManager && `Package manager: ${f.packageManager}`,
    scripts.length > 0 && `Scripts: ${scripts.slice(0, 15).map(([k, v]) => `${k} = ${v}`).join("; ")}`,
    f.deps.length > 0 && `Dependencies: ${f.deps.slice(0, 40).join(", ")}${f.deps.length > 40 ? " …" : ""}`,
    f.entries.length > 0 && `Likely entry points: ${f.entries.join(", ")}`,
    style && `Code style (detected from samples; follow it): ${style}`,
    c.tests && `Tests: ${c.tests}`,
    c.tools.length > 0 && `Tooling: ${c.tools.join(", ")}`,
    f.instructionFiles.length > 0 && `Instruction and readme files: ${f.instructionFiles.join(", ")} (read them with read_file)`,
  ].filter(Boolean).join("\n");
}

// ---- Relevant files for a task ----

const STOP = new Set("the and for with that this from into should please when then than make add fix use update change create file files code project new also can need want like just some more about what which where there their have has was were are not but all any how why its it's let get set put run app".split(" "));

/** Words worth searching for in a request: identifiers split at camelCase and underscores, common words dropped. */
export function keywords(task: string): string[] {
  const words = task.match(/[A-Za-z_$][\w$-]{2,}/g) ?? [];
  const parts = words.flatMap((w) => [w, ...w.split(/[-_]|(?<=[a-z])(?=[A-Z])/)]).map((w) => w.toLowerCase()).filter((w) => w.length >= 3 && !STOP.has(w));
  return [...new Set(parts)].slice(0, 12);
}

export type Relevant = { path: string; why: string };

/** The files most likely to matter for a task, by name and by content, with the reason. Bounded searches only. */
export async function relevantFiles(fs: CodeFs, task: string, limit = 8): Promise<Relevant[]> {
  const { paths } = await fs.list("");
  const names = paths.map((p) => p.path).filter((p) => !SKIP.test(p));
  const score = new Map<string, { n: number; why: string[] }>();
  const add = (p: string, n: number, why: string) => {
    const s = score.get(p) ?? { n: 0, why: [] };
    s.n += n;
    if (!s.why.includes(why)) s.why.push(why);
    score.set(p, s);
  };
  // Paths the request names outright.
  for (const m of task.matchAll(/[\w./-]+\.[A-Za-z]{1,5}\b/g)) {
    const named = cleanPath(m[0]);
    for (const p of names) if (named && (p === named || p.endsWith("/" + named))) add(p, 100, "named in the request");
  }
  const words = keywords(task);
  for (const w of words) {
    for (const p of names) {
      const base = p.split("/").pop()!.toLowerCase();
      if (base.includes(w)) add(p, 4, `name matches “${w}”`);
      else if (p.toLowerCase().includes(w)) add(p, 2, `path matches “${w}”`);
    }
  }
  // Content: the first few keywords, searched once each.
  for (const w of words.slice(0, 4)) {
    const { hits } = await fs.search(w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "").catch(() => ({ hits: [] as string[] }));
    const per = new Map<string, number>();
    for (const h of hits) {
      const p = h.slice(0, h.indexOf(":"));
      if (names.includes(p)) per.set(p, (per.get(p) ?? 0) + 1);
    }
    for (const [p, n] of per) add(p, Math.min(n, 5), `mentions “${w}”`);
  }
  return [...score.entries()].filter(([p]) => CODE.test(p) || /\.(md|json|html|css|ya?ml|toml)$/i.test(p) || score.get(p)!.n >= 100).sort((a, b) => b[1].n - a[1].n || a[0].localeCompare(b[0])).slice(0, limit).map(([path, s]) => ({ path, why: s.why.slice(0, 2).join(", ") }));
}

// ---- What the agent has read ----

/** Files whose contents the agent has actually read in this session (read_file that succeeded), most recent last. */
export function inspectedFiles(msgs: CodeMsg[]): string[] {
  const seen = new Map<string, number>();
  msgs.forEach((m, i) => {
    for (const c of m.calls ?? []) if (c.tool === "read_file" && c.status === "ok" && typeof c.input.path === "string") seen.set(cleanPath(c.input.path) || c.input.path, i);
  });
  return [...seen.entries()].sort((a, b) => a[1] - b[1]).map(([p]) => p);
}

// ---- Paths the user keeps away from the agent ----

/** Glob patterns: `*` within a name, `**` across folders; a pattern ending in / is a folder; no slash matches anywhere. */
export function excluded(patterns: string[] | undefined): (path: string) => boolean {
  const res = (patterns ?? []).map((p) => p.trim()).filter(Boolean).map((p) => {
    const dir = p.endsWith("/");
    const body = p.replace(/^\.?\/+|\/+$/g, "");
    const src = body.split("**").map((part) => part.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*")).join(".*");
    const anywhere = !body.includes("/");
    return new RegExp(`${anywhere ? "(^|/)" : "^"}${src}${dir ? "/" : "(/|$)"}`, "i");
  });
  return (path) => res.some((re) => re.test(path.replace(/^\.?\/+/, "")) || re.test(path.replace(/^\.?\/+/, "") + "/"));
}

const EXCLUDED = (path: string) => `${path} is excluded from the agent by this project's settings. Do not try to read or change it; ask the user if it is needed.`;

/** The project as the agent sees it, without the excluded paths: not listed, not searchable, not readable or writable. */
export function excludeFs(fs: CodeFs, patterns: string[] | undefined): CodeFs {
  const hidden = excluded(patterns);
  if (!patterns?.some((p) => p.trim())) return fs;
  return {
    kind: fs.kind,
    list: async (dir) => {
      const r = await fs.list(dir);
      return { ...r, paths: r.paths.filter((p) => !hidden(p.path)) };
    },
    read: async (path) => {
      if (hidden(path)) throw new Error(EXCLUDED(path));
      return fs.read(path);
    },
    exists: async (path) => !hidden(path) && fs.exists(path),
    search: async (pattern, dir) => {
      const r = await fs.search(pattern, dir);
      return { ...r, hits: r.hits.filter((h) => !hidden(h.slice(0, h.indexOf(":")))) };
    },
  };
}

// ---- Putting it together ----

/** The instruction file (DEV.md first; AGENTS.md and CLAUDE.md for compatibility), with `@file` lines inlined once. */
export async function readInstructions(fs: CodeFs): Promise<{ file: string; text: string } | undefined> {
  for (const file of INSTRUCTION_FILES) {
    const text = await readSafe(fs, file, 12_000);
    if (!text?.trim()) continue;
    let out = text;
    for (const m of text.matchAll(/^@([\w./-]+\.md)\s*$/gm)) {
      const path = cleanPath(m[1]);
      const inc = path ? await readSafe(fs, path, 8000) : undefined;
      out = out.replace(m[0], inc ? `(from ${m[1]})\n${inc}` : m[0]);
    }
    return { file, text: out.slice(0, 12_000) };
  }
  return undefined;
}

export type Brief = { text: string; instructions?: { file: string; text: string } };

/**
 * What the agent knows before it starts: the project's facts and style, Git state, the files likely relevant to this
 * task (not yet read), the user's own instructions and exclusions. Computed once per turn.
 */
export async function projectBrief(fs: CodeFs, task: string, o: { git?: CodeToolHost["git"]; settings?: ProjectSettings } = {}): Promise<Brief> {
  const [facts, relevant, instructions, git] = await Promise.all([
    analyzeProject(fs),
    task.trim() ? relevantFiles(fs, task) : Promise.resolve([]),
    readInstructions(fs),
    o.git?.status().catch(() => null) ?? Promise.resolve(null),
  ]);
  const parts = [`What DevSpace found in this project (from file names, the manifest and a few samples):\n${describeProject(facts)}`];
  if (git?.repo) {
    const changed = git.files ?? [];
    parts.push(`Git: branch ${git.branch ?? "(detached)"}, ${changed.length ? `${changed.length} uncommitted change(s): ${changed.slice(0, 10).map((f) => f.path).join(", ")}${changed.length > 10 ? " …" : ""}. These may be the user's own work in progress; do not undo them.` : "no uncommitted changes."}`);
  }
  if (relevant.length) parts.push(`Files likely relevant to this request (you have NOT read them yet; read before relying on them):\n${relevant.map((r) => `- ${r.path} (${r.why})`).join("\n")}`);
  if (o.settings?.instructions?.trim()) parts.push(`The user's instructions for this project:\n${o.settings.instructions.trim().slice(0, 4000)}`);
  if (o.settings?.exclude?.length) parts.push(`Excluded from you by the user (never read, change or run commands on them): ${o.settings.exclude.join(", ")}`);
  return { text: parts.join("\n\n"), instructions };
}

/** Tells the model which files it has read, so it never describes an unread file as if it had seen it. */
export function inspectedNote(paths: string[], inlined: boolean): string {
  const shown = paths.slice(-60);
  const read = shown.length ? `Files you have read in this session: ${shown.join(", ")}${paths.length > shown.length ? ` (and ${paths.length - shown.length} earlier)` : ""}.` : "You have not read any file in this session yet.";
  return `${read} ${inlined ? "Files whose contents appear above count as read; any other file you have not seen." : "You have not seen the contents of any other file."} Never describe or rely on the contents of a file you have not read: read it first, or say that you have not.`;
}
