// Real terminal sessions for the local service. Each command runs as its own process group in the session's folder,
// through a PTY when one is available (interactive programs, colours) and plain pipes otherwise. Output streams to
// subscribers; exit codes, the final working directory and a command history are kept.
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { FsError, isInside } from "./paths.ts";
import type { Actor } from "./protocol.ts";

export type ProcStatus = "running" | "done" | "failed" | "killed" | "timeout";
export type ProcInfo = {
  id: string;
  command: string;
  cwd: string; // relative to the root ("" = root); absolute when the user cd'd outside it
  actor: Actor;
  status: ProcStatus;
  code: number | null;
  signal: string | null;
  pty: boolean;
  startedAt: number;
  endedAt?: number;
};
export type TermEvent =
  | { seq: number; type: "start"; proc: ProcInfo }
  | { seq: number; type: "output"; proc: string; data: string }
  | { seq: number; type: "exit"; proc: ProcInfo; cwd: string };
export type SessionInfo = { id: string; rootId: string; name: string; kind: "user" | "agent"; cwd: string; running: ProcInfo | null; pty: boolean };
export type HistoryItem = { command: string; cwd: string; at: number; status: ProcStatus; code: number | null; actor: Actor };
export type RunResult = { proc: ProcInfo; output: string; truncated: boolean; durationMs: number; cwd: string };

type Root = { id: string; path: string };
type Session = {
  id: string;
  root: Root;
  name: string;
  kind: "user" | "agent";
  cwd: string; // absolute
  child: ChildProcess | null;
  running: ProcInfo | null;
  sentSignal: string | null;
  events: TermEvent[];
  chars: number;
  listeners: Set<(e: TermEvent) => void>;
  size: { cols: number; rows: number };
};

export type TerminalOptions = {
  shell?: string;
  /** PTY relay (local/pty_relay.py). null: pipes only. */
  pty?: { python: string; script: string } | null;
  path?: string; // PATH as the user's login shell sets it
  env?: (rootId: string) => Record<string, string>; // per-folder variables set by the user
  historyDir?: string | null;
  /** A command prefix that isolates a folder's processes (sandboxes), or null. */
  wrap?: (rootId: string) => string[] | null;
  maxRunning?: number;
  bufferChars?: number;
};

const MARK = "\x1b]7337;"; // printed by the wrapper after each command: exit status and final directory
const HISTORY_MAX = 500;
const KILL_GRACE = 3000;

export const SECRET_NAME = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASS|CREDENTIAL|AUTH|PRIVATE|SESSION|COOKIE)/i;

/** Replaces secret values in text the model will read. */
export function redact(text: string, secrets: [string, string][]): string {
  let out = text;
  for (const [name, value] of secrets.sort((a, b) => b[1].length - a[1].length)) {
    if (value.length >= 4) out = out.split(value).join(`[redacted:${name}]`);
  }
  return out;
}

export class Terminals {
  private sessions = new Map<string, Session>();
  private history = new Map<string, HistoryItem[]>();
  private seq = 0;
  private o: Required<Omit<TerminalOptions, "pty" | "path" | "historyDir" | "wrap">> & Pick<TerminalOptions, "pty" | "path" | "historyDir" | "wrap">;
  readonly windows = process.platform === "win32";

  constructor(o: TerminalOptions = {}) {
    this.o = {
      shell: o.shell ?? pickShell(),
      pty: o.pty ?? null,
      path: o.path,
      env: o.env ?? (() => ({})),
      historyDir: o.historyDir ?? null,
      wrap: o.wrap,
      maxRunning: o.maxRunning ?? 8,
      bufferChars: o.bufferChars ?? 1_000_000,
    };
  }

  get ptyAvailable() {
    return !!this.o.pty;
  }

  create(root: Root, name: string, kind: "user" | "agent" = "user"): SessionInfo {
    const s: Session = { id: randomUUID(), root, name, kind, cwd: root.path, child: null, running: null, sentSignal: null, events: [], chars: 0, listeners: new Set(), size: { cols: 100, rows: 30 } };
    this.sessions.set(s.id, s);
    return this.info(s);
  }

  /** The folder's agent session, created on first use. Its output is visible to the user like any other. */
  agentSession(root: Root): SessionInfo {
    const s = [...this.sessions.values()].find((x) => x.root.id === root.id && x.kind === "agent");
    return s ? this.info(s) : this.create(root, "Agent", "agent");
  }

  list(rootId: string): SessionInfo[] {
    return [...this.sessions.values()].filter((s) => s.root.id === rootId).map((s) => this.info(s));
  }

