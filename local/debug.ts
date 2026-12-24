// Node.js debugger for the local service: spawns `node --inspect-brk=0` and talks to the V8 Inspector over
// WebSocket (Node's built-in WebSocket, zero dependencies).
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export type DebugFrame = { callFrameId: string; functionName: string; file: string; line: number; col: number };
export type DebugVar = { name: string; value: string; type: string };
export type DebugSnapshot = {
  id: string;
  status: "starting" | "running" | "paused" | "stopped";
  frames: DebugFrame[];
  vars: DebugVar[];
  output: string[];
  error?: string;
  thrown?: string; // stopped because of this error
};
/** A breakpoint: stops at a line, only when `condition` holds, from the `hits`th time on, or prints `log` and goes on. */
export type Point = { line: number; condition?: string; log?: string; hits?: number; off?: boolean };
export type LaunchOptions = { args?: string[]; nodeArgs?: string[]; cwd?: string; env?: Record<string, string>; stopOnEntry?: boolean; stopOnError?: "uncaught" | "all" };

type Session = {
  id: string;
  rootPath: string;
  child: ChildProcess;
  ws: WebSocket | null;
  nextId: number;
  waiting: Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>;
  scripts: Map<string, string>;
  set: Map<string, string[]>; // breakpoint ids per file
  snapshot: DebugSnapshot;
};

// What Node prints about the debugger itself, not the program's own output.
const NOISE = /^(Debugger (listening on|attached|ending on)|For help, see: https:\/\/nodejs\.org|Waiting for the debugger to disconnect)/;

