// Binds definitions to executors for one mode and runs them: grant check, input validation, timeout, cancellation,
// structured errors, output validation and an execution log. Knows nothing about model providers.
import { ToolRegistry, type Param, type Tool } from "../engine/tools";
import type { ToolResult } from "../engine/types";
import { redactSecrets } from "../secrets";
import { DEFINITIONS, grantsFor } from "./catalog";
import { validate } from "./schema";
import type { ExecStatus, ExecutionRecord, Implementation, ToolDefinition, ToolMode } from "./types";

export type ToolBoxOptions = {
  mode: ToolMode;
  implementations: Record<string, Implementation>;
  grants?: string[] | null | (() => string[] | null); // your choice for this mode (within what it allows); a function is read on every use
  log?: (r: ExecutionRecord) => void;
  now?: () => number;
  makeId?: () => string;
  definitions?: Map<string, ToolDefinition>;
};

const err = (status: ExecStatus, message: string, recoverable = true): ToolResult => ({ ok: false, text: message, error: { code: status, message, recoverable } });

export class ToolBox {
  readonly mode: ToolMode;
  private impl: Record<string, Implementation>;
  private grants: () => string[] | null;
  private defs: Map<string, ToolDefinition>;
  private log: (r: ExecutionRecord) => void;
  private now: () => number;
  private makeId: () => string;

  constructor(o: ToolBoxOptions) {
    this.mode = o.mode;
    this.impl = o.implementations;
    this.defs = o.definitions ?? DEFINITIONS;
    const g = o.grants;
    this.grants = typeof g === "function" ? g : () => g ?? null;
    this.log = o.log ?? (() => {});
    this.now = o.now ?? Date.now;
    this.makeId = o.makeId ?? (() => Math.random().toString(36).slice(2, 10));
  }

  /** The tools you give this mode right now (changes in Settings apply at once). */
  private get granted(): Set<string> {
    return new Set(grantsFor(this.mode, this.grants()));
  }

  /** Granted, implemented here, and able to run now: the tools an agent in this mode is offered. */
  available(): ToolDefinition[] {
    return [...this.granted].map((n) => this.defs.get(n)).filter((d): d is ToolDefinition => !!d && !!this.impl[d.name] && !this.impl[d.name].unavailable?.());
  }

  /** Why a tool is not offered (for Settings), or null. */
  whyNot(name: string): string | null {
    if (!this.defs.get(name)) return "Unknown tool.";
    if (!this.granted.has(name)) return `Not given to ${this.mode}.`;
    if (!this.impl[name]) return "Not built yet.";
    return this.impl[name].unavailable?.() ?? null;
  }

  async execute(name: string, input: Record<string, unknown>, ctx: { signal: AbortSignal; taskId: string; approval?: string }): Promise<ToolResult> {
    const startedAt = this.now();
    const record = (status: ExecStatus, error?: string) => {
      const text = JSON.stringify(input) ?? "";
      this.log({ id: this.makeId(), tool: name, mode: this.mode, task: ctx.taskId, status, input: redactSecrets(text.length > 300 ? `${text.slice(0, 300)}…` : text).text, error, startedAt, durationMs: this.now() - startedAt });
    };
    const def = this.defs.get(name);
    if (!def) return this.fail(record, "invalid", `Unknown tool "${name}".`);
    if (!this.granted.has(name)) return this.fail(record, "not_granted", `${name} is not available in ${this.mode}.`);
    const impl = this.impl[name];
    if (!impl) return this.fail(record, "unavailable", `${name} is not built yet.`);
    const why = impl.unavailable?.();
    if (why) return this.fail(record, "unavailable", why);
    const problems = validate(def.input, input);
    if (problems.length) return this.fail(record, "invalid", `Invalid arguments: ${problems.join("; ")}.`);

    // The tool's own time limit, and the caller's cancellation, both stop it.
    const ctrl = new AbortController();
    const stop = () => ctrl.abort(ctx.signal.reason);
    ctx.signal.addEventListener("abort", stop, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => {
        resolve("timeout"); // first: a tool that answers when told to stop must not win the race
        ctrl.abort(new Error("timeout"));
      }, def.timeoutMs);
    });
    try {
      const result = await Promise.race([impl.run(input, { signal: ctrl.signal, mode: this.mode, taskId: ctx.taskId, approval: ctx.approval }), timeout]);
      if (result === "timeout") return this.fail(record, "timeout", `${name} took longer than ${Math.round(def.timeoutMs / 1000)} s and was stopped.`);
      if (ctx.signal.aborted) {
        record("cancelled"); // the caller stopped: whatever the tool returned afterwards is not used
        throw ctx.signal.reason ?? new Error("cancelled");
      }
      if (result.ok && def.output && result.data !== undefined) {
        const bad = validate(def.output, result.data, "output");
        if (bad.length) return this.fail(record, "error", `${name} returned malformed data (${bad[0]}).`, false);
      }
      record(result.ok ? "ok" : "error", result.ok ? undefined : (result.error?.message ?? result.text).slice(0, 300));
      return result;
    } catch (e) {
      if (ctx.signal.aborted) {
        record("cancelled");
        throw e; // the caller stopped: let it unwind
      }
      // Errors that carry meaning for the caller (e.g. an approval the service is holding) pass through.
      if (e instanceof Error && "details" in e) {
        record("error", e.message);
        throw e;
      }
      return this.fail(record, "error", `${name} failed: ${(e as Error).message}`);
    } finally {
      clearTimeout(timer);
      ctx.signal.removeEventListener("abort", stop);
    }
  }

  private fail(record: (s: ExecStatus, e?: string) => void, status: ExecStatus, message: string, recoverable = true) {
    record(status, message);
    return err(status, message, recoverable);
  }

  /** The tools in the engines' shape (Code and Cowork agents), each running through execute(). */
  engineTools(): Tool[] {
    return [...this.granted].map((n) => this.defs.get(n)).filter((d): d is ToolDefinition => !!d && !!this.impl[d.name]).map((d) => ({
      name: d.name,
      description: d.description,
      params: Object.fromEntries(Object.entries(d.input.properties ?? {}).map(([k, p]): [string, Param] => [k, { type: p.type === "integer" ? "number" : p.type === "array" || p.type === "object" ? "object" : p.type, description: p.description ?? "", required: d.input.required?.includes(k) }])),
      risk: d.risk,
      unavailable: () => this.impl[d.name].unavailable?.() ?? null,
      preview: d.preview,
      serviceGated: d.gate === "service",
      resource: d.category === "browser" || d.category === "desktop" ? d.category : undefined,
      run: (args, ctx) => this.execute(d.name, args, ctx),
    }));
  }

  registry(): ToolRegistry {
    const r = new ToolRegistry();
    for (const t of this.engineTools()) r.register(t);
    return r;
  }
}
