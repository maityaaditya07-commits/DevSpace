// Tool registry and the text protocol for calling tools. Tools are real capabilities; one that cannot run says why.
import type { Risk, ToolResult } from "./types";

export type Param = { type: "string" | "number" | "boolean" | "object"; description: string; required?: boolean };
/** approval: an approval the user granted for exactly this call (the local service checks it). */
export type ToolContext = { signal: AbortSignal; taskId: string; approval?: string };

export type Tool = {
  name: string;
  description: string;
  params: Record<string, Param>;
  risk: Risk;
  /** null when usable now, otherwise the reason (e.g. "the local runtime is not running"). */
  unavailable: () => string | null;
  run: (args: Record<string, unknown>, ctx: ToolContext) => Promise<ToolResult>;
  /** One line for approval cards and logs. */
  preview?: (args: Record<string, unknown>) => string;
  /** The local service decides per action whether this needs the user's approval (the engine doesn't ask again). */
  serviceGated?: boolean;
  /** A shared thing only one step may use at a time (e.g. "browser": there is one DevSpace browser window). */
  resource?: string;
};

export class ToolRegistry {
  private tools = new Map<string, Tool>();

  register(tool: Tool) {
    if (!/^[a-z][a-z0-9_]{1,40}$/.test(tool.name)) throw new Error(`Bad tool name: ${tool.name}`);
    this.tools.set(tool.name, tool);
    return this;
  }
  get(name: string) {
    return this.tools.get(name);
  }
  /** Tools from `allowed` that are registered and can run right now. */
  usable(allowed: string[]): Tool[] {
    return allowed.map((n) => this.tools.get(n)).filter((t): t is Tool => !!t && t.unavailable() === null);
  }
  all(): Tool[] {
    return [...this.tools.values()];
  }
}

export function describeTools(tools: Tool[]): string {
  if (!tools.length) return "No tools are available. Steps can only use reasoning, the user's materials and writing.";
  return tools
    .map((t) => {
      const params = Object.entries(t.params).map(([k, p]) => `${k}${p.required ? "" : "?"}: ${p.type}`).join(", ");
      return `- ${t.name}(${params}): ${t.description}`;
    })
    .join("\n");
}

/** Checks arguments against the tool's parameters. Returns a message for the model, or null when valid. */
export function checkArgs(tool: Tool, args: Record<string, unknown>): string | null {
  for (const [name, p] of Object.entries(tool.params)) {
    const v = args[name];
    if (v === undefined || v === null || v === "") {
      if (p.required) return `Missing required argument "${name}".`;
      continue;
    }
    if (typeof v !== p.type) return `Argument "${name}" must be a ${p.type}.`;
  }
  const unknown = Object.keys(args).filter((k) => !(k in tool.params));
  return unknown.length ? `Unknown argument(s): ${unknown.join(", ")}.` : null;
}

export type ParsedCall = { tool: string; args: Record<string, unknown>; error?: string };

/** <tool_call name="web_search">{"query": "..."}</tool_call>. Arguments must be a JSON object. */
export function parseToolCalls(text: string): ParsedCall[] {
  const out: ParsedCall[] = [];
  for (const m of text.matchAll(/<tool_call\s+name=["']([\w-]+)["']\s*>([\s\S]*?)<\/tool_call>/gi)) {
    const raw = m[2].trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
    if (!raw) {
      out.push({ tool: m[1], args: {} });
      continue;
    }
    try {
      const args: unknown = JSON.parse(raw);
      if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("not an object");
      out.push({ tool: m[1], args: args as Record<string, unknown> });
    } catch {
      out.push({ tool: m[1], args: {}, error: "Arguments must be a JSON object, for example {\"query\": \"...\"}." });
    }
  }
  return out;
}

/** Stable identity of a call, so a resumed step never repeats a side effect that already happened. */
export function callKey(tool: string, args: Record<string, unknown>): string {
  const sorted = Object.keys(args).sort().map((k) => [k, args[k]]);
  return `${tool}:${JSON.stringify(sorted)}`;
}
