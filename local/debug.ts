// Node.js debugger for the local service: spawns `node --inspect-brk=0` and talks to the V8 Inspector over
// WebSocket (Node's built-in WebSocket, zero dependencies).
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";

export type DebugFrame = { callFrameId: string; functionName: string; file: string; line: number; col: number };
export type DebugVar = { name: string; value: string; type: string };
export type DebugSnapshot = {
  id: string;
  status: "starting" | "running" | "paused" | "stopped";
  frames: DebugFrame[];
  vars: DebugVar[];
  output: string[];
  error?: string;
};

type Session = {
  id: string;
  rootPath: string;
  child: ChildProcess;
  ws: WebSocket | null;
  nextId: number;
  waiting: Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>;
  scripts: Map<string, string>;
  snapshot: DebugSnapshot;
};

export class DebugManager {
  private sessions = new Map<string, Session>();

  stopAll() {
    for (const id of [...this.sessions.keys()]) this.stop(id);
  }

  async start(rootPath: string, relFile: string, breakpoints: number[] = []): Promise<DebugSnapshot> {
    const id = randomUUID().slice(0, 8);
    const full = path.resolve(rootPath, relFile);
    const child = spawn(process.execPath, ["--inspect-brk=0", full], { cwd: rootPath, stdio: ["ignore", "pipe", "pipe"] });
    const snap: DebugSnapshot = { id, status: "starting", frames: [], vars: [], output: [] };
    const sess: Session = { id, rootPath, child, ws: null, nextId: 0, waiting: new Map(), scripts: new Map(), snapshot: snap };
    this.sessions.set(id, sess);

    const pushOut = (chunk: string) => {
      for (const line of chunk.split("\n")) {
        if (line) snap.output.push(line);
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
      child.on("exit", (code) => {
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
        snap.status = "paused";
        const callFrames = ((msg.params as { callFrames?: unknown[] })?.callFrames ?? []) as {
          callFrameId: string;
          functionName: string;
          location: { scriptId: string; lineNumber: number; columnNumber: number };
          scopeChain?: { type: string; object: { objectId?: string } }[];
        }[];
        snap.frames = callFrames.slice(0, 20).map((f) => {
          const url = sess.scripts.get(f.location.scriptId) ?? "";
          const filePath = url.startsWith("file://") ? path.relative(rootPath, url.slice(7)) : url;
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
              value: v.value?.description ?? String(v.value?.value ?? "undefined"),
            }));
          }).catch(() => {});
        }
      } else if (msg.method === "Debugger.resumed") {
        snap.status = "running";
        snap.frames = [];
        snap.vars = [];
      }
    });

    child.on("exit", () => { snap.status = "stopped"; ws.close(); });

    await this.send(sess, "Runtime.enable");
    await this.send(sess, "Debugger.enable");
    for (const line of breakpoints) {
      await this.send(sess, "Debugger.setBreakpointByUrl", { lineNumber: Math.max(0, line - 1), url: `file://${full}` }).catch(() => {});
    }
    await this.send(sess, "Runtime.runIfWaitingForDebugger");
    return snap;
  }

  private send(sess: Session, method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      if (!sess.ws || sess.ws.readyState !== WebSocket.OPEN) return reject(new Error("Debugger not connected."));
      const id = ++sess.nextId;
      sess.waiting.set(id, { resolve, reject });
      sess.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (sess.waiting.delete(id)) reject(new Error(`Debugger timeout on ${method}`)); }, 10_000);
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
