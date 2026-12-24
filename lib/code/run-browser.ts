// Runs JavaScript, TypeScript and Python in the browser: in a worker, inside a sandboxed frame with an origin of its own.
// The program can't reach DevSpace's page, storage or keys, and Stop ends it even in an endless loop.
//
// Reading input (Python's input(), JavaScript's prompt() or readline) can't pause a worker, so a program that needs a line is
// ended, you are asked, and it runs again with the lines so far; what it already printed is not shown twice. Random
// numbers repeat within one run, so a guessing game keeps its number.
type Files = Record<string, string>;
export type RunEvents = {
  out: (text: string, error: boolean) => void;
  image: (dataUrl: string) => void;
  status: (text: string) => void; // "Loading Python…"
  input: () => void; // waiting for a line: answer with `send`
  end: (ok: boolean) => void;
};
export type Program = { send: (line: string) => void; stop: () => void };

export const PYODIDE = "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/";

// ---------------------------------------------------------------- JavaScript and TypeScript

const CODE = /\.(m|c)?(j|t)sx?$/i;
/** Project files as CommonJS, so they can require each other. Files with a mistake keep the error for when they are used. */
export async function modules(files: Files): Promise<Record<string, { code?: string; error?: string; json?: string }>> {
  const { transform } = await import("sucrase");
  const out: Record<string, { code?: string; error?: string; json?: string }> = {};
  for (const [path, text] of Object.entries(files)) {
    if (/\.json$/i.test(path)) out[path] = { json: text };
    if (!CODE.test(path) || /\.d\.ts$/i.test(path)) continue;
    try {
      const typed = /\.(m|c)?tsx?$/i.test(path);
      out[path] = { code: transform(text, { transforms: [...(typed ? ["typescript" as const] : []), ...(/x$/i.test(path) || !typed ? ["jsx" as const] : []), "imports"], production: true, filePath: path, disableESTransforms: true }).code };
    } catch (e) {
      out[path] = { error: (e as Error).message.replace(/^Error transforming [^:]*: /, "").replace(/\((\d+):(\d+)\)$/, (_a, l: string, c: string) => `(${path}:${l}:${c})`) };
    }
  }
  return out;
}

