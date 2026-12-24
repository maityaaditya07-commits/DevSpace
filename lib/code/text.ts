// Pure text helpers for the IDE: find matches, language detection, fuzzy file matching, formatting.
// No DOM and no CodeMirror view, so they are fast and testable.

// ---------------------------------------------------------------- find

export type FindQuery = { text: string; caseSensitive?: boolean; regex?: boolean; wholeWord?: boolean };
export type Match = { from: number; to: number };

/** The query as a RegExp, or an error message for an invalid pattern. */
export function queryRegex(q: FindQuery): RegExp | string | null {
  if (!q.text) return null;
  let source = q.regex ? q.text : q.text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (q.wholeWord) source = `\\b(?:${source})\\b`;
  try {
    return new RegExp(source, q.caseSensitive ? "gu" : "giu");
  } catch (e) {
    return (e as Error).message.replace(/^Invalid regular expression: /, "");
  }
}

export function findMatches(text: string, q: FindQuery, limit = 10_000): { matches: Match[]; error?: string } {
  const re = queryRegex(q);
  if (re === null) return { matches: [] };
  if (typeof re === "string") return { matches: [], error: re };
  const matches: Match[] = [];
  for (let m = re.exec(text); m && matches.length < limit; m = re.exec(text)) {
    if (m[0] === "") {
      re.lastIndex++; // never loop on empty matches
      continue;
    }
    matches.push({ from: m.index, to: m.index + m[0].length });
  }
  return { matches };
}

/** The replacement for one match; with regex on, $1-style groups work. */
export function replacementFor(matched: string, q: FindQuery, replace: string): string {
  if (!q.regex) return replace;
  const re = queryRegex({ ...q, wholeWord: false });
  return re instanceof RegExp ? matched.replace(new RegExp(re.source, re.flags.replace("g", "")), replace) : replace;
}

// ---------------------------------------------------------------- language

export type LanguageId = "javascript" | "jsx" | "typescript" | "tsx" | "html" | "css" | "scss" | "json" | "markdown" | "python" | "xml" | "shell" | "yaml" | "toml" | "c" | "cpp" | "java" | "rust" | "go" | "plaintext";

const BY_EXT: Record<string, LanguageId> = {
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "jsx",
  ts: "typescript", mts: "typescript", cts: "typescript", tsx: "tsx",
  html: "html", htm: "html", xhtml: "html", vue: "html", svelte: "html", astro: "html",
  svg: "xml", xml: "xml", plist: "xml",
  css: "css", scss: "scss", sass: "scss", less: "scss",
  "code-workspace": "json", "code-snippets": "json",
  json: "json", jsonc: "json", json5: "json", webmanifest: "json", map: "json",
  md: "markdown", markdown: "markdown", mdx: "markdown",
  py: "python", pyw: "python", pyi: "python",
  sh: "shell", bash: "shell", zsh: "shell",
  yml: "yaml", yaml: "yaml", toml: "toml",
  c: "c", h: "c",
  cpp: "cpp", cc: "cpp", cxx: "cpp", hpp: "cpp", hh: "cpp", hxx: "cpp",
  java: "java", rs: "rust", go: "go",
};
const BY_NAME: Record<string, LanguageId> = {
  ".babelrc": "json", ".eslintrc": "json", ".prettierrc": "json", ".swcrc": "json", "tsconfig.json": "json", "package.json": "json",
  ".bashrc": "shell", ".zshrc": "shell", ".profile": "shell", "Dockerfile": "shell", "Makefile": "shell",
  ".gitignore": "plaintext", ".env": "shell", "Pipfile": "toml",
};
export const LANGUAGE_LABEL: Record<LanguageId, string> = {
  javascript: "JavaScript", jsx: "JavaScript JSX", typescript: "TypeScript", tsx: "TypeScript JSX", html: "HTML", css: "CSS", scss: "SCSS",
  json: "JSON", markdown: "Markdown", python: "Python", xml: "XML", shell: "Shell Script", yaml: "YAML", toml: "TOML",
  c: "C", cpp: "C++", java: "Java", rust: "Rust", go: "Go", plaintext: "Plain Text",
};

