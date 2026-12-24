// How a file is run. In a real folder: with the program installed on this computer, in the terminal. Otherwise JavaScript,
// TypeScript and Python run in the browser (run-browser.ts) and compiled languages on a free public service (run-online.ts).
import { quoteArg } from "./vscode-files";

export type Where = "browser" | "online" | "page" | null;
type Runner = { name: string; tool: string; command: (file: string, out: string) => string; where: Where };
const one = (tool: string, args = "") => (f: string) => `${tool}${args ? ` ${args}` : ""} ${f}`;

const RUNNERS: Record<string, Runner> = {};
const add = (exts: string, r: Runner) => exts.split(" ").forEach((e) => { RUNNERS[e] = r; });
add("js mjs cjs", { name: "JavaScript", tool: "node", command: one("node"), where: "browser" });
add("ts mts cts", { name: "TypeScript", tool: "node", command: one("node"), where: "browser" });
add("jsx tsx", { name: "TypeScript", tool: "npx", command: one("npx --yes tsx"), where: "browser" });
add("py pyw", { name: "Python", tool: "python3", command: one("python3", "-u"), where: "browser" });
add("c", { name: "C", tool: "cc", command: (f, out) => `cc ${f} -o ${out} -lm && ${out}`, where: "online" });
add("cpp cc cxx", { name: "C++", tool: "c++", command: (f, out) => `c++ -std=c++20 ${f} -o ${out} && ${out}`, where: "online" });
add("java", { name: "Java", tool: "java", command: one("java"), where: "online" });
add("go", { name: "Go", tool: "go", command: one("go", "run"), where: "online" });
add("rs", { name: "Rust", tool: "rustc", command: (f, out) => `rustc ${f} -o ${out} && ${out}`, where: "online" });
add("cs", { name: "C#", tool: "dotnet", command: one("dotnet", "run"), where: "online" });
add("php", { name: "PHP", tool: "php", command: one("php"), where: "online" });
add("rb", { name: "Ruby", tool: "ruby", command: one("ruby"), where: "online" });
add("pl", { name: "Perl", tool: "perl", command: one("perl"), where: "online" });
add("lua", { name: "Lua", tool: "lua", command: one("lua"), where: "online" });
add("r R", { name: "R", tool: "Rscript", command: one("Rscript"), where: "online" });
add("jl", { name: "Julia", tool: "julia", command: one("julia"), where: "online" });
add("scala", { name: "Scala", tool: "scala", command: one("scala"), where: "online" });
add("hs", { name: "Haskell", tool: "runghc", command: one("runghc"), where: "online" });
add("ex exs", { name: "Elixir", tool: "elixir", command: one("elixir"), where: "online" });
add("nim", { name: "Nim", tool: "nim", command: one("nim", "r"), where: "online" });
add("zig", { name: "Zig", tool: "zig", command: one("zig", "run"), where: "online" });
add("ml", { name: "OCaml", tool: "ocaml", command: one("ocaml"), where: "online" });
add("pas", { name: "Pascal", tool: "fpc", command: (f, out) => `fpc -o${out} ${f} && ${out}`, where: "online" });
add("groovy", { name: "Groovy", tool: "groovy", command: one("groovy"), where: "online" });
add("sql", { name: "SQL (SQLite)", tool: "sqlite3", command: (f) => `sqlite3 -header -column :memory: < ${f}`, where: "online" });
add("sh bash", { name: "Shell", tool: "bash", command: one("bash"), where: "online" });
add("zsh", { name: "Shell", tool: "zsh", command: one("zsh"), where: null });
add("swift", { name: "Swift", tool: "swift", command: one("swift"), where: null });
add("kt", { name: "Kotlin", tool: "kotlinc", command: (f, out) => `kotlinc ${f} -include-runtime -d ${out}.jar && java -jar ${out}.jar`, where: null });
add("dart", { name: "Dart", tool: "dart", command: one("dart", "run"), where: null });
add("ps1", { name: "PowerShell", tool: "pwsh", command: one("pwsh"), where: null });
add("html htm", { name: "Web page", tool: "", command: () => "", where: "page" });

const extOf = (path: string) => (/\.([^./]+)$/.exec(path)?.[1] ?? "").toLowerCase();
export const runnerFor = (path: string): Runner | null => RUNNERS[extOf(path)] ?? null;

/** The line for the terminal. Programs that need building go to a temporary folder, never into yours. */
export function runCommand(path: string): string | null {
  const r = runnerFor(path);
  if (!r?.tool) return null;
  const file = quoteArg(path.startsWith("-") ? `./${path}` : path);
  const name = (path.split("/").pop() ?? "program").replace(/\W+/g, "-");
  return r.command(file, `/tmp/devspace-run-${name}`);
}

/** Whether a program asks for typed input. The free services take all of it before the start. */
const READS: Record<string, RegExp> = {
  c: /\b(scanf|getchar|fgets|getline)\s*\(/, cpp: /\bcin\b|\bgetline\s*\(|\bscanf\s*\(/, java: /System\.in\b/, go: /\bScan(ln|f)?\s*\(|os\.Stdin/, rs: /\bstdin\s*\(/, cs: /Console\.Read/, php: /STDIN|readline\s*\(|php:\/\/stdin/,
  rb: /\bgets\b|STDIN/, pl: /<STDIN>|<>/, lua: /io\.read/, r: /readLines|readline|scan\(/, jl: /readline\(/, scala: /readLine|readInt/, hs: /getLine|getContents|interact/, ex: /IO\.gets/, nim: /readLine/, sh: /\bread\b/, pas: /\bread(ln)?\s*\(/i, ml: /read_(line|int)/, groovy: /System\.in/,
};
export const readsInput = (path: string, text: string): boolean => {
  const e = extOf(path);
  return (READS[{ cc: "cpp", cxx: "cpp", bash: "sh", exs: "ex" }[e] ?? e] ?? /$^/).test(text);
};

/** JavaScript that only makes sense inside a web page. */
export const needsPage = (text: string) => /(^|[^.\w'"`])(document|window)\s*\.\s*(getElement|querySelector|addEventListener|body|createElement|title|onload|location|innerWidth|cookie)/m.test(text);

/** The page a script or style belongs to: one that mentions it, else index.html, else the only page. */
export function pageFor(path: string, files: Record<string, string>): string | null {
  if (/\.html?$/i.test(path)) return path;
  const pages = Object.keys(files).filter((f) => /\.html?$/i.test(f));
  const name = path.split("/").pop()!;
  return pages.find((f) => files[f].includes(name)) ?? pages.find((f) => /(^|\/)index\.html?$/i.test(f)) ?? (pages.length === 1 ? pages[0] : null);
}
