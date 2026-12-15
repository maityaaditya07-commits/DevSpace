import { diffLines } from "./diff";
import type { Files } from "./files";
import { compare, formatLog, formatStatus, gitAdd, gitCommit, head, NO_GIT, type Git } from "./git";

export type ShellState = { files: Files; git: Git; cwd: string };
export type ShellResult = ShellState & { out: string; ok: boolean; clear?: boolean; open?: string };

const UNAVAILABLE = ["npm", "npx", "yarn", "pnpm", "bun", "pip", "pip3", "python", "python3", "curl", "wget", "sudo", "apt", "brew"];

export const HELP = `Browser shell. Commands:
  ls cat head tail wc grep find tree pwd cd echo touch rm mv cp mkdir
  node <file.js>      run JavaScript in a sandbox (console output shown here)
  git init|status|add|commit|diff|log|branch
  open <file>         open a file (HTML opens the preview)
  clear               clear the screen
Use > and >> to write output to a file, and && to chain commands.
Real npm/python are not available in the browser.`;

const resolve = (cwd: string, path: string) => {
  const parts = (path.startsWith("/") ? [] : cwd.split("/").filter(Boolean)).concat(path.split("/"));
  const out: string[] = [];
  for (const p of parts) {
    if (!p || p === ".") continue;
    if (p === "..") out.pop();
    else out.push(p);
  }
  return out.join("/");
};
const isDir = (files: Files, path: string) => path === "" || Object.keys(files).some((f) => f.startsWith(path + "/"));
const under = (files: Files, dir: string) => Object.keys(files).filter((f) => !dir || f.startsWith(dir + "/"));
const tokenize = (cmd: string) => [...cmd.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
const flags = (args: string[]) => ({ flags: args.filter((a) => /^-\w+$/.test(a)).join(""), rest: args.filter((a) => !/^-\w+$/.test(a)) });
const glob = (pattern: string) => new RegExp("^" + pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$");

// Small stand-ins for Node globals, so plain test scripts (assert, process.exit) work in the sandbox.
const PRELUDE =
  'let failed=false;' +
  'const process={argv:["node"],env:{},exitCode:0,exit(c){throw{__exit:c===undefined?process.exitCode:c}},stdout:{write:s=>send("log",String(s).replace(/\\n$/,""))}};' +
  'const fail=m=>{const e=new Error(m);e.name="AssertionError";throw e};' +
  'const same=(a,b)=>{try{return JSON.stringify(a)===JSON.stringify(b)}catch(e){return false}};' +
  'const assert=(v,m)=>{if(!v)fail(m||"Expected a truthy value, got "+fmt([v]))};' +
  'assert.ok=assert;' +
  'assert.equal=(a,b,m)=>{if(a!=b)fail(m||"Expected "+fmt([b])+", got "+fmt([a]))};' +
  'assert.strictEqual=(a,b,m)=>{if(!Object.is(a,b))fail(m||"Expected "+fmt([b])+", got "+fmt([a]))};' +
  'assert.notStrictEqual=assert.notEqual=(a,b,m)=>{if(Object.is(a,b))fail(m||"Expected values to differ: "+fmt([a]))};' +
  'assert.deepStrictEqual=assert.deepEqual=(a,b,m)=>{if(!same(a,b))fail(m||"Expected "+fmt([b])+", got "+fmt([a]))};' +
  'assert.throws=(f,m)=>{try{f()}catch(e){return}fail(typeof m==="string"?m:"Expected the function to throw")};' +
  'assert.strict=assert;' +
  'const require=n=>{if(/^(node:)?assert(\\/strict)?$/.test(n))return assert;throw new Error("require(\\""+n+"\\") is not available in the browser sandbox (only assert is)")};';

/** The sandbox page that runs `code` and reports back to its parent window under `id`. */
export function sandboxDocument(id: string, code: string): string {
  const source = JSON.stringify(code).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  return (
    `<script>const id=${JSON.stringify(id)};const send=(type,text)=>parent.postMessage({id,type,text},"*");` +
    `const fmt=a=>a.map(x=>typeof x==="string"?x:(()=>{try{return JSON.stringify(x)}catch(e){return String(x)}})()).join(" ");` +
    `for(const k of ["log","info","warn","error"])console[k]=(...a)=>send("log",(k==="log"||k==="info"?"":k+": ")+fmt(a));` +
    PRELUDE +
    `window.addEventListener("unhandledrejection",e=>{failed=true;send("log","error: "+((e.reason&&e.reason.message)||e.reason))});` +
    `(async()=>{try{const AF=Object.getPrototypeOf(async function(){}).constructor;await new AF(${source})()}` +
    `catch(e){if(e&&e.__exit!==undefined){if(e.__exit)failed=true}else{failed=true;send("log","error: "+(e&&e.name&&e.name!=="Error"?e.name+": ":"")+((e&&e.message)||e))}}` +
    `if(process.exitCode)failed=true;send("done",failed)})();<\/script>`
  );
}

export type JsRun = { output: string; failed: boolean; timedOut: boolean };

/** Runs JavaScript inside a sandboxed iframe (no access to this app's storage or origin). Reports output and whether it failed. */
export function runJsResult(code: string, ms = 5000): Promise<JsRun> {
  return new Promise((resolveRun) => {
    const id = Math.random().toString(36).slice(2);
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    frame.style.display = "none";
    let out = "";
    const finish = (failed: boolean, timedOut = false) => {
      window.removeEventListener("message", onMessage);
      clearTimeout(timer);
      frame.remove();
      resolveRun({ output: (out + (timedOut ? `\n(stopped: took longer than ${ms / 1000} seconds)` : "")).trimEnd(), failed: failed || timedOut, timedOut });
    };
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frame.contentWindow || e.data?.id !== id) return;
      if (e.data.type === "log") out += e.data.text + "\n";
      if (e.data.type === "done") finish(e.data.text === true);
    };
    const timer = setTimeout(() => finish(true, true), ms);
    window.addEventListener("message", onMessage);
    frame.srcdoc = sandboxDocument(id, code);
    document.body.appendChild(frame);
  });
}

