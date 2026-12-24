import { diffLines } from "./diff";
import type { Files } from "./files";
import { compare, formatLog, formatStatus, gitAdd, gitCommit, head, NO_GIT, type Git } from "./git";

export type ShellState = { files: Files; git: Git; cwd: string };
export type ShellResult = ShellState & { out: string; ok: boolean; clear?: boolean; open?: string };

const UNAVAILABLE = ["npm", "npx", "yarn", "pnpm", "bun", "pip", "pip3", "curl", "wget", "sudo", "apt", "brew"];

export const HELP = `Browser shell. Commands:
  ls cat head tail wc grep sort uniq find tree pwd cd echo touch rm mv cp mkdir
  node <file>         run JavaScript or TypeScript (what it prints is shown here)
  python <file.py>    run Python
  git init|status|add|commit|diff|log|branch
  open <file>         open a file (HTML opens the preview)
  clear               clear the screen
Use | to pass output on, > and >> to write it to a file, and && || ; to chain commands.
npm and other programs need a real folder: Sessions › Open Folder.`;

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
type Command = { argv: string[]; redirect?: { path: string; append: boolean } };
type Pipeline = { when: ";" | "&&" | "||"; commands: Command[] };

/** Splits a line into pipelines of commands. Operators inside quotes are plain text. A string is a syntax error. */
function parse(line: string): Pipeline[] | string {
  const words: { text: string; op: boolean }[] = [];
  let word: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"' || c === "'") {
      const end = line.indexOf(c, i + 1);
      if (end < 0) return `syntax error: missing closing ${c}`;
      word = (word ?? "") + line.slice(i + 1, end);
      i = end;
      continue;
    }
    const op = /^(&&|\|\||>>|[|;>])/.exec(line.slice(i))?.[0];
    if (op || /\s/.test(c)) {
      if (word !== null) words.push({ text: word, op: false });
      word = null;
      if (op) {
        words.push({ text: op, op: true });
        i += op.length - 1;
      }
    } else word = (word ?? "") + c;
  }
  if (word !== null) words.push({ text: word, op: false });

  const out: Pipeline[] = [];
  let command: Command = { argv: [] };
  let pipeline: Pipeline = { when: ";", commands: [] };
  const endCommand = () => {
    if (!command.argv.length) return false;
    pipeline.commands.push(command);
    command = { argv: [] };
    return true;
  };
  for (let i = 0; i < words.length; i++) {
    const { text, op } = words[i];
    if (!op) command.argv.push(text);
    else if (text === ">" || text === ">>") {
      const target = words[++i];
      if (!target || target.op) return `syntax error: missing file after ${text}`;
      command.redirect = { path: target.text, append: text === ">>" };
    } else {
      if (!endCommand()) return `syntax error near ${text}`;
      if (text === "|") {
        if (!words[i + 1]) return "syntax error: missing command after |";
        continue;
      }
      out.push(pipeline);
      if (!words[i + 1] && text !== ";") return `syntax error: missing command after ${text}`;
      pipeline = { when: text as Pipeline["when"], commands: [] };
    }
  }
  if (endCommand() || pipeline.commands.length) out.push(pipeline);
  return out;
}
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

type Step = { out: string; note?: boolean; /* a remark for people, not output to pass on */ ok?: boolean; files?: Files; git?: Git; cwd?: string; clear?: boolean; open?: string };

