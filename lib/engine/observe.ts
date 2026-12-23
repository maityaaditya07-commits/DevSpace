// Result observer and error recovery: read what actually happened, then decide what to do next.
import { cleanPath } from "../files";
import { ConnectionError, ContextLimitError, ProviderError, RateLimitError } from "../stream";
import { parseToolCalls, type ParsedCall } from "./tools";
import type { DeliverableType, ErrorInfo, Step, ToolCallRecord } from "./types";

export type RawDeliverable = { name: string; type: DeliverableType; content: string; complete: boolean };
export type StepReply = { calls: ParsedCall[]; result: string | null; deliverables: RawDeliverable[]; prose: string };

const TYPES: DeliverableType[] = ["markdown", "html", "csv", "json", "code", "text"];

/** Splits a step reply into tool calls, the step result and deliverable files. Tolerates a cut-off reply. */
export function parseStepReply(text: string): StepReply {
  const deliverables: RawDeliverable[] = [];
  // <create_document name=...> is accepted too: models often write the create_document tool as a bare tag.
  const open = /<(deliverable|create_document)\s+([^>]*)>/gi;
  let rest = "";
  let pos = 0;
  for (let m = open.exec(text); m; m = open.exec(text)) {
    rest += text.slice(pos, m.index);
    const attr = (n: string) => new RegExp(`${n}=["']([^"']*)["']`, "i").exec(m[2])?.[1];
    const closing = `</${m[1].toLowerCase()}>`;
    const end = text.toLowerCase().indexOf(closing, open.lastIndex);
    let body = text.slice(open.lastIndex, end === -1 ? undefined : end).replace(/^\r?\n/, "");
    const fenced = /^```[\w-]*\r?\n([\s\S]*?)\r?\n?```\s*$/.exec(body);
    if (fenced) body = fenced[1];
    const type = attr("type") as DeliverableType | undefined;
    deliverables.push({ name: attr("name") ?? "", type: type && TYPES.includes(type) ? type : guessType(attr("name") ?? ""), content: body.replace(/\r?\n$/, ""), complete: end !== -1 });
    pos = end === -1 ? text.length : end + closing.length;
    open.lastIndex = pos;
  }
  rest += text.slice(pos);
  const result = /<step_result>([\s\S]*?)<\/step_result>/i.exec(rest)?.[1].trim() ?? null;
  const prose = rest.replace(/<tool_call[\s\S]*?<\/tool_call>/gi, "").replace(/<step_result>[\s\S]*?<\/step_result>/gi, "").trim();
  return { calls: parseToolCalls(rest), result, deliverables, prose };
}

function guessType(name: string): DeliverableType {
  const ext = name.split(".").pop()?.toLowerCase();
  if (ext === "md") return "markdown";
  if (ext === "html" || ext === "htm") return "html";
  if (ext === "csv" || ext === "json") return ext;
  if (ext === "txt" || !ext) return "text";
  return "code";
}

export type Assessment = { done: true; output: string } | { done: false; feedback: string };

/**
 * Decides whether a step is really finished. A model saying "done" is not enough:
 * - a step that needs tools must have at least one successful call of one of them;
 * - every deliverable it wrote must be complete.
 */
export function assessStep(step: Step, reply: StepReply, calls: ToolCallRecord[], usableTools: string[]): Assessment {
  const needed = step.tools.filter((t) => usableTools.includes(t));
  if (needed.length && !calls.some((c) => c.stepId === step.id && needed.includes(c.tool) && c.status === "ok")) {
    return { done: false, feedback: `This step needs real results from ${needed.join(" or ")}, and none has run successfully yet. Call the tool now; do not answer from memory.` };
  }
  const cut = reply.deliverables.filter((d) => !d.complete).map((d) => d.name);
  if (cut.length) return { done: false, feedback: `The deliverable ${cut.join(", ")} was cut off. Write it again in full.` };
  // A full answer without the closing tag still counts once the tool really ran; asking again would only repeat it.
  const output = reply.result ?? (!needed.length || (!reply.calls.length && reply.prose.length >= 200) ? reply.prose : null);
  if (!output) return { done: false, feedback: "Finish the step with <step_result>what you did and found</step_result>." };
  return { done: true, output };
}

export const pathOk = (name: string) => cleanPath(name) !== null;

// ---------------------------------------------------------------- error recovery

/** Turns any thrown value into a structured error, marking which ones are worth retrying. */
export function classifyError(error: unknown): ErrorInfo {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof ConnectionError) return { code: "connection", message, recoverable: false };
  if (error instanceof DOMException && error.name === "AbortError") return { code: "aborted", message: "Stopped.", recoverable: false };
  if (error instanceof ContextLimitError) return { code: "context", message, recoverable: false };
  if (error instanceof RateLimitError) return { code: "rate_limit", message, recoverable: true };
  if (error instanceof ProviderError) return { code: "transient", message, recoverable: true };
  if (/rate limit|\(429\)/i.test(message)) return { code: "rate_limit", message, recoverable: true };
  if (/\((5\d\d)\)|network error|can't reach|timed? ?out|overloaded|unavailable/i.test(message)) return { code: "transient", message, recoverable: true };
  return { code: "error", message, recoverable: false };
}

/** Exponential backoff with a cap: 2 s, 4 s, 8 s, 16 s... */
export const backoff = (attempt: number) => Math.min(30_000, 2000 * 2 ** attempt);

export const MAX_STEP_RETRIES = 2;
export const MAX_REPLANS = 2;
export const MAX_TOOL_ROUNDS = 6;