/** Console output only (kept for callers that only show output). */
export const runJs = async (code: string, ms = 5000) => (await runJsResult(code, ms)).output;

/** Syntax check without running anything: compiles the code inside the sandbox. null when it parses. */
export async function checkSyntax(code: string): Promise<string | null> {
  const r = await runJsResult(`try{new Function(${JSON.stringify(code)})}catch(e){console.log(e.name+": "+e.message);process.exitCode=1}`, 3000);
  return r.failed ? r.output || "Could not check the syntax." : null;
}

type Step = { out: string; ok?: boolean; files?: Files; git?: Git; cwd?: string; clear?: boolean; open?: string };

async function exec(argv: string[], st: ShellState): Promise<Step> {
  const [cmd, ...args] = argv;
  const { files, cwd } = st;
  const { flags: f, rest } = flags(args);
  const at = (p: string) => resolve(cwd, p);
  const read = (p: string) => files[at(p)];
  const missing = (p: string): Step => ({ out: `${cmd}: ${p}: No such file or directory`, ok: false });

  switch (cmd) {
    case "pwd": return { out: "/" + cwd };
    case "clear": return { out: "", clear: true };
    case "help": return { out: HELP };
    case "date": return { out: new Date().toString() };
    case "whoami": return { out: "devspace" };
    case "echo": return { out: args.join(" ") };
    case "cd": {
      const target = at(rest[0] ?? "");
      return isDir(files, target) ? { out: "", cwd: target } : missing(rest[0] ?? "");
    }
    case "ls": {
      const dir = at(rest[0] ?? "");
      if (!isDir(files, dir)) return missing(rest[0] ?? "");
      const names = new Set<string>();
      for (const p of under(files, dir)) {
        const rel = dir ? p.slice(dir.length + 1) : p;
        const slash = rel.indexOf("/");
        names.add(slash === -1 ? rel : rel.slice(0, slash) + "/");
      }
      return { out: [...names].filter((n) => f.includes("a") || !n.startsWith(".")).sort().join("\n") };
    }
    case "cat": {
      if (!rest.length) return { out: "cat: missing file", ok: false };
      const parts: string[] = [];
      for (const p of rest) {
        if (read(p) === undefined) return missing(p);
        parts.push(read(p));
      }
      return { out: parts.join("\n") };
    }
    case "head":
    case "tail": {
      const n = Number(args[args.indexOf("-n") + 1]) || 10;
      const file = rest.filter((r) => r !== String(n)).pop() ?? "";
      if (read(file) === undefined) return missing(file);
      const lines = read(file).split("\n");
      return { out: (cmd === "head" ? lines.slice(0, n) : lines.slice(-n)).join("\n") };
    }
    case "wc": {
      const file = rest[0] ?? "";
      if (read(file) === undefined) return missing(file);
      const text = read(file);
      return { out: `${text.split("\n").length} lines ${text.split(/\s+/).filter(Boolean).length} words ${text.length} chars ${file}` };
    }
    case "touch": {
      const next = { ...files };
      for (const p of rest) if (!(at(p) in next)) next[at(p)] = "";
      return { out: "", files: next };
    }
    case "mkdir": return { out: "(folders appear automatically when a file is written inside them)" };
    case "rm": {
      const next = { ...files };
      for (const p of rest) {
        const path = at(p);
        if (path in next) delete next[path];
        else if (f.includes("r") && isDir(files, path)) under(files, path).forEach((k) => delete next[k]);
        else return missing(p);
      }
      return { out: "", files: next };
    }
    case "mv":
    case "cp": {
      const [from, to] = rest;
      if (!from || !to) return { out: `${cmd}: need a source and a destination`, ok: false };
      if (read(from) === undefined) return missing(from);
      const next = { ...files, [at(to)]: read(from) };
      if (cmd === "mv") delete next[at(from)];
      return { out: "", files: next };
    }
    case "grep": {
      const [pattern, ...targets] = rest;
      if (!pattern) return { out: "grep: missing pattern", ok: false };
      const needle = f.includes("i") ? pattern.toLowerCase() : pattern;
      const paths = targets.length ? targets.flatMap((t) => (files[at(t)] !== undefined ? [at(t)] : under(files, at(t)))) : under(files, cwd);
      const hits: string[] = [];
      for (const p of paths) {
        (files[p] ?? "").split("\n").forEach((line, i) => {
          if ((f.includes("i") ? line.toLowerCase() : line).includes(needle)) hits.push(`${p}:${i + 1}: ${line.trim()}`);
        });
      }
      return { out: hits.join("\n") || "(no matches)" };
    }
    case "find": {
      const name = args[args.indexOf("-name") + 1];
      const dir = at(args[0] && !args[0].startsWith("-") ? args[0] : "");
      const re = name ? glob(name) : null;
      return { out: under(files, dir).filter((p) => !re || re.test(p.split("/").pop()!)).sort().join("\n") || "(nothing found)" };
    }
    case "tree": {
      const lines: string[] = [];
      const paths = under(files, cwd).map((p) => (cwd ? p.slice(cwd.length + 1) : p)).sort();
      const seen = new Set<string>();
      for (const p of paths) {
        const parts = p.split("/");
        parts.forEach((part, i) => {
          const key = parts.slice(0, i + 1).join("/");
          if (!seen.has(key)) {
            seen.add(key);
            lines.push("  ".repeat(i) + (i < parts.length - 1 ? part + "/" : part));
          }
        });
      }
      return { out: lines.join("\n") || "(empty)" };
    }
    case "open": {
      const path = at(rest[0] ?? "");
      return files[path] === undefined ? missing(rest[0] ?? "") : { out: `opening ${path}`, open: path };
    }
    case "node": {
      const path = at(rest[0] ?? "");
      if (files[path] === undefined) return missing(rest[0] ?? "");
      const run = await runJsResult(files[path]);
      return { out: run.output || "(no output)", ok: !run.failed };
    }
    case "git": return git(rest, args, st);
    default:
      if (UNAVAILABLE.includes(cmd)) return { out: `${cmd}: not available in the browser sandbox. You can run JavaScript with node <file.js>.`, ok: false };
      return { out: `${cmd}: command not found (try help)`, ok: false };
  }
}