/** `input`: what the command before a | printed. */
async function exec(argv: string[], st: ShellState, input?: string): Promise<Step> {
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
      if (!rest.length) return input !== undefined ? { out: input } : { out: "cat: missing file", ok: false };
      const parts: string[] = [];
      for (const p of rest) {
        if (read(p) === undefined) return missing(p);
        parts.push(read(p));
      }
      return { out: parts.map((t) => t.replace(/\n$/, "")).join("\n") };
    }
    case "head":
    case "tail": {
      const at = args.indexOf("-n");
      const n = Number(at >= 0 ? args[at + 1] : /^-(\d+)$/.exec(args[0] ?? "")?.[1]) || 10;
      const file = args.filter((a, i) => !a.startsWith("-") && (at < 0 || i !== at + 1)).pop();
      const text = file === undefined ? input : read(file);
      if (text === undefined) return missing(file ?? "");
      const lines = text.replace(/\n$/, "").split("\n");
      return { out: (cmd === "head" ? lines.slice(0, n) : lines.slice(-n)).join("\n") };
    }
    case "wc": {
      const file = rest[0] ?? "";
      const text = file ? read(file) : input;
      if (text === undefined) return missing(file);
      if (f.includes("l")) return { out: String(text ? text.replace(/\n$/, "").split("\n").length : 0) };
      return { out: `${text.split("\n").length} lines ${text.split(/\s+/).filter(Boolean).length} words ${text.length} chars ${file}` };
    }
    case "sort":
    case "uniq": {
      const text = rest[0] ? read(rest[0]) : input;
      if (text === undefined) return missing(rest[0] ?? "");
      const lines = text.replace(/\n$/, "").split("\n");
      if (cmd === "uniq") return { out: lines.filter((l, i) => l !== lines[i - 1]).join("\n") };
      lines.sort(f.includes("n") ? (a, b) => (parseFloat(a) || 0) - (parseFloat(b) || 0) : undefined);
      return { out: (f.includes("r") ? lines.reverse() : lines).join("\n") };
    }
    case "touch": {
      const next = { ...files };
      for (const p of rest) if (!(at(p) in next)) next[at(p)] = "";
      return { out: "", files: next };
    }
    case "mkdir": {
      if (!rest.length) return { out: "mkdir: missing folder name", ok: false };
      const next = { ...files };
      for (const p of rest) {
        const path = at(p);
        if (path in files || isDir(files, path)) {
          if (f.includes("p") && !(path in files)) continue;
          return { out: `mkdir: ${p}: File exists`, ok: false };
        }
        next[`${path}/.gitkeep`] = ""; // browser sessions only store files, so an empty folder holds this one
      }
      return { out: "", files: next };
    }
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
      const source = at(from);
      const folder = read(from) === undefined && isDir(files, source);
      if (read(from) === undefined && !folder) return missing(from);
      if (folder && cmd === "cp" && !/r/i.test(f)) return { out: `cp: ${from} is a folder (use cp -r)`, ok: false };
      // Into an existing folder it keeps its name; otherwise the destination is the new name.
      const target = isDir(files, at(to)) ? resolve(at(to), source.split("/").pop()!) : at(to);
      if (target === source) return { out: "" };
      if (folder && target.startsWith(`${source}/`)) return { out: `${cmd}: ${from} can't go inside itself`, ok: false };
      const next = { ...files };
      for (const p of folder ? under(files, source) : [source]) {
        next[target + p.slice(source.length)] = files[p];
        if (cmd === "mv") delete next[p];
      }
      return { out: "", files: next };
    }
    case "grep": {
      const [pattern, ...targets] = rest;
      if (!pattern) return { out: "grep: missing pattern", ok: false };
      const needle = f.includes("i") ? pattern.toLowerCase() : pattern;
      if (!targets.length && input !== undefined) {
        const hits = input.split("\n").filter((l) => (f.includes("i") ? l.toLowerCase() : l).includes(needle) !== f.includes("v"));
        return hits.length ? { out: hits.join("\n") } : { out: "(no matches)", note: true };
      }
      const paths = targets.length ? targets.flatMap((t) => (files[at(t)] !== undefined ? [at(t)] : under(files, at(t)))) : under(files, cwd);
      const hits: string[] = [];
      for (const p of paths) {
        (files[p] ?? "").split("\n").forEach((line, i) => {
          if ((f.includes("i") ? line.toLowerCase() : line).includes(needle)) hits.push(`${p}:${i + 1}: ${line.trim()}`);
        });
      }
      return hits.length ? { out: hits.join("\n") } : { out: "(no matches)", note: true };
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
    case "node": case "python": case "python3": {
      const path = at(rest[0] ?? "");
      if (files[path] === undefined) return missing(rest[0] ?? "");
      const python = cmd !== "node";
      if (python ? !/\.pyw?$/i.test(path) : !/\.(m|c)?(j|t)sx?$/i.test(path)) return { out: `${cmd}: ${rest[0]} is not a ${python ? "Python" : "JavaScript or TypeScript"} file`, ok: false };
      const { runToEnd } = await import("./code/run-browser");
      const run = await runToEnd(path, files, python ? 60_000 : 10_000); // the first Python run also downloads Python
      return { out: run.output || "(no output)", ok: run.ok };
    }
    case "git": return git(rest, args, st);
    default:
      if (UNAVAILABLE.includes(cmd)) return { out: `${cmd}: this session lives in the browser, where only JavaScript (node) and Python run. To use ${cmd}, open a real folder: Sessions › Open Folder.`, ok: false };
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
const READ_ONLY = new Set(["ls", "cat", "head", "tail", "wc", "grep", "sort", "uniq", "find", "tree", "pwd", "cd", "echo", "help", "date", "whoami", "clear", "open", "node", "python", "python3", ...UNAVAILABLE]);
const READ_ONLY_GIT = new Set(["status", "log", "diff", "branch"]);

/** True when every command in the line only reads the workspace (no writes, deletes, redirects or git changes). */
export function isReadOnly(line: string): boolean {
  const pipelines = parse(line);
  if (typeof pipelines === "string") return false;
  return pipelines.every((p) => p.commands.every(({ argv, redirect }) => {
    if (redirect) return false;
    const [cmd, ...args] = argv;
    if (cmd === "git") return READ_ONLY_GIT.has(flags(args).rest[0] ?? "");
    return READ_ONLY.has(cmd);
  }));
}

/** Runs one command line (pipes, redirects, && || and ;) against the workspace state. */
export async function runShell(line: string, start: ShellState): Promise<ShellResult> {
  const pipelines = parse(line);
  if (typeof pipelines === "string") return { ...start, out: pipelines, ok: false };
  let st = start;
  const out: string[] = [];
  let ok = true;
  let clear = false;
  let open: string | undefined;

  for (const { when, commands } of pipelines) {
    if ((when === "&&" && !ok) || (when === "||" && ok)) continue;
    let input: string | undefined;
    for (const [i, { argv, redirect }] of commands.entries()) {
      const step = await exec(argv, st, input);
      st = { files: step.files ?? st.files, git: step.git ?? st.git, cwd: step.cwd ?? st.cwd };
      ok = step.ok !== false;
      if (step.clear) clear = true;
      if (step.open) open = step.open;
      const passed = step.note ? "" : step.out;
      if (redirect && ok) {
        const path = resolve(st.cwd, redirect.path);
        st = { ...st, files: { ...st.files, [path]: (redirect.append ? (st.files[path] ?? "") : "") + (passed ? `${passed}\n` : "") } };
        input = "";
      } else if (!ok || i === commands.length - 1) {
        if (step.out) out.push(step.out);
        if (!ok) break;
      } else input = passed;
    }
  }
  return { ...st, out: out.join("\n"), ok, clear, open };
}
