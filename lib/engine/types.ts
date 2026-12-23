// Data model of the agent engine. Plain JSON, so tasks can be stored anywhere (IndexedDB today, SQLite or a local service later).
import type { ApiMsg, Attachment, ChatMsg, Source } from "../stream";
import type { Role, UsageTotals } from "./agents";

/** The only thing the engine knows about models: a text stream. Any provider (Gemini, NVIDIA, Ollama, ...) can sit behind it. */
export type ModelPort = {
  label: string;
  /** meta.onUsage: the provider's token counts for this call, when it reports them (never estimated).
   *  meta.quick: a routine call (planning, choosing a search): the model skips its hidden thinking where it can. */
  stream: (messages: ApiMsg[], signal: AbortSignal, meta?: { onUsage?: (u: { input: number | null; output: number | null }) => void; onThinking?: (text: string) => void; quick?: boolean }) => AsyncIterable<string>;
  budget?: number; // prompt tokens this model should get (from its known context, or a conservative default)
  plan?: ModelPort; // the model for planning, when routing uses a different one
  light?: ModelPort; // the model for light jobs: summaries and compression
};

export type Mode = "auto" | "ask"; // autonomous, or check in with the user (plan approval, questions)

export type StepStatus = "pending" | "running" | "waiting" | "done" | "failed" | "skipped" | "cancelled";

export type Step = {
  id: string;
  description: string;
  status: StepStatus;
  dependsOn: string[];
  tools: string[]; // tools the step needs; it is not done until one of them actually ran
  input?: string; // extra instructions (e.g. feedback after a failed verification)
  output?: string; // the step's result, from <step_result>
  error?: string;
  retries: number;
  startedAt?: number;
  finishedAt?: number;
  transcript: ApiMsg[]; // this step's own exchange with the model: the checkpoint a resumed step continues from
  agent?: Role; // the specialist that owns this step (absent: the main agent)
};

export type ErrorInfo = { code: string; message: string; recoverable: boolean };

/** What a tool hands back to the agent: always structured, never free-form success claims. */
export type ToolResult = { ok: boolean; text: string; data?: unknown; sources?: Source[]; error?: ErrorInfo; note?: string }; // note: a limit worth telling the reader about

export type CallStatus = "running" | "ok" | "error" | "denied" | "unknown"; // unknown: interrupted mid-call
export type ToolCallRecord = {
  id: string;
  key: string; // tool + arguments, used to avoid running the same side effect twice
  stepId: string;
  tool: string;
  args: Record<string, unknown>;
  status: CallStatus;
  result?: ToolResult;
  startedAt: number;
  finishedAt?: number;
};

export type Approval = {
  id: string;
  stepId: string;
  tool: string;
  args: Record<string, unknown>;
  preview: string;
  risk: Risk;
  note?: string;
  status: "pending" | "approved" | "denied";
  always?: boolean; // approved for the rest of this task
  /** Set when the local service holds the action: the user's decision goes to the service under this id. */
  serviceApproval?: string;
  at: number;
};

export type Risk = "read" | "write" | "destructive" | "external";

export type DeliverableType = "markdown" | "html" | "csv" | "json" | "code" | "text";
export type DeliverableVersion = { version: number; content: string; stepId: string; at: number };
export type Deliverable = {
  name: string;
  type: DeliverableType;
  versions: DeliverableVersion[];
  complete: boolean; // false while the latest version was cut off
  problems: string[]; // validation problems of the latest version; empty means valid
  sources: Source[]; // citations backed by tool results
};

export type EventType =
  | "status" | "plan" | "replan" | "question" | "step_start" | "step_done" | "step_failed" | "retry"
  | "tool_call" | "tool_result" | "approval_request" | "approval_decision" | "deliverable" | "verify" | "error" | "note";
export type HistoryEvent = { at: number; type: EventType; text: string; stepId?: string };

export type TaskStatus =
  | "planning" | "awaiting_plan_approval" | "awaiting_input" | "running" | "waiting_approval"
  | "paused" | "verifying" | "completed" | "failed" | "cancelled" | "interrupted";

export type TaskMessage = { role: "user" | "assistant"; content: string; at: number; attachments?: Attachment[] };

export type Task = {
  id: string;
  title: string;
  mode: Mode;
  tools: string[]; // tools this task may use (e.g. web_search when the web toggle is on)
  status: TaskStatus;
  messages: TaskMessage[]; // the user's goal and follow-ups, and the engine's questions and summaries
  plan: Step[];
  planVersion: number;
  replans: number;
  calls: ToolCallRecord[];
  approvals: Approval[];
  deliverables: Deliverable[];
  history: HistoryEvent[];
  error?: ErrorInfo;
  replanReason?: string; // why the next planning round happens (failure, verification, new instructions)
  created: number;
  updated: number;
  legacy?: ChatMsg[]; // tasks from the old single-reply Cowork, shown read-only
  summary?: { upTo: number; text: string }; // long tasks: prompts use this instead of messages[0..upTo)
  folder?: { rootId: string; name: string }; // an approved folder the task may read (through the local service)
  subagents?: boolean; // the planner may hand steps to specialists (optional; off: one agent does everything)
  usage?: Record<string, UsageTotals>; // per agent ("main" or a role): calls and the provider's reported tokens
  reworks?: number; // times a reviewer sent work back (limited)
};

/** Statuses in which the engine is (or was, before a reload) working on the task. */
export const ACTIVE: TaskStatus[] = ["planning", "running", "verifying"];
export const FINISHED: TaskStatus[] = ["completed", "failed", "cancelled"];