function git(rest: string[], args: string[], st: ShellState): Step {
  const [sub] = rest;
  const { files, git: g } = st;
  if (sub === "init") return g.init ? { out: "Reinitialized existing repository" } : { out: "Initialized empty repository on branch main", git: { ...NO_GIT, init: true } };
  if (!g.init) return { out: "fatal: not a git repository (run git init)", ok: false };
  switch (sub) {
    case "status": return { out: formatStatus(g, files) };
    case "log": return { out: formatLog(g) };
    case "branch": return { out: `* ${g.branch}` };
    case "add": return { out: "", git: gitAdd(g, files) };
    case "diff": {
      const base = g.index ?? head(g);
      const changes = compare(base, files);
      if (!changes.length) return { out: "(no changes)" };
      return {
        out: changes.map((c) => `--- ${c.path} (${c.status})\n` + diffLines(base[c.path] ?? "", files[c.path] ?? "").filter((l) => l.t !== " ").map((l) => `${l.t}${l.text}`).join("\n")).join("\n\n"),
      };
    }
    case "commit": {
      const m = args.indexOf("-m");
      const message = m >= 0 ? args[m + 1] : "";
      if (!message) return { out: "Aborting commit: use git commit -m \"message\"", ok: false };
      const result = gitCommit(g, files, message, args.includes("-a"));
      return { out: result.out, git: result.git, ok: result.git !== g };
    }
    default: return { out: `git ${sub ?? ""}: not supported here (init, status, add, commit, diff, log, branch)`, ok: false };
  }
}