// Programs colour their output when they think a terminal is reading it.
const COLORS = /\x1b\[[0-9;]*m/g;

export type Breakpoints = Record<string, Point[]>;

/** What the engine evaluates at a line: it stops when the result is true. "" means always. */
export function pointCondition(p: Point, key: string): string {
  const parts: string[] = [];
  if (p.condition) parts.push(`(${p.condition}\n)`);
  if (p.hits) parts.push(`((globalThis.__devspaceHits ??= {})[${JSON.stringify(key)}] = (globalThis.__devspaceHits[${JSON.stringify(key)}] ?? 0) + 1) >= ${p.hits}`);
  if (p.log) {
    // "total is {sum}" prints the value in its place; %s shows objects the way Node does.
    const values: string[] = [];
    const text = p.log.replace(/%/g, "%%").replace(/\{([^{}]+)\}/g, (_all, code: string) => { values.push(`(${code.replace(/%%/g, "%")}\n)`); return "%s"; });
    parts.push(`(console.log(${[JSON.stringify(text), ...values].join(", ")}), false)`);
  }
  return parts.join(" && ");
}

export class DebugManager {
  private sessions = new Map<string, Session>();

  stopAll() {
    for (const id of [...this.sessions.keys()]) this.stop(id);
  }

  /** `breakpoints`: line numbers per file (paths in the project). */
  async start(rootPath: string, relFile: string, breakpoints: Breakpoints = {}, options: LaunchOptions = {}): Promise<DebugSnapshot> {
    const id = randomUUID().slice(0, 8);
    const full = path.resolve(rootPath, relFile);
    const child = spawn(process.execPath, [...(options.nodeArgs ?? []), "--inspect-brk=0", full, ...(options.args ?? [])], { cwd: path.resolve(rootPath, options.cwd ?? ""), env: { ...process.env, ...options.env }, stdio: ["ignore", "pipe", "pipe"] });
    const snap: DebugSnapshot = { id, status: "starting", frames: [], vars: [], output: [] };
    const sess: Session = { id, rootPath, child, ws: null, nextId: 0, waiting: new Map(), scripts: new Map(), set: new Map(), snapshot: snap };
    this.sessions.set(id, sess);

    const pushOut = (chunk: string) => {
      for (const line of chunk.replace(COLORS, "").split("\n")) {
        if (line && !NOISE.test(line)) snap.output.push(line);
      }
      if (snap.output.length > 200) snap.output.splice(0, snap.output.length - 200);
    };

    child.stdout?.on("data", (d: Buffer) => pushOut(d.toString("utf8")));
    const wsUrl = await new Promise<string>((resolve, reject) => {
      let errBuf = "";
      const timer = setTimeout(() => reject(new Error("Debugger timed out waiting for Node inspector.")), 8000);
      child.stderr?.on("data", (d: Buffer) => {
        const text = d.toString("utf8");
        errBuf += text;
        pushOut(text);
        const m = /Debugger listening on (ws:\/\/127\.0\.0\.1:\d+\/[a-f0-9-]+)/i.exec(errBuf);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      });
      child.on("close", (code) => { // not "exit", which can come before the last output
        clearTimeout(timer);
        snap.status = "stopped";
        reject(new Error(`Process exited with code ${code ?? 0}`));
      });
    }).catch((e: Error) => {
      snap.status = "stopped";
      snap.error = e.message;
      return "";
    });

    if (!wsUrl) return snap;

    const ws = new WebSocket(wsUrl);
    sess.ws = ws;
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve(), { once: true });
      ws.addEventListener("error", () => reject(new Error("Failed to connect to Node inspector.")), { once: true });
    });

    ws.addEventListener("message", (ev: MessageEvent) => {
      const msg = JSON.parse(String(ev.data)) as { id?: number; result?: Record<string, unknown>; error?: { message: string }; method?: string; params?: Record<string, unknown> };
      if (msg.id !== undefined) {
        const w = sess.waiting.get(msg.id);
        sess.waiting.delete(msg.id);
        if (msg.error) w?.reject(new Error(msg.error.message));
        else w?.resolve(msg.result ?? {});
      } else if (msg.method === "Debugger.scriptParsed") {
        const p = msg.params as { scriptId?: string; url?: string };
        if (p.scriptId && p.url) sess.scripts.set(p.scriptId, p.url);
      } else if (msg.method === "Debugger.paused") {
        const { reason, data, callFrames: stack } = (msg.params ?? {}) as { reason?: string; data?: { description?: string; value?: unknown }; callFrames?: { url?: string; location: { scriptId: string } }[] };
        const top = stack?.[0] ? sess.scripts.get(stack[0].location.scriptId) ?? stack[0].url ?? "" : "";
        if ((reason === "exception" || reason === "promiseRejection") && top.startsWith("node:")) {
          void this.send(sess, "Debugger.resume").catch(() => {}); // Node passing the same error on
          return;
        }
        snap.status = "paused";
        snap.thrown = reason === "exception" || reason === "promiseRejection" ? String(data?.description ?? data?.value ?? "An error was thrown").split("\n")[0] : undefined;
        const callFrames = ((msg.params as { callFrames?: unknown[] })?.callFrames ?? []) as {
          callFrameId: string;
          functionName: string;
          location: { scriptId: string; lineNumber: number; columnNumber: number };
          scopeChain?: { type: string; object: { objectId?: string } }[];
        }[];
        snap.frames = callFrames.slice(0, 20).map((f) => {
          const url = sess.scripts.get(f.location.scriptId) ?? "";
          const filePath = url.startsWith("file://") ? path.relative(rootPath, fileURLToPath(url)) : url;
          return {
            callFrameId: f.callFrameId,
            functionName: f.functionName || "(anonymous)",
            file: filePath,
            line: f.location.lineNumber + 1,
            col: f.location.columnNumber + 1,
          };
        });
        const localScope = callFrames[0]?.scopeChain?.find((s) => s.type === "local" || s.type === "closure");
        if (localScope?.object.objectId) {
          void this.send(sess, "Runtime.getProperties", { objectId: localScope.object.objectId, ownProperties: true }).then((res) => {
            const list = (res.result ?? []) as { name: string; value?: { type: string; description?: string; value?: unknown } }[];
            snap.vars = list.slice(0, 30).map((v) => ({
              name: v.name,
              type: v.value?.type ?? "unknown",
              value: v.value?.type === "string" ? JSON.stringify(v.value.value) : (v.value?.description ?? String(v.value?.value)),
            }));
          }).catch(() => {});
        }
      } else if (msg.method === "Runtime.executionContextDestroyed") {
        ws.close(); // the program has ended; Node waits for the debugger to leave before it exits
      } else if (msg.method === "Debugger.resumed") {
        snap.status = "running";
        snap.thrown = undefined;
        snap.frames = [];
        snap.vars = [];
      }
    });

    child.on("close", () => { snap.status = "stopped"; ws.close(); }); // "close", not "exit": the last output has arrived

    await this.send(sess, "Runtime.enable");
    await this.send(sess, "Debugger.enable");
    await this.send(sess, "Debugger.setBlackboxPatterns", { patterns: ["^node:"] }); // stepping and errors stay in the program, out of Node itself
    if (options.stopOnError) await this.send(sess, "Debugger.setPauseOnExceptions", { state: options.stopOnError });
    for (const [rel, points] of Object.entries(breakpoints)) await this.place(sess, rel, points);
    const first = new Promise<void>((resolve) => {
      ws.addEventListener("message", (ev: MessageEvent) => { if (String(ev.data).includes('"Debugger.paused"')) resolve(); });
      ws.addEventListener("close", () => resolve(), { once: true });
      setTimeout(resolve, 5000).unref();
    });
    await this.send(sess, "Runtime.runIfWaitingForDebugger");
    await first; // Node stops before the first line
    const any = Object.values(breakpoints).some((l) => l.some((p) => !p.off));
    const here = breakpoints[relFile]?.some((p) => p.line === snap.frames[0]?.line && !p.off && !p.condition && !p.log && !p.hits);
    if (any && !options.stopOnEntry && snap.status === "paused" && !here) await this.send(sess, "Debugger.resume"); // go on to your first breakpoint
    return snap;
  }

  private async place(sess: Session, rel: string, points: Point[]) {
    for (const breakpointId of sess.set.get(rel) ?? []) await this.send(sess, "Debugger.removeBreakpoint", { breakpointId }).catch(() => {});
    const url = pathToFileURL(path.resolve(sess.rootPath, rel)).href;
    const ids: string[] = [];
    for (const p of points) {
      if (p.off) continue;
      const condition = pointCondition(p, `${rel}:${p.line}`);
      if (condition) {
        // A condition with a mistake would never be true, without a word about it.
        const check = await this.send(sess, "Runtime.compileScript", { expression: condition, sourceURL: "", persistScript: false }).catch(() => null);
        const wrong = (check?.exceptionDetails as { exception?: { description?: string } } | undefined)?.exception?.description;
        if (wrong) {
          sess.snapshot.output.push(`Breakpoint at ${rel}:${p.line} was skipped: ${wrong.split("\n")[0]}`);
          continue;
        }
      }
      const r = await this.send(sess, "Debugger.setBreakpointByUrl", { lineNumber: Math.max(0, p.line - 1), url, condition }).catch(() => null);
      if (typeof r?.breakpointId === "string") ids.push(r.breakpointId);
    }
    sess.set.set(rel, ids);
  }

  /** Changes a file's breakpoints while the program runs. */
  async setBreakpoints(id: string, rel: string, points: Point[]) {
    const s = this.sessions.get(id);
    if (s && s.snapshot.status !== "stopped") await this.place(s, rel, points);
  }

  /** The value of an expression where the program is stopped. */
  async evaluate(id: string, expression: string): Promise<{ value: string; failed: boolean }> {
    const s = this.sessions.get(id);
    const frame = s?.snapshot.frames[0];
    if (!s || s.snapshot.status !== "paused" || !frame) throw new Error("The program is not stopped anywhere.");
    const r = await this.send(s, "Debugger.evaluateOnCallFrame", { callFrameId: frame.callFrameId, expression, generatePreview: true });
    const v = r.result as { type?: string; value?: unknown; description?: string; preview?: { properties?: { name: string; value?: string }[]; subtype?: string } };
    const thrown = r.exceptionDetails as { exception?: { description?: string }; text?: string } | undefined;
    if (thrown) return { value: (thrown.exception?.description ?? thrown.text ?? "Error").split("\n")[0], failed: true };
    const props = v.preview?.properties;
    if (props) {
      const list = props.map((p) => (v.preview?.subtype === "array" ? p.value : `${p.name}: ${p.value}`)).join(", ");
      return { value: v.preview?.subtype === "array" ? `[${list}]` : `{ ${list} }`, failed: false };
    }
    return { value: v.type === "string" ? JSON.stringify(v.value) : (v.description ?? String(v.value)), failed: false };
  }

  private send(sess: Session, method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      if (!sess.ws || sess.ws.readyState !== WebSocket.OPEN) return reject(new Error("Debugger not connected."));
      const id = ++sess.nextId;
      sess.waiting.set(id, { resolve, reject });
      sess.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (sess.waiting.delete(id)) reject(new Error(`Debugger timeout on ${method}`)); }, 10_000).unref();
    });
  }

  state(id: string): DebugSnapshot {
    const s = this.sessions.get(id);
    if (!s) throw new Error("Debug session not found.");
    return s.snapshot;
  }

  async action(id: string, op: "resume" | "stepOver" | "stepInto" | "stepOut"): Promise<DebugSnapshot> {
    const s = this.sessions.get(id);
    if (!s) throw new Error("Debug session not found.");
    const method = op === "resume" ? "Debugger.resume" : op === "stepOver" ? "Debugger.stepOver" : op === "stepInto" ? "Debugger.stepInto" : "Debugger.stepOut";
    await this.send(s, method);
    return s.snapshot;
  }

  stop(id: string) {
    const s = this.sessions.get(id);
    if (!s) return;
    s.ws?.close();
    if (s.child.exitCode === null) s.child.kill();
    s.snapshot.status = "stopped";
    this.sessions.delete(id);
  }
}
