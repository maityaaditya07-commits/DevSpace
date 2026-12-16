// Context budgets. Token counts here are estimates for fitting prompts, never reported as usage.
import type { Capabilities } from "./models";
import type { ApiMsg } from "./stream";

/** Rough: ~4 characters per token for English and code. Only for budgeting. */
export const estimateTokens = (text: string) => Math.ceil(text.length / 4);
export const messageTokens = (m: ApiMsg) => 4 + estimateTokens(typeof m.content === "string" ? m.content : m.content.map((p) => (p.type === "text" ? p.text : "")).join("") ) + (typeof m.content === "string" ? 0 : m.content.filter((p) => p.type === "image_url").length * 800);
export const totalTokens = (ms: ApiMsg[]) => ms.reduce((n, m) => n + messageTokens(m), 0);

/** When the limit is unknown DevSpace stays well under common limits, rather than assuming a large one. */
export const UNKNOWN_BUDGET = 24_000;

/**
 * For a direct answer with an unknown limit, the whole prompt is tried first, up to this many tokens; only if the
 * provider then says it is too long is it fitted to UNKNOWN_BUDGET. No limit is assumed: the provider's answer decides.
 */
export const TRY_FIRST_BUDGET = 120_000;

/** Tokens the prompt may use: 70% of a known context (leaving room for the reply), else a conservative default. */
export function budgetFor(caps: Capabilities | undefined): { tokens: number; known: boolean } {
  const ctx = caps?.contextTokens;
  if (!ctx) return { tokens: UNKNOWN_BUDGET, known: false };
  const reply = Math.min(caps?.outputTokens ?? 4096, Math.floor(ctx * 0.25));
  return { tokens: Math.max(2000, Math.min(Math.floor(ctx * 0.7), ctx - reply)), known: true };
}

const OMITTED = (n: number) => `[${n} earlier message${n === 1 ? "" : "s"} omitted to fit the model's context.]`;

/**
 * Fits messages into a budget without a model: keeps the system messages and the newest messages, drops the oldest,
 * and shortens a single message that is too big by itself (keeping its start and end).
 */
export function fitMessages(messages: ApiMsg[], budget: number): { messages: ApiMsg[]; omitted: number; shortened: boolean } {
  const system = messages.filter((m) => m.role === "system");
  const rest = messages.filter((m) => m.role !== "system");
  let left = budget - totalTokens(system) - 20;
  const kept: ApiMsg[] = [];
  let shortened = false;
  for (let i = rest.length - 1; i >= 0; i--) {
    const m = rest[i];
    const cost = messageTokens(m);
    if (cost <= left) {
      kept.unshift(m);
      left -= cost;
      continue;
    }
    if (kept.length === 0 && typeof m.content === "string") {
      kept.unshift({ ...m, content: shorten(m.content, Math.max(200, left - 10) * 4) }); // the newest message always goes, shortened
      shortened = true;
      left = 0;
    }
    break;
  }
  const omitted = rest.length - kept.length;
  const note: ApiMsg[] = omitted ? [{ role: "user", content: OMITTED(omitted) }] : [];
  // Providers want a user message first after the system prompt.
  return { messages: [...system, ...note, ...(note.length && kept[0]?.role === "user" ? [{ role: "assistant" as const, content: "Understood." }] : []), ...kept], omitted, shortened };
}

export function shorten(text: string, chars: number): string {
  if (text.length <= chars) return text;
  const head = Math.floor(chars * 0.6);
  const tail = chars - head;
  return `${text.slice(0, head)}\n…(${text.length - chars} characters omitted)…\n${text.slice(text.length - tail)}`;
}

/** The prompt for summarizing earlier work so a long task can continue within the context. */
export function summaryPrompt(transcript: string, previous?: string): ApiMsg[] {
  return [
    {
      role: "system",
      content: "Summarize this earlier part of a task so the work can continue without it. Keep: the goal, decisions made, files and things changed (with names), commands run and their outcomes (especially failures), open problems and next steps. Leave out chit-chat. Be concise and factual; do not invent anything that is not in the text.",
    },
    { role: "user", content: `${previous ? `Summary so far:\n${previous}\n\nWhat happened after that:\n` : ""}${transcript}` },
  ];
}