  get(id: string): Session {
    const s = this.sessions.get(id);
    if (!s) throw new FsError("unknown_session", "That terminal is closed.", 404);
    return s;
  }

  close(id: string) {
    const s = this.get(id);
    this.kill(s, "SIGKILL");
    this.sessions.delete(id);
  }

  closeRoot(rootId: string) {
    for (const s of [...this.sessions.values()]) if (s.root.id === rootId) this.close(s.id);
  }

  shutdown() {
    for (const s of this.sessions.values()) this.kill(s, "SIGKILL");
  }

  running(): number {
    return [...this.sessions.values()].filter((s) => s.running).length;
  }

  /**
   * Starts a command. interactive: stdin stays open (and a PTY is used when available).
   * timeoutMs: stop it after this long. capture: keep up to this many characters of output for the result.
   */
  run(sessionId: string, command: string, opts: { actor: Actor; interactive?: boolean; timeoutMs?: number; capture?: number; cwd?: string; extraEnv?: Record<string, string>; prelude?: string }): { proc: ProcInfo; done: Promise<RunResult> } {
    const s = this.get(sessionId);
    if (!command.trim()) throw new FsError("bad_request", "Type a command.");
    if (s.running) throw new FsError("busy", "A command is still running in this terminal. Stop it or open another terminal.", 409);
    if (this.running() >= this.o.maxRunning) throw new FsError("limit", `${this.o.maxRunning} commands are already running. Stop one first.`, 429);
    const cwd = opts.cwd ?? s.cwd;
    const usePty = !!(this.o.pty && opts.interactive && !this.windows);
    const env: Record<string, string> = {
      ...(process.env as Record<string, string>),
      ...(this.o.path ? { PATH: this.o.path } : {}),
      ...this.o.env(s.root.id),
      TERM: usePty ? "xterm-256color" : "dumb",
      COLUMNS: String(s.size.cols),
      LINES: String(s.size.rows),
      ...(opts.actor === "agent" ? { CI: "1", NO_COLOR: "1", FORCE_COLOR: "0", GIT_TERMINAL_PROMPT: "0", GIT_PAGER: "cat", PAGER: "cat" } : {}),
      ...opts.extraEnv,
    };
    const wrapped = this.windows ? command : `${opts.prelude ?? ""}${command}\n__ds=$?; printf '\\033]7337;%s;%s\\007' "$__ds" "$PWD"; exit $__ds`;
    const isolate = this.o.wrap?.(s.root.id) ?? [];
    const shellArgs = this.windows ? ["/d", "/s", "/c", wrapped] : ["-c", wrapped];
    const processEnv = env as NodeJS.ProcessEnv;
    const child: ChildProcess = usePty
      ? spawn(this.o.pty!.python, ["-I", this.o.pty!.script, String(s.size.cols), String(s.size.rows), ...isolate, this.o.shell, ...shellArgs], { cwd, env: processEnv, detached: true, stdio: ["pipe", "pipe", "pipe", "pipe"] })
      : isolate.length
        ? spawn(isolate[0], [...isolate.slice(1), this.o.shell, ...shellArgs], { cwd, env: processEnv, detached: true, stdio: [opts.interactive ? "pipe" : "ignore", "pipe", "pipe"] })
        : spawn(this.o.shell, shellArgs, { cwd, env: processEnv, detached: !this.windows, stdio: [opts.interactive ? "pipe" : "ignore", "pipe", "pipe"], windowsHide: true });

    const proc: ProcInfo = { id: randomUUID(), command, cwd: this.rel(s, cwd), actor: opts.actor, status: "running", code: null, signal: null, pty: usePty, startedAt: Date.now() };
    s.child = child;
    s.running = proc;
    s.sentSignal = null;
    this.emit(s, { seq: 0, type: "start", proc: { ...proc } });

    const limit = opts.capture ?? 0;
    let head = "";
    let tail = "";
    let dropped = 0;
    const capture = (text: string) => {
      if (!limit) return;
      const headMax = Math.floor(limit / 4);
      if (head.length < headMax) {
        const take = text.slice(0, headMax - head.length);
        head += take;
        text = text.slice(take.length);
      }
      tail += text;
      if (tail.length > limit - headMax) {
        dropped += tail.length - (limit - headMax);
        tail = tail.slice(tail.length - (limit - headMax));
      }
    };

    let marker: { code: number; cwd: string } | null = null;
    let carry = "";
    const take = (raw: string) => {
      let text = carry + raw;
      carry = "";
      const at = text.indexOf(MARK);
      if (at !== -1) {
        const end = text.indexOf("\x07", at);
        if (end === -1) {
          carry = text.slice(at);
          text = text.slice(0, at);
        } else {
          const [code, ...dir] = text.slice(at + MARK.length, end).split(";");
          marker = { code: Number(code), cwd: dir.join(";") };
          text = text.slice(0, at) + text.slice(end + 1);
        }
      } else {
        // keep a possible start of the marker for the next chunk
        const partial = text.lastIndexOf("\x1b");
        if (partial !== -1 && MARK.startsWith(text.slice(partial))) {
          carry = text.slice(partial);
          text = text.slice(0, partial);
        }
      }
      if (!text) return;
      capture(text);
      this.emit(s, { seq: 0, type: "output", proc: proc.id, data: text });
    };
    const out = new StringDecoder("utf8");
    const err = new StringDecoder("utf8");
    child.stdout?.on("data", (d: Buffer) => take(out.write(d)));
    child.stderr?.on("data", (d: Buffer) => take(err.write(d)));
    child.stdin?.on("error", () => {});

    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    if (opts.timeoutMs) {
      timer = setTimeout(() => {
        timedOut = true;
        this.kill(s, "SIGTERM");
      }, opts.timeoutMs);
    }

    const done = new Promise<RunResult>((resolve) => {
      let settled = false;
      const finish = (code: number | null, signal: NodeJS.Signals | null, error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (carry) take("");
        const rest = out.end() + err.end();
        if (rest) take(rest);
        if (error) take(`\n${error.message}\n`);
        const m = marker as { code: number; cwd: string } | null;
        proc.code = m ? m.code : code;
        proc.signal = signal;
        proc.endedAt = Date.now();
        proc.status = timedOut ? "timeout" : s.sentSignal && proc.code !== 0 ? "killed" : signal ? "killed" : proc.code === 0 ? "done" : "failed";
        if (m?.cwd && s.kind === "user") s.cwd = m.cwd; // the user's terminal follows cd; the agent's never leaves its folder
        s.child = null;
        s.running = null;
        this.emit(s, { seq: 0, type: "exit", proc: { ...proc }, cwd: this.rel(s, s.cwd) });
        this.remember(s.root.id, { command, cwd: proc.cwd, at: proc.startedAt, status: proc.status, code: proc.code, actor: opts.actor });
        resolve({ proc: { ...proc }, output: dropped ? `${head}\n…(${dropped} characters of output omitted)…\n${tail}` : head + tail, truncated: dropped > 0, durationMs: proc.endedAt - proc.startedAt, cwd: this.rel(s, s.cwd) });
      };
      child.on("error", (e) => finish(null, null, e));
      child.on("close", (code, signal) => finish(code, signal));
    });
    return { proc: { ...proc }, done };
  }

