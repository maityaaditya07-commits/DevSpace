// Compiled languages without anything installed: the file goes to a free public service that runs it and sends back what
// it printed. Only after you agree (it leaves this computer), and only the file and its neighbours in the same language.
export type OnlineResult = { output: string; ok: boolean };
type Files = Record<string, string>;

const WANDBOX: Record<string, string> = {
  c: "gcc-13.2.0-c", cpp: "gcc-13.2.0", cc: "gcc-13.2.0", cxx: "gcc-13.2.0", java: "openjdk-jdk-22+36", go: "go-1.27.4", rs: "rust-1.100.0", cs: "mono-6.12.0.199", php: "php-8.3.12", rb: "ruby-4.0.2", pl: "perl-5.40.0", lua: "lua-5.4.7", r: "r-4.4.1",
  jl: "julia-1.10.5", scala: "scala-3.5.1", hs: "ghc-9.10.1", ex: "elixir-1.17.3", exs: "elixir-1.17.3", nim: "nim-2.4.2", zig: "zig-0.16.0", ml: "ocaml-5.2.0", pas: "fpc-3.2.2", groovy: "groovy-4.0.23", sql: "sqlite-3.46.1", sh: "bash", bash: "bash",
};
const FAMILY: Record<string, RegExp> = { c: /\.(c|h)$/i, cpp: /\.(cpp|cc|cxx|h|hpp|hh)$/i, java: /\.java$/i, php: /\.php$/i, rb: /\.rb$/i, lua: /\.lua$/i, pl: /\.p[lm]$/i, hs: /\.hs$/i };
const MAX = 200_000; // characters sent in one run
const extOf = (p: string) => (/\.([^./]+)$/.exec(p)?.[1] ?? "").toLowerCase();

/** Who a file would be sent to. */
export const serviceFor = (path: string, input: string): string | null => {
  const e = extOf(path);
  if (!WANDBOX[e]) return null;
  return e === "go" && !input ? "play.golang.org" : e === "rs" && !input ? "play.rust-lang.org" : "wandbox.org";
};

/** The other files a program needs: its neighbours in the same language that aren't programs of their own. */
export function neighbours(path: string, files: Files): { file: string; code: string }[] {
  const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/") + 1) : "";
  const e = extOf(path);
  const family = FAMILY[e === "cc" || e === "cxx" ? "cpp" : e];
  if (!family) return [];
  const program = e === "java" ? /\bstatic\s+void\s+main\s*\(/ : /\bint\s+main\s*\(/;
  let left = MAX;
  return Object.entries(files).flatMap(([p, code]) => {
    if (p === path || !p.startsWith(dir) || p.slice(dir.length).includes("/") || !family.test(p) || (/^(c|cpp|cc|cxx|java)$/.test(e) && program.test(code))) return [];
    left -= code.length;
    return left > 0 ? [{ file: p.slice(dir.length), code }] : [];
  }).slice(0, 30);
}

/** Java wants a public class in a file of its own name; the service always calls the file "prog". Columns stay the same. */
export const javaForService = (code: string) => code.replace(/^(\s*)public(\s+(?:(?:final|abstract)\s+)?(?:class|record|enum|interface)\b)/gm, "$1      $2");

export async function runOnline(path: string, code: string, files: Files, input: string, signal: AbortSignal): Promise<OnlineResult> {
  const e = extOf(path);
  const to = serviceFor(path, input);
  if (!to) throw new Error("This language can't be run without a real folder.");
  if (code.length > MAX) throw new Error("This file is too large for the free service.");
  const name = path.split("/").pop()!;
  const said = (text: string) => text.replace(/\.\/prog\.go|\bprog\.\w+|src\/main\.rs/g, name); // the names the services use

  if (to === "play.golang.org") {
    const r = await ask<{ Errors: string; Events: { Message: string }[] | null; Status: number }>("https://play.golang.org/compile", new URLSearchParams({ version: "2", body: code, withVet: "true" }), signal);
    const output = (r.Events ?? []).map((x) => x.Message).join("");
    return { output: said(output + (r.Errors ? `${output ? "\n" : ""}${r.Errors}` : "")), ok: !r.Errors && !r.Status };
  }
  if (to === "play.rust-lang.org") {
    const r = await ask<{ success: boolean; stdout: string; stderr: string }>("https://play.rust-lang.org/execute", JSON.stringify({ channel: "stable", mode: "debug", edition: "2021", crateType: "bin", tests: false, backtrace: false, code }), signal);
    const noise = /^\s*(Compiling playground|Finished `|Running `).*\n?/gm;
    return { output: said(r.stdout + r.stderr.replace(noise, "")), ok: r.success };
  }
  const near = neighbours(path, files);
  const sources = near.filter((f) => /\.(c|cpp|cc|cxx)$/i.test(f.file)).map((f) => f.file);
  const r = await ask<{ status?: string; signal?: string; compiler_message?: string; program_message?: string }>("https://wandbox.org/api/compile.json", JSON.stringify({
    compiler: WANDBOX[e],
    code: e === "java" ? javaForService(code) : code,
    codes: near.map((f) => (e === "java" ? { ...f, code: f.code } : f)),
    stdin: input,
    ...(sources.length ? { "compiler-option-raw": sources.join("\n") } : {}),
    save: false,
  }), signal);
  const output = said([r.compiler_message, r.program_message].filter(Boolean).join("\n"));
  const crash = r.signal ? `\n(stopped: ${r.signal})` : "";
  if (/failed to exec pid1|File size limit exceeded|\/opt\/wandbox\/\S+: (Permission denied|No such file)/.test(output)) throw new Error("The free service can't run this language right now. Try again later, or open a real folder to use the version on your computer.");
  return { output: output + crash, ok: r.status === "0" && !r.signal };
}

async function ask<T>(url: string, body: string | URLSearchParams, signal: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { method: "POST", body, headers: typeof body === "string" ? { "Content-Type": "application/json" } : {}, signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]), referrerPolicy: "no-referrer", credentials: "omit" });
  } catch (e) {
    if (signal.aborted) throw e;
    throw new Error((e as Error).name === "TimeoutError" ? "The free service took longer than a minute. Try again in a moment." : "The free service can't be reached. Check your connection.");
  }
  if (res.status === 429) throw new Error("The free service is busy (too many runs in a short time). Wait a few seconds and run it again.");
  if (!res.ok) throw new Error(`The free service answered ${res.status}. Try again in a moment.`);
  return (await res.json()) as T;
}
