// Tool definitions (what a tool is) are kept apart from executors (how it runs), so the same definition can be
// executed by the browser, the local service or a test, and every mode sees the same description and rules.
import type { Risk, ToolResult } from "../engine/types";
import type { Schema } from "./schema";

export type ToolMode = "chat" | "cowork" | "code";
export type Category = "filesystem" | "search" | "terminal" | "git" | "project" | "research" | "browser" | "desktop" | "documents";
/** What a tool needs to exist at all (shown in Settings): the local service, the network, a browser automation layer. */
export type Requirement = "local-service" | "network" | "browser-automation" | "macos-accessibility";

export type ToolDefinition = {
  name: string;
  description: string;
  category: Category;
  input: Schema; // JSON Schema for the arguments
  output?: Schema; // JSON Schema for result.data, when the tool returns structured data
  risk: Risk; // read, write, destructive, external: drives approvals in the agents
  timeoutMs: number;
  requires: Requirement[];
  preview?: (input: Record<string, unknown>) => string; // one line for approval cards and logs
  /** "service": the local service decides per action whether the user must approve it (and asks). */
  gate?: "service";
};

export type ExecContext = { signal: AbortSignal; mode: ToolMode; taskId: string; approval?: string };
export type Executor = (input: Record<string, unknown>, ctx: ExecContext) => Promise<ToolResult>;

/** Bound executors for one place, plus why a tool can't run right now (null: it can). */
export type Implementation = { run: Executor; unavailable?: () => string | null };

export type ExecStatus = "ok" | "error" | "invalid" | "not_granted" | "unavailable" | "timeout" | "cancelled";
export type ExecutionRecord = {
  id: string;
  tool: string;
  mode: ToolMode;
  task: string;
  status: ExecStatus;
  input: string; // short, secrets removed
  error?: string;
  startedAt: number;
  durationMs: number;
};