  /** Sends text to the running program (typed input, or Ctrl+C as "\x03" in a PTY). */
  input(sessionId: string, data: string) {
    const s = this.get(sessionId);
    if (!s.child?.stdin || s.child.stdin.destroyed) throw new FsError("not_running", "Nothing is running that reads input.", 409);
    s.child.stdin.write(data);
  }

  resize(sessionId: string, cols: number, rows: number) {
    const s = this.get(sessionId);
    s.size = { cols: clamp(cols, 20, 500), rows: clamp(rows, 5, 200) };
    const ctl = s.child?.stdio[3] as NodeJS.WritableStream | null | undefined;
    if (s.running?.pty && ctl) ctl.write(`${s.size.cols} ${s.size.rows}\n`);
  }

  /** Ctrl+C (SIGINT), stop (SIGTERM, then SIGKILL if it doesn't exit) or kill (SIGKILL). */
  signal(sessionId: string, sig: "SIGINT" | "SIGTERM" | "SIGKILL") {
    const s = this.get(sessionId);
    if (!s.child) throw new FsError("not_running", "Nothing is running.", 409);
    if (sig === "SIGINT" && s.running?.pty) s.child.stdin?.write("\x03");
    else this.kill(s, sig);
  }

  subscribe(sessionId: string, fn: (e: TermEvent) => void) {
    const s = this.get(sessionId);
    s.listeners.add(fn);
    return () => void s.listeners.delete(fn);
  }

  since(sessionId: string, seq: number): TermEvent[] {
    return this.get(sessionId).events.filter((e) => e.seq > seq);
  }