/** From the file name, then the first line (shebang, doctype, <?xml) for files without a known extension. */
export function detectLanguage(path: string, firstLine = ""): LanguageId {
  const name = path.split("/").pop() ?? path;
  if (BY_NAME[name]) return BY_NAME[name];
  if (/^\.env\./.test(name) || /^Dockerfile\./.test(name)) return "shell";
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  if (BY_EXT[ext]) return BY_EXT[ext];
  const head = firstLine.trim();
  if (/^#!.*\b(node|deno|bun)\b/.test(head)) return "javascript";
  if (/^#!.*\bpython/.test(head)) return "python";
  if (/^#!.*\b(ba|z|da|k)?sh\b/.test(head)) return "shell";
  if (/^<!doctype html|^<html/i.test(head)) return "html";
  if (/^<\?xml/.test(head)) return "xml";
  if (/^[{[]/.test(head) && /\.(json|lock)$|rc$/.test(name)) return "json";
  return "plaintext";
}

// ---------------------------------------------------------------- quick open

/** Fuzzy score for "Go to File": every query character in order; consecutive and word-start hits score higher. */
export function fuzzyScore(path: string, query: string): number {
  if (!query) return 1;
  const p = path.toLowerCase();
  const q = query.toLowerCase().replace(/\s+/g, "");
  const name = p.slice(p.lastIndexOf("/") + 1);
  if (name.startsWith(q)) return 1000 - name.length;
  if (name.includes(q)) return 800 - name.length;
  let score = 0;
  let at = 0;
  let run = 0;
  for (const ch of q) {
    const found = p.indexOf(ch, at);
    if (found === -1) return 0;
    run = found === at ? run + 1 : 0;
    const start = found === 0 || "/._-".includes(p[found - 1]);
    score += 1 + run * 3 + (start ? 5 : 0) + (found >= p.length - name.length ? 2 : 0);
    at = found + 1;
  }
  return score - p.length * 0.05;
}

export function fuzzyFilter(paths: string[], query: string, max = 50): string[] {
  return paths
    .map((p) => ({ p, s: fuzzyScore(p, query) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.p.localeCompare(b.p))
    .slice(0, max)
    .map((x) => x.p);
}

// ---------------------------------------------------------------- formatting

export function detectIndent(text: string): string {
  const lines = text.split("\n").slice(0, 500);
  if (lines.some((l) => l.startsWith("\t"))) return "\t";
  const widths = lines.map((l) => /^( +)\S/.exec(l)?.[1].length ?? 0).filter((n) => n > 0);
  return " ".repeat(widths.length ? Math.min(...widths, 8) : 2);
}

export const detectEol = (text: string): "LF" | "CRLF" => (/\r\n/.test(text) ? "CRLF" : "LF");

/** Built-in formatting where it needs no tool: JSON. Returns null when there is nothing built in for the language. */
export function formatBuiltIn(text: string, language: LanguageId): { text: string } | { error: string } | null {
  if (language !== "json") return null;
  try {
    const eol = detectEol(text) === "CRLF" ? "\r\n" : "\n";
    return { text: JSON.stringify(JSON.parse(text), null, detectIndent(text)).replace(/\n/g, eol) + (/\r?\n$/.test(text) ? eol : "") };
  } catch (e) {
    return { error: `Can't format: ${(e as Error).message}` };
  }
}

/** Short stable hash, used to tell whether a browser-session file changed since it was opened. */
export function textHash(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return `${(h >>> 0).toString(36)}:${text.length}`;
}

/** What a file should look like when it is saved, by your settings. Line endings are kept; Markdown keeps its meaningful spaces. */
export function tidyForSave(text: string, language: LanguageId, o: { trimOnSave: boolean; finalNewline: boolean }): string {
  let out = text;
  if (o.trimOnSave && language !== "markdown") out = out.replace(/[ \t]+(?=\r?\n|$)/g, "");
  if (o.finalNewline && out && !out.endsWith("\n")) out += detectEol(out) === "CRLF" ? "\r\n" : "\n";
  return out;
}

// ---------------------------------------------------------------- which files a search covers

/** One part of a comma-separated list such as "src/**, *.ts": a glob, a file name or a folder. */
function globRegex(glob: string): RegExp {
  const g = glob.replace(/^\.?\//, "").replace(/\/$/, "");
  const source = g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*\*\/|\*\*|\*|\?/g, (m) => (m === "**/" ? "(?:.*/)?" : m === "**" ? ".*" : m === "*" ? "[^/]*" : "[^/]"));
  return new RegExp(`${g.includes("/") ? "^" : "(?:^|/)"}${source}(?:/.*)?$`, "i");
}
const splitGlobs = (list: string) => list.split(",").map((s) => s.trim()).filter(Boolean);

/** Whether a search should look at this path, given the include and exclude boxes ("" = no limit). */
export function inScope(path: string, include: string, exclude: string): boolean {
  const inc = splitGlobs(include);
  return (!inc.length || inc.some((g) => globRegex(g).test(path))) && !splitGlobs(exclude).some((g) => globRegex(g).test(path));
}