/** The worker's program. Kept as one function, turned into text, so it is type-checked and testable. */
/* eslint-disable @typescript-eslint/no-explicit-any -- it runs in a bare worker, where everything is loose */
export function jsWorker(self: any) {
  self.onmessage = async (e: any) => {
    const { mods, entry, input, skip, seed, files } = e.data;
    let printed = 0;
    let held = "";
    const flush = () => { if (held) self.postMessage({ type: "out", text: held }); held = ""; };
    const emit = (text: string, error = false) => {
      const from = Math.max(0, skip - printed);
      printed += text.length;
      const rest = text.slice(from);
      if (!rest) return;
      if (error) { flush(); self.postMessage({ type: "out", text: rest, error }); return; }
      held += rest;
      if (held.length > 8000) flush();
    };
    const timer = setInterval(flush, 50);
    let at = 0;
    const line = (question = ""): string => {
      emit(question);
      if (at < input.length) { emit(`${input[at]}\n`); return input[at++]; }
      flush();
      self.postMessage({ type: "input", printed });
      for (;;); // ended from outside; nothing after this line may run
    };
    // The same numbers every time this run is repeated for another line of input.
    let s = seed;
    Math.random = () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

    const show = (v: any, depth = 0, seen: any[] = []): string => {
      if (typeof v === "string") return depth ? `'${v.replace(/'/g, "\\'").replace(/\n/g, "\\n")}'` : v;
      if (typeof v === "bigint") return `${v}n`;
      if (typeof v === "function") return `[${/^class\b/.test(Function.prototype.toString.call(v)) ? "class" : "Function"}${v.name ? `: ${v.name}` : " (anonymous)"}]`.replace("[class: ", "[class ");
      if (typeof v === "symbol") return v.toString();
      if (Object.is(v, -0)) return "-0";
      if (v === null || typeof v !== "object") return String(v);
      if (v instanceof Error) return v.stack && depth === 0 ? tidy(v) : `[${v.name}: ${v.message}]`;
      if (v instanceof Date) return isNaN(+v) ? "Invalid Date" : v.toISOString();
      if (v instanceof RegExp) return String(v);
      if (v instanceof Promise) return "Promise { ... }";
      if (seen.includes(v)) return "[Circular]";
      const inside = [...seen, v];
      const list = Array.isArray(v) || (ArrayBuffer.isView(v) && !(v instanceof DataView));
      const name = v.constructor?.name;
      if (depth > 3) return list ? "[Array]" : `[${name || "Object"}]`;
      let parts: string[];
      if (v instanceof Map) parts = [...v].slice(0, 100).map(([k, x]) => `${show(k, depth + 1, inside)} => ${show(x, depth + 1, inside)}`);
      else if (v instanceof Set) parts = [...v].slice(0, 100).map((x) => show(x, depth + 1, inside));
      else if (list) parts = Array.from(v as any[]).slice(0, 100).map((x) => show(x, depth + 1, inside));
      else parts = [];
      if (list && (v as any).length > 100) parts.push(`... ${(v as any).length - 100} more items`);
      if (!list) for (const k of Object.keys(v).slice(0, 100)) {
        const d = Object.getOwnPropertyDescriptor(v, k)!;
        parts.push(`${/^[\w$]+$/.test(k) ? k : `'${k}'`}: ${d.get ? "[Getter]" : show(v[k], depth + 1, inside)}`);
      }
      const label = v instanceof Map || v instanceof Set ? `${name}(${v.size}) ` : list ? (Array.isArray(v) ? "" : `${name}(${(v as any).length}) `) : name && name !== "Object" ? `${name} ` : "";
      const [a, b] = list ? ["[", "]"] : ["{", "}"];
      if (!parts.length) return `${label}${a}${b}`;
      const flat = `${label}${a} ${parts.join(", ")} ${b}`;
      if (flat.length <= 76 && !flat.includes("\n")) return flat;
      const pad = "  ".repeat(depth + 1);
      if (list && parts.every((p) => p.length < 12 && !p.includes("\n"))) {
        const rows: string[] = [];
        for (let i = 0; i < parts.length; i += 12) rows.push(pad + parts.slice(i, i + 12).join(", "));
        return `${label}${a}\n${rows.join(",\n")}\n${"  ".repeat(depth)}${b}`;
      }
      return `${label}${a}\n${parts.map((p) => pad + p).join(",\n")}\n${"  ".repeat(depth)}${b}`;
    };
    const format = (args: any[]): string => {
      if (typeof args[0] !== "string" || !/%[sdifoOjc%]/.test(args[0])) return args.map((x) => show(x, typeof x === "string" ? 0 : 0)).join(" ");
      let i = 1;
      const head = args[0].replace(/%([sdifoOjc%])/g, (all: string, k: string) => {
        if (k === "%") return "%";
        if (i >= args.length) return all;
        const x = args[i++];
        return k === "c" ? "" : k === "d" ? String(Number(x)) : k === "i" ? String(parseInt(x, 10)) : k === "f" ? String(parseFloat(x)) : k === "j" ? JSON.stringify(x) : show(x);
      });
      return [head, ...args.slice(i).map((x: any) => show(x))].join(" ");
    };
    /** The error with the lines of your files; the runner's own lines are left out. Function() puts two lines before the code. */
    const tidy = (err: any): string => {
      const head = `${err?.name ?? "Error"}: ${err?.message ?? err}`;
      const frames = String(err?.stack ?? "").split("\n").flatMap((l) => {
        const m = /(?:at (?:async )?(.*?) ?\(?|^(.*?)@)project:\/\/\/([^:)]+):(\d+):(\d+)/.exec(l.trim());
        return m ? [`    at ${(m[1] ?? m[2] ?? "").replace(/^(eval|anonymous|run)$/, "") ? `${m[1] ?? m[2]} ` : ""}(${m[3]}:${Math.max(1, Number(m[4]) - 2)}:${m[5]})`] : [];
      });
      return [head, ...frames.slice(0, 8)].join("\n");
    };

    let group = "";
    const say = (error: boolean) => (...a: any[]) => emit(`${format(a).split("\n").map((l) => group + l).join("\n")}\n`, error);
    const counts: Record<string, number> = {};
    const timers: Record<string, number> = {};
    Object.assign(self.console, {
      log: say(false), info: say(false), debug: say(false), warn: say(true), error: say(true), dir: (x: any) => say(false)(x), trace: say(true),
      group: (...a: any[]) => { if (a.length) say(false)(...a); group += "  "; }, groupCollapsed: (...a: any[]) => { if (a.length) say(false)(...a); group += "  "; }, groupEnd: () => { group = group.slice(2); },
      count: (k = "default") => say(false)(`${k}: ${(counts[k] = (counts[k] ?? 0) + 1)}`), assert: (ok: any, ...a: any[]) => { if (!ok) say(true)("Assertion failed", ...a); },
      time: (k = "default") => { timers[k] = performance.now(); }, timeEnd: (k = "default") => say(false)(`${k}: ${(performance.now() - (timers[k] ?? performance.now())).toFixed(1)}ms`),
      table: (rows: any) => {
        const list = Object.entries(rows ?? {}) as [string, any][];
        const cols = [...new Set(list.flatMap(([, r]) => (r && typeof r === "object" ? Object.keys(r) : ["Values"])))];
        const grid = [["(index)", ...cols], ...list.map(([k, r]) => [k, ...cols.map((c) => { const x = r && typeof r === "object" ? r[c] : c === "Values" ? r : undefined; return x === undefined ? "" : show(x, 1); })])];
        const w = grid[0].map((_, i) => Math.max(...grid.map((r) => r[i].length)));
        const rule = (a: string, b: string, c: string) => a + w.map((n) => "─".repeat(n + 2)).join(b) + c;
        const row = (r: string[]) => `│${r.map((x, i) => ` ${x.padEnd(w[i])} `).join("│")}│`;
        say(false)([rule("┌", "┬", "┐"), row(grid[0]), rule("├", "┼", "┤"), ...grid.slice(1).map(row), rule("└", "┴", "┘")].join("\n"));
      },
    });
    self.prompt = (q = "") => line(q ? `${q} ` : "");
    self.alert = (x: any = "") => say(false)(x);
    self.confirm = (q = "") => /^y/i.test(line(`${q} (y/n) `));

    let over = false;
    const finish = (ok: boolean) => { if (over) return; over = true; clearInterval(timer); flush(); self.postMessage({ type: "end", ok }); };
    class Exit { code: number; constructor(code: number) { this.code = code; } }
    const process: any = {
      argv: ["node", entry], env: {}, platform: "browser", exitCode: 0, version: "v22.0.0", versions: {}, cwd: () => "/", uptime: () => performance.now() / 1000, on: () => process, once: () => process, nextTick: (f: any, ...a: any[]) => queueMicrotask(() => f(...a)),
      hrtime: Object.assign(() => { const t = performance.now(); return [Math.floor(t / 1000), Math.floor((t % 1000) * 1e6)]; }, { bigint: () => BigInt(Math.floor(performance.now() * 1e6)) }), memoryUsage: () => ({ heapUsed: 0, rss: 0 }),
      exit: (c?: number) => { const code = c ?? process.exitCode; finish(!code); throw new Exit(code); },
      stdout: { write: (x: any) => (emit(String(x)), true), columns: 80 }, stderr: { write: (x: any) => (emit(String(x), true), true) }, stdin: { fd: 0, setEncoding() {}, resume() {}, on() {} },
    };
    self.process = process;
    self.global = self;
    self.setImmediate = (f: any, ...a: any[]) => setTimeout(f, 0, ...a);

    // ---- what `require` finds besides your own files
    const disk: Record<string, string> = files;
    const clean = (p: any) => { const o: string[] = []; for (const x of String(p).replace(/^file:\/\//, "").split("/")) { if (x === "..") o.pop(); else if (x && x !== ".") o.push(x); } return o.join("/"); };
    const missing = (p: any) => Object.assign(new Error(`ENOENT: no such file or directory, open '${p}'`), { code: "ENOENT" });
    const fs: any = {
      existsSync: (p: any) => clean(p) in disk || Object.keys(disk).some((f) => f.startsWith(`${clean(p)}/`)),
      readFileSync: (p: any, o?: any) => { if (p === 0 || p === "/dev/stdin") return input.join("\n") || line(); const t = disk[clean(p)]; if (t === undefined) throw missing(p); return o ? t : Object.assign(new TextEncoder().encode(t), { toString: () => t }); },
      writeFileSync: (p: any, t: any) => { disk[clean(p)] = String(t); }, appendFileSync: (p: any, t: any) => { disk[clean(p)] = (disk[clean(p)] ?? "") + t; },
      unlinkSync: (p: any) => { delete disk[clean(p)]; }, mkdirSync() {}, readdirSync: (p: any) => { const d = clean(p); return [...new Set(Object.keys(disk).filter((f) => !d || f.startsWith(`${d}/`)).map((f) => f.slice(d ? d.length + 1 : 0).split("/")[0]))].sort(); },
    };
    const later = (f: any) => async (...a: any[]) => f(...a);
    fs.promises = { readFile: later(fs.readFileSync), writeFile: later(fs.writeFileSync), appendFile: later(fs.appendFileSync), readdir: later(fs.readdirSync), unlink: later(fs.unlinkSync), mkdir: async () => {} };
    const back = (f: any) => (...a: any[]) => { const cb = a.pop(); queueMicrotask(() => { let r; try { r = f(...a); } catch (x) { return cb(x); } cb(null, r); }); };
    Object.assign(fs, { readFile: back(fs.readFileSync), writeFile: back(fs.writeFileSync), appendFile: back(fs.appendFileSync), readdir: back(fs.readdirSync), unlink: back(fs.unlinkSync) });
    const base = (p: string, x = "") => { const b = p.split("/").filter(Boolean).pop() ?? ""; return x && b.endsWith(x) ? b.slice(0, -x.length) : b; };
    const path: any = { sep: "/", basename: base, extname: (p: string) => /(?!^)\.[^./]*$/.exec(base(p))?.[0] ?? "", dirname: (p: string) => p.replace(/\/[^/]*$/, "") || ".", join: (...a: string[]) => (a[0]?.startsWith("/") ? "/" : "") + clean(a.join("/")), resolve: (...a: string[]) => `/${clean(a.reduce((x, y) => (y.startsWith("/") ? y : `${x}/${y}`), "/"))}`, isAbsolute: (p: string) => p.startsWith("/") };
    const same = (a: any, b: any): boolean => Object.is(a, b) || (!!a && !!b && typeof a === "object" && typeof b === "object" && a.constructor === b.constructor && (a instanceof Date ? +a === +b : a instanceof Map || a instanceof Set ? same([...a], [...b]) : Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((k) => same(a[k], b[k]))));
    const fail = (m: any, d: string) => { if (m instanceof Error) throw m; throw Object.assign(new Error(m ?? d), { name: "AssertionError" }); };
    const assert: any = (v: any, m?: any) => { if (!v) fail(m, `Expected a truthy value, got ${show(v, 1)}`); };
    const differ = (a: any, b: any) => `Expected ${show(b, 1)}, got ${show(a, 1)}`;
    Object.assign(assert, {
      ok: assert, strict: assert, fail: (m: any) => fail(m, "Failed"),
      equal: (a: any, b: any, m?: any) => { if (a != b) fail(m, differ(a, b)); }, strictEqual: (a: any, b: any, m?: any) => { if (!Object.is(a, b)) fail(m, differ(a, b)); },
      notEqual: (a: any, b: any, m?: any) => { if (a == b) fail(m, `Expected something other than ${show(b, 1)}`); }, notStrictEqual: (a: any, b: any, m?: any) => { if (Object.is(a, b)) fail(m, `Expected something other than ${show(b, 1)}`); },
      deepEqual: (a: any, b: any, m?: any) => { if (!same(a, b)) fail(m, differ(a, b)); }, deepStrictEqual: (a: any, b: any, m?: any) => { if (!same(a, b)) fail(m, differ(a, b)); },
      throws: (f: any, m?: any) => { try { f(); } catch { return; } fail(typeof m === "string" ? m : undefined, "Expected the function to throw"); }, rejects: async (p: any, m?: any) => { try { await (typeof p === "function" ? p() : p); } catch { return; } fail(typeof m === "string" ? m : undefined, "Expected the promise to be rejected"); },
      match: (t: string, re: RegExp, m?: any) => { if (!re.test(t)) fail(m, `Expected ${show(t, 1)} to match ${re}`); },
    });
    class EventEmitter { h: Record<string, any[]> = {}; on(n: string, f: any) { (this.h[n] ??= []).push(f); return this; } addListener(n: string, f: any) { return this.on(n, f); } once(n: string, f: any) { const g = (...a: any[]) => { this.off(n, g); f(...a); }; return this.on(n, g); } off(n: string, f: any) { this.h[n] = (this.h[n] ?? []).filter((x) => x !== f); return this; } removeListener(n: string, f: any) { return this.off(n, f); } emit(n: string, ...a: any[]) { const l = this.h[n] ?? []; [...l].forEach((f) => f.apply(this, a)); return l.length > 0; } }
    const reader = (promised: boolean) => ({ createInterface: () => {
      const on: Record<string, any> = {};
      let open = true;
      const rl: any = { question: (q: string, o: any, f?: any) => { const cb = f ?? o; if (promised) return Promise.resolve(line(q)); const a = line(q); queueMicrotask(() => cb(a)); }, close: () => { open = false; on.close?.(); }, setPrompt: (q: string) => { rl.q = q; }, prompt: () => { emit(rl.q ?? "> "); }, on: (n: string, f: any) => { on[n] = f; if (n === "line") setTimeout(function next() { if (!open) return; f(line()); setTimeout(next, 0); }, 0); return rl; }, once: (n: string, f: any) => { if (n === "line") setTimeout(() => f(line()), 0); return rl; } };
      rl[Symbol.asyncIterator] = async function* () { while (open) yield line(); };
      return rl;
    } });
    const wait = (ms: number, v?: any) => new Promise((r) => setTimeout(r, ms, v));
    const util: any = { inspect: (x: any) => show(x, 1), format: (...a: any[]) => format(a), isDeepStrictEqual: same, promisify: (f: any) => (...a: any[]) => new Promise((ok, no) => f(...a, (x: any, r: any) => (x ? no(x) : ok(r)))), types: {} };
    const built: Record<string, any> = {
      fs, "fs/promises": fs.promises, path, assert, "assert/strict": assert, util, events: Object.assign(EventEmitter, { EventEmitter, default: EventEmitter }), readline: { ...reader(false), promises: reader(true) }, "readline/promises": reader(true), "timers/promises": { setTimeout: wait }, timers: self,
      os: { EOL: "\n", platform: () => "browser", cpus: () => [], tmpdir: () => "/tmp" }, perf_hooks: { performance }, process, url: { URL, URLSearchParams, fileURLToPath: (u: any) => String(u).replace("file://", ""), pathToFileURL: (p: string) => new URL(`file://${p}`) }, crypto: { randomUUID: () => crypto.randomUUID(), randomInt: (a: number, b?: number) => (b === undefined ? Math.floor(Math.random() * a) : a + Math.floor(Math.random() * (b - a))), webcrypto: crypto }, "prompt-sync": () => (q: string) => line(q),
    };
    const cache: Record<string, any> = {};
    const find = (from: string, name: string) => {
      const p = clean(name.startsWith(".") ? `${from.includes("/") ? from.replace(/\/[^/]*$/, "") : ""}/${name}` : name);
      const swap = p.replace(/\.(m|c)?js(x?)$/, ".$1ts$2"); // TypeScript imports "./a.js" and means a.ts
      return [p, swap, ...["js", "ts", "jsx", "tsx", "mjs", "cjs", "mts", "json"].map((x) => `${p}.${x}`), ...["js", "ts", "tsx", "jsx"].map((x) => `${p}/index.${x}`)].find((x) => mods[x]);
    };
    const load = (id: string): any => {
      if (cache[id]) return cache[id].exports;
      const m = mods[id];
      if (m.error) throw Object.assign(new Error(m.error), { name: "SyntaxError", stack: "" });
      const own = (cache[id] = { exports: {} as any });
      if (m.json !== undefined) return (own.exports = JSON.parse(m.json));
      run(id, m.code)(need(id), own, own.exports, `/${id}`, `/${id}`.replace(/\/[^/]*$/, "") || "/");
      return own.exports;
    };
    const need = (from: string) => (name: string) => {
      const id = /^[./]/.test(name) ? find(from, name) : undefined;
      if (id) return load(id);
      const b = built[name.replace(/^node:/, "")];
      if (b) return b;
      const pack = packs[name];
      if (pack?.ns) {
        // `import` wants the whole module; an old-style `require` wants what the package calls its default.
        const { ns } = pack;
        return /"__esModule"/.test(mods[from].code) ? { ...ns, default: ns.default ?? ns, __esModule: true } : ns.default && (typeof ns.default === "function" || Object.keys(ns).every((k) => k === "default" || k === "module.exports" || k in Object(ns.default))) ? ns.default : ns;
      }
      const node = /^(node:|(assert|async_hooks|buffer|child_process|cluster|dgram|dns|http2?|https|inspector|net|stream|string_decoder|tls|tty|v8|vm|worker_threads|zlib)(\/|$))/.test(name);
      throw Object.assign(new Error(/^[./]/.test(name) ? `Can't find "${name}" (used in ${from})` : node ? `"${name}" needs Node.js, which the browser doesn't have. Open a real folder to run this file.` : `The package "${name}" couldn't be loaded${pack?.error ? ` (${pack.error})` : ""}. Check its name and your connection. Some packages only work in a real folder.`), { stack: "" });
    };
    /** npm packages the program can reach, fetched before it starts (a `require` can't wait). */
    const packs: Record<string, { ns?: any; error?: string }> = {};
    const fetchPacks = async () => {
      const seen = new Set<string>();
      const names = new Set<string>();
      const visit = (id: string) => {
        if (seen.has(id)) return;
        seen.add(id);
        for (const m of String(mods[id]?.code ?? "").matchAll(/\brequire\(\s*(['"])([^'"\n]+)\1\s*\)/g)) {
          const own = /^[./]/.test(m[2]) ? find(id, m[2]) : undefined;
          if (own) visit(own);
          else if (/^(@[\w.~-]+\/)?[a-z\d][\w.~-]*(\/[\w./~-]+)?$/i.test(m[2]) && !built[m[2]]) names.add(m[2]);
        }
      };
      visit(entry);
      if (!names.size) return;
      let wanted: Record<string, string> = {};
      try { const p = JSON.parse(files["package.json"] ?? "{}"); wanted = { ...p.devDependencies, ...p.dependencies }; } catch { /* not readable: the newest versions */ }
      self.postMessage({ type: "status", text: `Loading ${[...names].slice(0, 3).join(", ")}${names.size > 3 ? "…" : ""} from esm.sh…` });
      const from = new Function("url", "return import(url)"); // a bundler would try to resolve a plain import() itself
      await Promise.all([...names].map(async (name) => {
        const base = name.split("/").slice(0, name[0] === "@" ? 2 : 1).join("/");
        const v = /^[\w.^~-]+$/.test(wanted[base] ?? "") ? `@${wanted[base]}` : "";
        const same = ["react", "react-dom"].flatMap((r) => (names.has(r) || base === "react-dom" ? [`${r}${/^[\w.^~-]+$/.test(wanted[r] ?? "") ? `@${wanted[r]}` : ""}`] : []));
        try {
          packs[name] = { ns: await from(`https://esm.sh/${base}${v}${name.slice(base.length)}${same.length && base !== "react" ? `?deps=${same.filter((x) => !x.startsWith(base)).join(",")}` : ""}`) };
        } catch (x: any) { packs[name] = { error: String(x?.message ?? x).slice(0, 160) }; }
      }));
      self.postMessage({ type: "status", text: "" });
    };
    const Async = Object.getPrototypeOf(async function () {}).constructor;
    const params = ["require", "module", "exports", "__filename", "__dirname"];
    const run = (id: string, code: string) => { try { return new Function(...params, `${code}\n//# sourceURL=project:///${id}`); } catch (x) { throw Object.assign(x as Error, { stack: "", message: `${(x as Error).message} (in ${id})` }); } };

    // The run is over when nothing is left to wait for: no timers, no requests.
    let pending = 0;
    const done = () => { if (!pending && !over) setTimeout(() => { if (!pending) finish(!process.exitCode); }, 0); };
    const { setTimeout: st, clearTimeout: ct, setInterval: si, clearInterval: ci } = { setTimeout: self.setTimeout.bind(self), clearTimeout: self.clearTimeout.bind(self), setInterval: self.setInterval.bind(self), clearInterval: self.clearInterval.bind(self) };
    const live = new Set<any>();
    const caught = (f: any, a: any[]) => { try { f(...a); } catch (x) { crash(x); } };
    self.setTimeout = (f: any, ms?: number, ...a: any[]) => { pending++; const id = st(() => { live.delete(id); pending--; caught(f, a); done(); }, ms); live.add(id); return id; };
    self.clearTimeout = self.clearInterval = (id: any) => { if (live.delete(id)) { pending--; done(); } ct(id); ci(id); };
    self.setInterval = (f: any, ms?: number, ...a: any[]) => { pending++; const id = si(() => caught(f, a), ms); live.add(id); return id; };
    const get = self.fetch?.bind(self);
    if (get) self.fetch = (...a: any[]) => { pending++; return get(...a).finally(() => st(() => { pending--; done(); }, 20)); };
    function crash(x: any) {
      if (x instanceof Exit) return;
      emit(`${x instanceof Error ? (x.stack ? tidy(x) : `${x.name}: ${x.message}`) : `Uncaught ${show(x, 1)}`}\n`, true);
      finish(false);
    }
    self.addEventListener("unhandledrejection", (x: any) => { x.preventDefault(); crash(x.reason); });

    try {
      const m = mods[entry];
      if (m.error) throw Object.assign(new Error(m.error), { name: "SyntaxError", stack: "" });
      await fetchPacks();
      const own = { exports: {} };
      cache[entry] = own;
      let main;
      try { main = new Async(...params, `${m.code}\n//# sourceURL=project:///${entry}`); } catch (x) { throw Object.assign(x as Error, { stack: "", message: `${(x as Error).message} (in ${entry})` }); }
      const require: any = need(entry);
      require.main = own;
      await main(require, own, own.exports, `/${entry}`, `/${entry}`.replace(/\/[^/]*$/, "") || "/");
      done();
    } catch (x) {
      crash(x);
    }
  };
}

// ---------------------------------------------------------------- Python

const PYTHON = `
import sys, os, builtins, random, time, traceback, io, base64
class _NeedInput(BaseException): pass
_sleep = time.sleep
_PIP = {"bs4": "beautifulsoup4", "cv2": "opencv-python", "PIL": "pillow", "sklearn": "scikit-learn", "yaml": "pyyaml", "dotenv": "python-dotenv", "dateutil": "python-dateutil", "Crypto": "pycryptodome", "docx": "python-docx", "pptx": "python-pptx", "fitz": "pymupdf", "jwt": "pyjwt", "attr": "attrs", "magic": "python-magic", "slugify": "python-slugify", "Levenshtein": "levenshtein"}
_NEVER = {"tkinter", "turtle", "curses", "msvcrt", "winreg", "fcntl", "termios", "readline", "js", "pyodide", "micropip"}
def _missing(texts, own):
    import ast, importlib.util
    names = set()
    for t in texts:
        try: tree = ast.parse(t)
        except (SyntaxError, ValueError): continue
        for n in ast.walk(tree):
            if isinstance(n, ast.Import): names |= {a.name.split(".")[0] for a in n.names}
            elif isinstance(n, ast.ImportFrom) and n.module and not n.level: names.add(n.module.split(".")[0])
    out = []
    for n in sorted(names - set(own) - _NEVER - set(sys.stdlib_module_names)):
        try: found = n in sys.modules or importlib.util.find_spec(n)
        except (ImportError, ValueError): found = None
        if not found: out.append(_PIP.get(n, n))
    return out
def _run(path, lines, seed, emit, picture):
    left = list(lines)
    root = "/project"
    here = os.path.dirname(os.path.join(root, path))
    os.chdir(root)
    sys.path[:] = [here, root] + [p for p in sys.path if not p.startswith(root)]
    sys.argv = [path]
    for name, m in list(sys.modules.items()):
        if str(getattr(m, "__file__", "") or "").startswith(root): del sys.modules[name]
    random.seed(seed)
    class Out(io.TextIOBase):
        encoding = "utf-8"
        def __init__(self, err): self.err = err
        def write(self, s):
            s = str(s); emit(s, self.err); return len(s)
        def writable(self): return True
        def flush(self): pass
    sys.stdout, sys.stderr = Out(False), Out(True)
    def ask(prompt=""):
        emit(str(prompt), False)
        if not left: raise _NeedInput()
        value = left.pop(0)
        emit(value + "\\n", False)
        return value
    builtins.input = ask
    class In(io.TextIOBase):
        def readable(self): return True
        def readline(self, n=-1): return ask() + "\\n"
        def read(self, n=-1): return "\\n".join(left) if left else ask()
        def __iter__(self): return self
        def __next__(self): return self.readline()
    sys.stdin = In()
    time.sleep = lambda s: None if left else _sleep(s)
    def show(*a, **k):
        plt = sys.modules["matplotlib.pyplot"]
        import warnings
        for n in plt.get_fignums():
          with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            b = io.BytesIO(); plt.figure(n).savefig(b, format="png", dpi=110, bbox_inches="tight"); picture("data:image/png;base64," + base64.b64encode(b.getvalue()).decode())
        plt.close("all")
    if "matplotlib" in sys.modules or "matplotlib" in open(path, encoding="utf-8").read():
        try:
            import matplotlib; matplotlib.use("agg")
            import matplotlib.pyplot as plt; plt.close("all"); plt.show = show
        except ImportError: pass
    scope = {"__name__": "__main__", "__file__": path, "__builtins__": builtins}
    try:
        with open(path, encoding="utf-8") as f: code = compile(f.read(), path, "exec")
        exec(code, scope)
        if "matplotlib.pyplot" in sys.modules: show()
        return "ok"
    except _NeedInput: return "input"
    except SystemExit as e:
        if isinstance(e.code, str): emit(e.code + "\\n", True)
        return "ok" if e.code in (None, 0) else "failed"
    except BaseException as e:
        tb = e.__traceback__
        while tb and tb.tb_frame.f_code.co_filename == __file_marker: tb = tb.tb_next
        emit("".join(traceback.format_exception(type(e), e, tb)).replace("/project/", ""), True)
        return "failed"
__file_marker = _run.__code__.co_filename
`;

/** The Python worker. It stays alive between runs, so only the first one has to load Python. */
export function pyWorker(self: any, base: string, setup: string) {
  let ready: Promise<any> | null = null;
  let known: string[] = [];
  const tried = new Set<string>(); // packages that couldn't be installed, so a rerun doesn't ask again
  self.onmessage = async (e: any) => {
    const { files, entry, input, skip, seed } = e.data;
    let printed = 0;
    let held = "";
    let error = false;
    const flush = () => { if (held) self.postMessage({ type: "out", text: held, error }); held = ""; };
    const emit = (text: string, err: boolean) => {
      const rest = text.slice(Math.max(0, skip - printed));
      printed += text.length;
      if (!rest) return;
      if (err !== error || held.length > 4000) flush();
      error = err;
      held += rest;
      if (last + 60 < Date.now()) { last = Date.now(); flush(); }
    };
    let last = Date.now();
    try {
      ready ??= (async () => {
        self.postMessage({ type: "status", text: "Loading Python (only the first time)…" });
        // Only works in a module worker. Written this way because a bundler would try to resolve a plain import() itself.
        const { loadPyodide } = await new Function("url", "return import(url)")(`${base}pyodide.mjs`);
        const py = await loadPyodide({ indexURL: base });
        py.runPython(setup);
        return py;
      })();
      const py = await ready.catch((x: any) => { ready = null; throw x; });
      py.FS.mkdirTree("/project");
      for (const p of known) if (!(p in files)) try { py.FS.unlink(`/project/${p}`); } catch { /* already gone */ }
      known = Object.keys(files);
      for (const [p, text] of Object.entries(files)) {
        if (p.includes("/")) py.FS.mkdirTree(`/project/${p.replace(/\/[^/]*$/, "")}`);
        py.FS.writeFile(`/project/${p}`, text);
      }
      const code = Object.entries(files).filter(([p]) => p.endsWith(".py")).map(([, t]) => t);
      for (const text of code) await py.loadPackagesFromImports(text, { messageCallback: (m: string) => { if (/^Loading /.test(m)) self.postMessage({ type: "status", text: `${m.slice(0, 80)}…` }); }, errorCallback: () => {} }).catch(() => {});
      // What Python here doesn't come with is installed from PyPI, if it has a version that runs in a browser.
      const own = Object.keys(files).filter((p) => p.endsWith(".py")).map((p) => p.split("/")[0].replace(/\.py$/, ""));
      const lacking: string[] = py.globals.get("_missing")(py.toPy(code), py.toPy([...own, ...own.map((x) => x.split("/")[0])])).toJs();
      const refused: string[] = [];
      if (lacking.length) {
        await py.loadPackage("micropip", { messageCallback: () => {} });
        const pip = py.pyimport("micropip");
        for (const name of lacking) {
          if (tried.has(name)) { refused.push(name); continue; }
          self.postMessage({ type: "status", text: `Installing ${name} from PyPI…` });
          try { await pip.install(name); } catch { tried.add(name); refused.push(name); }
        }
      }
      self.postMessage({ type: "status", text: "" });
      const how = py.globals.get("_run")(entry, py.toPy(input), seed, emit, (url: string) => { flush(); if (printed >= skip) self.postMessage({ type: "image", url }); });
      if (how === "failed" && refused.length) emit(`\n${refused.join(", ")}: not found on PyPI, or without a version that runs in a browser. Check the name, or open a real folder and install it there (pip install ${refused[0]}).\n`, true);
      if (how === "failed" && /^\s*(import|from)\s+(tkinter|turtle|curses|pygame)\b/m.test(files[entry] ?? "")) emit("\nThis program opens a window of its own, which the browser can't show. Open a real folder to run it on your computer.\n", true);
      flush();
      self.postMessage(how === "input" ? { type: "input", printed } : { type: "end", ok: how === "ok" });
    } catch (x: any) {
      flush();
      self.postMessage({ type: "status", text: "" });
      self.postMessage({ type: "out", text: `${/import|fetch|network|load/i.test(String(x)) && !ready ? "Python couldn't be downloaded. Check your connection and run it again." : String(x?.message ?? x)}\n`, error: true });
      self.postMessage({ type: "end", ok: false });
    }
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

// ---------------------------------------------------------------- the frame around the worker

const script = (code: string) => code.replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "<\\!--");
/** A page whose only job is to own the worker. Its origin is its own: no cookies, storage or access to DevSpace. */
export function frameDocument(id: string, worker: string, module = false): string {
  // A module worker from a blob: is refused in a frame like this one; from a data: address it works.
  return `<!doctype html><script>const id=${JSON.stringify(id)},src=${script(JSON.stringify(worker).replace(/\u2028|\u2029/g, " "))};let w;` +
    `const make=()=>{w=new Worker(${module ? '"data:text/javascript,"+encodeURIComponent(src),{type:"module"}' : 'URL.createObjectURL(new Blob([src],{type:"text/javascript"}))'});w.onmessage=e=>parent.postMessage({id,...e.data},"*");w.onerror=e=>{e.preventDefault();parent.postMessage({id,type:"out",error:true,text:(e.message||"The program stopped unexpectedly")+"\\n"},"*");parent.postMessage({id,type:"end",ok:false},"*")}};` +
    `onmessage=e=>{if(e.source!==parent)return;if(e.data.fresh||!w){w&&w.terminate();make()}w.postMessage(e.data.job)};parent.postMessage({id,type:"ready"},"*")<\/script>`;
}

type Frame = { post: (job: unknown, fresh: boolean) => void; listen: (fn: (m: { type: string; text?: string; error?: boolean; url?: string; printed?: number; ok?: boolean }) => void) => void; close: () => void };
function openFrame(worker: string, module = false): Frame {
  const id = Math.random().toString(36).slice(2);
  const el = document.createElement("iframe");
  el.setAttribute("sandbox", "allow-scripts");
  el.style.display = "none";
  let fn: Parameters<Frame["listen"]>[0] = () => {};
  let ready = false;
  let waiting: unknown = null;
  const hear = (e: MessageEvent) => {
    if (e.source !== el.contentWindow || e.data?.id !== id) return;
    if (e.data.type === "ready") {
      ready = true;
      if (waiting) el.contentWindow!.postMessage(waiting, "*");
    } else fn(e.data);
  };
  window.addEventListener("message", hear);
  el.srcdoc = frameDocument(id, worker, module);
  document.body.appendChild(el);
  return {
    post: (job, fresh) => { const m = { job, fresh }; if (ready) el.contentWindow!.postMessage(m, "*"); else waiting = m; },
    listen: (f) => { fn = f; },
    close: () => { window.removeEventListener("message", hear); el.remove(); },
  };
}

let python: Frame | null = null; // kept: loading Python takes a few seconds
export function closePython() {
  python?.close();
  python = null;
}

/** Starts a file. `files` is the whole project as it is in the editor, saved or not. */
export function startProgram(entry: string, files: Files, on: RunEvents): Program {
  const isPython = /\.pyw?$/i.test(entry);
  const input: string[] = [];
  const seed = Math.floor(Math.random() * 2 ** 31);
  let over = false;
  let skip = 0;
  let frame: Frame | null = null;
  let job: Record<string, unknown> = {};
  const end = (ok: boolean) => {
    if (over) return;
    over = true;
    if (!isPython) frame?.close();
    on.end(ok);
  };
  const go = () => frame?.post({ ...job, input, skip, seed }, !isPython); // JavaScript gets a new worker every time
  void (async () => {
    if (isPython) {
      const text = Object.fromEntries(Object.entries(files).filter(([p, t]) => p.endsWith(".py") || t.length < 2_000_000));
      job = { files: text, entry };
      frame = python ??= openFrame(`(${pyWorker.toString()})(self,${JSON.stringify(PYODIDE)},${JSON.stringify(PYTHON)})`, true);
    } else {
      job = { mods: await modules(files), entry, files };
      if (over) return;
      frame = openFrame(`(${jsWorker.toString()})(self)`);
    }
    frame.listen((m) => {
      if (over) return;
      if (m.type === "out") on.out(m.text ?? "", !!m.error);
      if (m.type === "image") on.image(m.url ?? "");
      if (m.type === "status") on.status(m.text ?? "");
      if (m.type === "input") { skip = m.printed ?? 0; on.input(); }
      if (m.type === "end") end(!!m.ok);
    });
    go();
  })().catch((e: Error) => { on.out(`${e.message}\n`, true); end(false); });
  return {
    send: (line) => { input.push(line); go(); },
    stop: () => {
      if (over) return;
      if (isPython) closePython(); // the only way to stop a loop is to end the worker
      end(false);
    },
  };
}

/** Runs a file to its end and returns what it printed, for the browser terminal and the agent. Input isn't possible there. */
export function runToEnd(entry: string, files: Files, ms: number): Promise<{ output: string; ok: boolean }> {
  return new Promise((resolve) => {
    let output = "";
    const p = startProgram(entry, files, {
      out: (t) => { if (output.length < 200_000) output += t; },
      image: () => { output += "[a picture]\n"; },
      status: () => {},
      input: () => { output += "\n(stopped: it asks for input. Use the Run button to answer it.)"; p.stop(); },
      end: (ok) => { clearTimeout(timer); resolve({ output: output.trimEnd(), ok }); },
    });
    const timer = setTimeout(() => { output += `\n(stopped: took longer than ${ms / 1000} seconds)`; p.stop(); }, ms);
  });
}