  async historyFor(rootId: string): Promise<HistoryItem[]> {
    if (!this.history.has(rootId)) {
      let saved: HistoryItem[] = [];
      if (this.o.historyDir) saved = JSON.parse(await fs.readFile(path.join(this.o.historyDir, `${rootId}.json`), "utf8").catch(() => "[]")) as HistoryItem[];
      this.history.set(rootId, Array.isArray(saved) ? saved : []);
    }
    return this.history.get(rootId)!;
  }

  info(s: Session): SessionInfo {
    return { id: s.id, rootId: s.root.id, name: s.name, kind: s.kind, cwd: this.rel(s, s.cwd), running: s.running ? { ...s.running } : null, pty: !!this.o.pty && !this.windows };
  }

  private rel(s: Session, abs: string) {
    return isInside(s.root.path, abs) ? path.relative(s.root.path, abs).split(path.sep).join("/") : abs;
  }

  private kill(s: Session, sig: NodeJS.Signals) {
    const child = s.child;
    if (!child?.pid) return;
    s.sentSignal = sig;
    const send = (signal: NodeJS.Signals) => {
      try {
        if (this.windows) spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
        else process.kill(-child.pid!, signal); // the whole process group: npm and the node it started
      } catch {
        try { child.kill(signal); } catch { /* already gone */ }
      }
    };
    send(sig);
    if (sig !== "SIGKILL") setTimeout(() => { if (s.child === child) send("SIGKILL"); }, KILL_GRACE).unref();
  }

  private emit(s: Session, e: TermEvent) {
    e.seq = ++this.seq;
    s.events.push(e);
    if (e.type === "output") s.chars += e.data.length;
    while (s.chars > this.o.bufferChars && s.events.length > 1) {
      const old = s.events.shift()!;
      if (old.type === "output") s.chars -= old.data.length;
    }
    s.listeners.forEach((fn) => fn(e));
  }

  private remember(rootId: string, item: HistoryItem) {
    void this.historyFor(rootId).then(async (list) => {
      list.push(item);
      if (list.length > HISTORY_MAX) list.splice(0, list.length - HISTORY_MAX);
      if (!this.o.historyDir) return;
      await fs.mkdir(this.o.historyDir, { recursive: true, mode: 0o700 });
      await fs.writeFile(path.join(this.o.historyDir, `${rootId}.json`), JSON.stringify(list), { mode: 0o600 });
    }).catch(() => {});
  }
}

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.floor(Number(n) || lo)));

/** bash or zsh from $SHELL (the wrapper needs a POSIX shell), else /bin/bash or /bin/sh. On Windows, cmd.exe. */
export function pickShell(): string {
  if (process.platform === "win32") return process.env.ComSpec || "cmd.exe";
  const sh = process.env.SHELL ?? "";
  return /\/(bash|zsh|sh|dash|ksh)$/.test(sh) ? sh : "/bin/bash";
}

/** PATH as the user's login shell sets it (nvm, Homebrew, pyenv ...), so node/npm/python are found. */
export async function loginPath(shell = pickShell()): Promise<string | undefined> {
  if (process.platform === "win32") return undefined;
  return new Promise((resolve) => {
    const child = spawn(shell, ["-ilc", 'printf "\\n__DS_PATH__%s\\n" "$PATH"'], { stdio: ["ignore", "pipe", "ignore"], env: process.env });
    let out = "";
    child.stdout.on("data", (d: Buffer) => (out += d));
    const timer = setTimeout(() => { child.kill("SIGKILL"); resolve(undefined); }, 5000);
    child.on("close", () => {
      clearTimeout(timer);
      resolve(/__DS_PATH__(.*)/.exec(out)?.[1] || undefined);
    });
    child.on("error", () => { clearTimeout(timer); resolve(undefined); });
  });
}

/** Whether the PTY relay works here (needs python3 and permission to open pseudo-terminals). */
export async function probePty(script: string): Promise<{ python: string; script: string } | null> {
  if (process.platform === "win32") return null;
  for (const python of ["python3", "python"]) {
    const ok = await new Promise<boolean>((resolve) => {
      // -I: isolated mode, so nothing next to the script can shadow a standard module (a file named pty.py once did).
      const child = spawn(python, ["-I", script, "80", "24", "/bin/sh", "-c", "exit 7"], { stdio: ["pipe", "ignore", "ignore", "pipe"] });
      const timer = setTimeout(() => { child.kill("SIGKILL"); resolve(false); }, 4000);
      child.on("close", (code) => { clearTimeout(timer); resolve(code === 7); });
      child.on("error", () => { clearTimeout(timer); resolve(false); });
      child.stdin?.end();
    });
    if (ok) return { python, script };
  }
  return null;
}