// Allow-list of commands that never change files or git state. Keep it in step with exec() when adding commands.
const READ_ONLY = new Set(["ls", "cat", "head", "tail", "wc", "grep", "find", "tree", "pwd", "cd", "echo", "help", "date", "whoami", "clear", "open", "node", ...UNAVAILABLE]);
const READ_ONLY_GIT = new Set(["status", "log", "diff", "branch"]);

/** True when every command in the line only reads the workspace (no writes, deletes, redirects or git changes). */
export function isReadOnly(line: string): boolean {
  return line.split("&&").every((part) => {
    const argv = tokenize(part.trim());
    if (!argv.length) return true;
    if (argv.includes(">") || argv.includes(">>")) return false;
    const [cmd, ...args] = argv;
    if (cmd === "git") return READ_ONLY_GIT.has(flags(args).rest[0] ?? "");
    return READ_ONLY.has(cmd);
  });
}

/** Runs one command line (with && chains and > / >> redirects) against the workspace state. */
export async function runShell(line: string, start: ShellState): Promise<ShellResult> {
  let st = start;
  let out = "";
  let ok = true;
  let clear = false;
  let open: string | undefined;

  for (const part of line.split("&&")) {
    let argv = tokenize(part.trim());
    if (!argv.length) continue;
    let redirect: { path: string; append: boolean } | null = null;
    const r = argv.findIndex((a) => a === ">" || a === ">>");
    if (r >= 0) {
      if (!argv[r + 1]) return { ...st, out: "syntax error: missing file after >", ok: false };
      redirect = { path: resolve(st.cwd, argv[r + 1]), append: argv[r] === ">>" };
      argv = argv.slice(0, r);
    }
    const step = await exec(argv, st);
    st = { files: step.files ?? st.files, git: step.git ?? st.git, cwd: step.cwd ?? st.cwd };
    if (step.clear) clear = true;
    if (step.open) open = step.open;
    if (redirect) {
      const prev = redirect.append ? (st.files[redirect.path] ?? "") : "";
      st = { ...st, files: { ...st.files, [redirect.path]: prev + step.out + "\n" } };
    } else if (step.out) {
      out += (out ? "\n" : "") + step.out;
    }
    if (step.ok === false) {
      ok = false;
      break;
    }
  }
  return { ...st, out, ok, clear, open };
}
