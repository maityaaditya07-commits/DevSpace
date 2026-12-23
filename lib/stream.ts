import type { Connections } from "./settings";
import type { Proposal } from "./memory-core";
import type { Model, Power } from "./models";
import { keysOf, redactSecrets } from "./secrets";
import { joinChunk, RESTART } from "./restart";
export { RESTART } from "./restart";

export type Attachment = { name: string; kind: "text" | "image"; text?: string; dataUrl?: string };
export type Source = { title: string; url: string };
export type ChatMsg = {
  role: "user" | "assistant";
  content: string;
  attachments?: Attachment[];
  sources?: Source[];
  failed?: boolean;
  memory?: Proposal[]; // memories suggested in this reply, each waiting for the user's decision
  usage?: Usage & { model: string; free?: boolean }; // as the provider reported it (absent when it didn't); free: a free tier or your own machine
  thought?: number; // seconds the model spent before its first words (shown as "Thought for …")
  model?: string; // which model answered, when it wasn't the one picked (fallback)
  redacted?: number; // secrets removed from this message before it was sent or saved
  media?: { kind: "image" | "speech" | "video"; dataUrl: string; prompt: string; by: string; from?: "image" }; // something DevSpace created
  status?: string; // while creating: what is happening now (not saved)
  stopped?: string; // the reply stopped before it was finished: why (its text so far is kept)
  trimmed?: string; // part of the prompt was left out to fit the model: what (so the reader knows)
  thinking?: { text: string; seconds: number }; // while answering: the model's reasoning so far (not saved)
};

type Part = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };
export type ApiMsg = { role: "system" | "user" | "assistant"; content: string | Part[] };

/** Thrown for problems the user can fix in Settings. */
export class ConnectionError extends Error {}
/** The provider is rate limiting. retryAfterMs comes from the provider's Retry-After when it sends one. */
export class RateLimitError extends Error {
  retryAfterMs: number | null;
  constructor(message: string, retryAfterMs: number | null) {
    super(message);
    this.retryAfterMs = retryAfterMs;
  }
}
/** DevSpace's own per-person limit (lib/guard.ts), not the model's: switching models won't help, so nothing falls back. */
export class UsageLimitError extends Error {}
/** The prompt was longer than the model accepts: compress and try again. */
export class ContextLimitError extends Error {}
/** The provider failed (5xx) or was unreachable: worth retrying, or trying another model. */
export class ProviderError extends Error {}
/** A reply that ended before it was finished: cut at the output limit, stopped by a recitation filter, or a
 * stream that just ended (some providers report an error as plain text mid-stream). Continued automatically. */
export class IncompleteError extends ProviderError {
  kind: IncompleteKind;
  constructor(message: string, kind: IncompleteKind) {
    super(message);
    this.kind = kind;
  }
}
export type IncompleteKind = "limit" | "recitation" | "overload" | "early";

/** Why a reply ended unfinished, from its finish reason and anything else the stream carried; null when it finished. */
export function incompleteReason(finish: string | null, sawDone: boolean, stray: string, answered: boolean): { resumable: boolean; kind: IncompleteKind; message: string } | null {
  const f = (finish ?? "").toLowerCase();
  if (f === "length" || f === "max_tokens") return { resumable: true, kind: "limit", message: "The reply reached the model's output limit." };
  if (/recitation/.test(f)) return { resumable: true, kind: "recitation", message: "The provider's recitation filter stopped the reply." };
  if (/content_filter|safety|blocked/.test(f)) return { resumable: false, kind: "early", message: "The provider's content filter stopped this reply." };
  if (finish || sawDone) return null;
  const err = /"message"\s*:\s*"([^"]{1,300})"/.exec(stray)?.[1];
  if (err) return { resumable: true, kind: /high demand|overload|unavailable|rate|quota|exhausted|503|429/i.test(stray) ? "overload" : "early", message: `The provider stopped partway: ${err}` };
  return answered ? { resumable: true, kind: "early", message: "The reply stopped before it was finished." } : null;
}

/** The connection to DevSpace's server failed or dropped (not a refusal): worth retrying, then another model. */
export class NetworkError extends ConnectionError {}

/** How many times a request is sent again after the connection fails before any text arrived. */
export const NETWORK_RETRIES = 2;

/** Waits before a retry: for the browser to come back online (up to 20 s), then a short, growing pause. */
async function waitToRetry(attempt: number, signal?: AbortSignal) {
  const sleep = (ms: number) => new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => { clearTimeout(t); reject(new DOMException("Aborted", "AbortError")); }, { once: true });
  });
  if (typeof navigator !== "undefined" && navigator.onLine === false && typeof window !== "undefined") {
    await Promise.race([new Promise<void>((resolve) => window.addEventListener("online", () => resolve(), { once: true })), sleep(20_000)]);
  }
  await sleep(700 * (attempt + 1) + Math.floor(Math.random() * 300));
}

const offline = () => typeof navigator !== "undefined" && navigator.onLine === false;

/** Token counts as the provider reported them. null where it did not say. Never estimated. */
export type Usage = { input: number | null; output: number | null; total: number | null };

/** Where every finished request is counted (set once by the app). usage null: the provider sent no counts. */
let usageSink: (model: Model, usage: Usage | null) => void = () => {};
export const setUsageSink = (fn: typeof usageSink) => {
  usageSink = fn;
};

/**
 * Where each request's outcome is reported (set once by the app): ok after a reply started, or the reason it can't
 * run (paused, not offered, unreachable). Rate limits and context errors say nothing about the model, so they aren't.
 */
let outcomeSink: (model: Model, ok: boolean, reason?: string) => void = () => {};
export const setOutcomeSink = (fn: typeof outcomeSink) => {
  outcomeSink = fn;
};
const report = (model: Model, ok: boolean, reason?: string) => {
  try {
    outcomeSink(model, ok, reason);
  } catch {
    /* reporting must never break a reply */
  }
};

/** Expands attachments into what the model can read. Images only go to models that can see them. */
export function toApi(messages: ChatMsg[], model: Model): ApiMsg[] {
  return messages.map((m) => {
    if (m.media) return { role: m.role, content: `[Created ${m.media.kind === "image" ? "an image" : m.media.kind === "video" ? "a video" : "speech"} with ${m.media.by} from: "${m.media.prompt}"]` };
    if (!m.attachments?.length) return { role: m.role, content: m.content };
    const files = m.attachments.filter((a) => a.kind === "text").map((a) => `\n\nAttached file ${a.name}:\n\`\`\`\n${a.text}\n\`\`\``).join("");
    const images = m.attachments.filter((a) => a.kind === "image");
    if (!images.length) return { role: m.role, content: m.content + files };
    if (!model.vision) return { role: m.role, content: `${m.content}${files}\n\n[${images.length} image(s) attached, but this model cannot see images.]` };
    return {
      role: m.role,
      content: [
        { type: "text" as const, text: m.content + files },
        ...images.map((a) => ({ type: "image_url" as const, image_url: { url: a.dataUrl! } })),
      ],
    };
  });
}

const HINTS: Record<number, string> = {
  401: "The connection was rejected. Check your key in Settings.",
  403: "The connection was rejected. Check your key in Settings.",
  429: "Rate limit reached. Wait a moment, switch model, or add your own key in Settings.",
};

type Request = {
  model: Model;
  messages: ApiMsg[];
  conn: Connections;
  signal?: AbortSignal;
  power?: Power; // the user's power level; the server turns it into a model's own effort setting where one exists
  onUsage?: (usage: Usage) => void; // only called when the provider reports token counts
  onFinish?: (reason: string | null) => void;
  /** Ask the model to answer without its hidden thinking (set on a retry after a think ran out of time). */
  noThinking?: boolean;
  /** The model's visible reasoning as it arrives (models that think before answering), never part of the reply. */
  onThinking?: (text: string) => void;
  /** Text already written by another model: this one continues it (see the router's handover). */
  continueFrom?: string; // "stop", "length" (cut off at the output limit), ...
};

const CONTEXT_ERROR = /context (length|window)|maximum context|too many tokens|token limit|prompt is too long|input is too long|exceeds the (maximum|limit)|reduce the length|request too large|payload too large/i;

/** Keys configured in Settings, so they are never sent to a model even if pasted into a message. */
const knownKeys = (conn: Connections) => keysOf(conn);

/** Messages with keys and tokens replaced, so they never reach a model (or its provider's logs). */
export function scrubMessages(messages: ApiMsg[], conn: Connections): ApiMsg[] {
  const known = knownKeys(conn);
  const clean = (t: string) => redactSecrets(t, known).text;
  return messages.map((m) => ({ ...m, content: typeof m.content === "string" ? clean(m.content) : m.content.map((p) => (p.type === "text" ? { ...p, text: clean(p.text) } : p)) }));
}

/**
 * Yields text chunks. Ollama and your own endpoints are called from the browser (your keys never pass through the
 * server); Gemini and NVIDIA go through /api/chat, where NVIDIA always uses the server's key.
 */
/** How many times a reply cut off partway is continued from where it stopped. */
export const RESUME_LIMIT = 3;
export const RESUME_PROMPT =
  "Your previous reply was cut off by a connection problem. Continue it exactly where it stopped, starting with the very next character. Do not repeat anything already written, do not restart, and do not mention the interruption.";
const DROPPED_TEXT = "stopped sending partway through the reply"; // the server's event when the provider stops (lib/sse.ts)

/** A connection problem, not a refusal: a dropped connection, or the provider stopping mid-reply. */
const isDrop = (e: unknown) => e instanceof NetworkError || e instanceof IncompleteError || (e instanceof ProviderError && e.message.includes(DROPPED_TEXT));

const HOLD = 120;
const MAX_PARTIAL = 48; // a run without spaces longer than this (a URL, code) is passed on anyway

/** The continuation without the part that repeats the end of what was already written (models sometimes do). */
export function dropOverlap(before: string, next: string): string {
  const max = Math.min(before.length, next.length);
  for (let n = max; n >= 12; n--) {
    if (before.endsWith(next.slice(0, n))) return next.slice(n);
  }
  return next;
}

/**
 * Joins a continuation to what was written before it: drops a re-opened code fence and any repeated words. When the
 * model started its answer over instead of continuing (some do, whatever they are asked), says so: the caller then
 * replaces the earlier text with the new answer.
 */
export function joinContinuation(before: string, head: string): { restart: boolean; text: string } {
  const norm = (t: string) => t.replace(/^\s*```[\w+-]*\s*\n/, "").replace(/\s+/g, " ").trim().slice(0, 60);
  if (norm(before).length >= 20 && norm(head).startsWith(norm(before).slice(0, 40))) return { restart: true, text: head };
  const insideFence = (before.match(/```/g) ?? []).length % 2 === 1;
  const next = insideFence ? head.replace(/^\s*```[\w+-]*[ \t]*\n/, "") : head;
  return { restart: false, text: dropOverlap(before, next) };
}

const SAME_MODEL_RESTARTS = 2;
const LONG_THINK_MS = 150_000;

/** Low and Medium: hidden thinking that has not led to an answer by now is dropped, and the model answers directly. */
export const THINK_LIMIT_MS = 45_000;
/** A provider that sends nothing at all for this long has stalled: the next model takes over. */
export const STALL_MS = 75_000;
const careful = (power?: Power) => power === "high" || power === "max"; // the user asked for depth: more time
/** Models whose hidden thinking DevSpace can switch off (app/api/chat: nemotronThinkingOff, reasoningEffort). */
const canSkipThinking = (m: Model) => (m.provider === "nvidia" && /nemotron/i.test(m.id)) || (m.provider !== "custom" && m.provider !== "ollama" && /gpt-oss/i.test(m.id));
class ThoughtTooLong extends Error {}

/**
 * Streams a reply, surviving connection problems. A request that fails before any text is sent again. A reply cut
 * off partway (a phone that went to the background, a network change, a host's time limit) is answered again from
 * the start after RESTART, so the caller ends up with one clean answer; a provider that is overloaded or filtered
 * mid-reply is left to the router, which restarts the answer on the next model. Only a reply that reached the
 * model's output limit is continued from where it stopped (answering again would stop at the same place).
 */
export async function* streamChat(request: Request) {
  let soFar = "";
  let retries = 0;
  let continues = 0;
  let restarts = 0;
  let noThinking = request.noThinking ?? false;
  for (;;) {
    const continuing = soFar.length > 0;
    const startedAt = Date.now();
    let thought = false;
    const base = { ...request, noThinking, onThinking: (t: string) => { thought = true; request.onThinking?.(t); } };
    const req = continuing ? { ...base, messages: [...request.messages, { role: "assistant" as const, content: soFar }, { role: "user" as const, content: RESUME_PROMPT }] } : base;
    let got = false;
    let head = ""; // a continuation's first characters, held until it is clear how they join the earlier text
    let joined = !continuing;
    let partial = ""; // the word still being written: held back until it ends
    try {
      for await (const chunk of attemptStream(req)) {
        got = true;
        let out = chunk;
        if (!joined) {
          head += chunk;
          if (head.length < HOLD) continue;
          const j = joinContinuation(soFar, head);
          joined = true;
          if (j.restart) { yield RESTART; soFar = ""; }
          out = j.text;
        }
        // Only whole words are passed on, so a cut never splits a word.
        const text = partial + out;
        const cut = Math.max(text.lastIndexOf(" "), text.lastIndexOf("\n"), text.lastIndexOf("\t"));
        const ready = text.length - cut - 1 > MAX_PARTIAL ? text : text.slice(0, cut + 1);
        partial = text.slice(ready.length);
        soFar += ready;
        if (ready) yield ready;
      }
      if (!joined && head) {
        const j = joinContinuation(soFar, head);
        if (j.restart) { yield RESTART; soFar = ""; }
        partial += j.text;
      }
      soFar += partial;
      if (partial) yield partial;
      return;
    } catch (e) {
      if (e instanceof ThoughtTooLong) { noThinking = true; continue; } // nothing was written yet: ask again, without thinking
      if (request.signal?.aborted || !isDrop(e)) {
        if (partial) yield partial; // not recoverable here: show everything that arrived
        throw e;
      }
      const kind = e instanceof IncompleteError ? e.kind : "network";
      if (kind === "limit") {
        // Cut at the output limit: the text is whole as far as it goes; continue it.
        if (continues >= RESUME_LIMIT) { if (partial) yield partial; throw e; }
        soFar += partial;
        if (partial) yield partial;
        continues++;
        continue;
      }
      if (got || soFar) {
        // Cut off partway: answer again from the start. Overloads and filters go to the next model (the router).
        if (kind === "overload" || kind === "recitation" || restarts >= (kind === "network" ? SAME_MODEL_RESTARTS : 1)) throw e;
        restarts++;
        retries = 0;
        soFar = "";
        yield RESTART;
        await waitToRetry(0, request.signal);
        continue;
      }
      if (retries >= NETWORK_RETRIES) throw e;
      // A long think that ended without an answer most likely ran into the host's time limit (300 s on Vercel's
      // free plan): ask again without hidden thinking, which answers well within it.
      if (thought && Date.now() - startedAt > LONG_THINK_MS) noThinking = true;
      await waitToRetry(retries++, request.signal);
    }
  }
}

async function* attemptStream({ model, messages: raw, conn, signal, power, onUsage, onFinish, onThinking, noThinking }: Request) {
  const messages = scrubMessages(raw, conn);
  const direct = model.provider === "ollama" || model.provider === "custom";
  let url = "/api/chat";
  let headers: Record<string, string> = { "Content-Type": "application/json" };
  let body: Record<string, unknown> = { provider: model.provider, model: model.id, messages, ...(model.provider === "gemini" && conn.geminiKey ? { apiKey: conn.geminiKey } : {}), ...(model.provider === "cloud" ? { cloud: model.endpoint } : {}), ...(power ? { power } : {}), ...(noThinking ? { thinking: false } : {}) };
  const endpoint = model.provider === "custom" ? conn.endpoints.find((e) => e.id === model.endpoint) : undefined;

  if (model.provider === "ollama") {
    url = `${conn.localUrl.replace(/\/$/, "")}/v1/chat/completions`;
    body = { model: model.id, messages, stream: true, stream_options: { include_usage: true } };
  } else if (model.provider === "custom") {
    if (!endpoint?.url) throw new ConnectionError("This model's connection was removed. Pick another model or add it again in Settings.");
    url = `${endpoint.url.replace(/\/$/, "")}/chat/completions`;
    if (endpoint.key) headers = { ...headers, Authorization: `Bearer ${endpoint.key}` };
    body = { model: model.id, messages, stream: true, stream_options: { include_usage: true } };
  }

  let res: Response;
  try {
    res = await fetch(url, { method: "POST", headers, signal, body: JSON.stringify(body) });
    // Some OpenAI-compatible servers reject the usage option: ask once more without it.
    if (direct && res.status === 400) {
      const detail = await res.clone().text().catch(() => "");
      if (/stream_options|include_usage/i.test(detail)) {
        delete body.stream_options;
        res = await fetch(url, { method: "POST", headers, signal, body: JSON.stringify(body) });
      }
    }
  } catch (e) {
    if (signal?.aborted) throw e;
    if (direct) report(model, false, model.provider === "ollama" ? "Ollama isn't running (or blocks this site)" : "Can't reach it from the browser");
    if (!direct) throw new NetworkError(offline() ? "Network error: you're offline. Reconnect, then press Retry (your message is kept)." : "Network error: DevSpace's server couldn't be reached. Check your connection, then press Retry.");
    throw new ConnectionError(
      model.provider === "ollama"
        ? `Can't reach Ollama at ${conn.localUrl}. Start it with OLLAMA_ORIGINS=* ollama serve, or fix the address in Settings.`
        : direct
          ? `Can't reach ${endpoint?.name ?? "your endpoint"}. It may block browser requests (CORS) or be offline.`
          : "",
    );
  }
  if (!res.ok || !res.body) {
    const retry = res.headers.get("retry-after");
    const detail = res.ok ? "" : await errorDetail(res);
    const message = HINTS[res.status] ?? `Request failed (${res.status})${detail ? `: ${detail}` : "."}`;
    if (/DEGRADED/i.test(detail)) report(model, false, "Paused by the provider (degraded)");
    else if (res.status === 404) report(model, false, "Not offered by the provider");
    else if (res.status === 503) report(model, false, "Overloaded right now");
    if (res.status === 401 && res.headers.has("x-devspace-auth")) throw new ConnectionError(detail || "Sign in again to keep using DevSpace.");
    if (res.status === 429 && res.headers.has("x-devspace-limit")) throw new UsageLimitError(detail || "You've reached DevSpace's usage limit. Try again later.");
    if (res.status === 401 || res.status === 403) throw new ConnectionError(message);
    if (res.status === 429) throw new RateLimitError(message, retry ? (/^\d+$/.test(retry) ? Number(retry) * 1000 : Math.max(0, Date.parse(retry) - Date.now()) || null) : null);
    if ((res.status === 400 || res.status === 413) && CONTEXT_ERROR.test(detail)) throw new ContextLimitError(`The conversation is longer than ${model.label} accepts. ${detail}`);
    if (res.status >= 500) throw new ProviderError(message);
    throw new Error(message);
  }

  const reader = res.body.getReader();
  // The server's keep-alive comments don't count as progress: only the model's own events do.
  let lastEvent = Date.now();
  let thinkingSince = 0;
  const thinkCap = !noThinking && !careful(power) && canSkipThinking(model);
  const stallMs = careful(power) ? STALL_MS * 2 : STALL_MS;
  const nextChunk = async () => {
    if (direct) return reader.read(); // your own machine may need minutes to load a model
    const thinkLeft = thinkCap && thinkingSince && !answered ? thinkingSince + THINK_LIMIT_MS - Date.now() : Infinity;
    if (thinkLeft <= 0) throw new ThoughtTooLong(); // checked first: a steady flow of thoughts would always beat a timer
    const stallLeft = lastEvent + stallMs - Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(thinkLeft < stallLeft ? new ThoughtTooLong() : new ProviderError(`${model.label} stopped responding.`)), Math.max(0, Math.min(thinkLeft, stallLeft)));
    });
    try {
      return await Promise.race([reader.read(), late]);
    } finally {
      clearTimeout(timer);
    }
  };
  const decoder = new TextDecoder();
  let buffer = "";
  let usage: Usage | null = null;
  let finish: string | null = null;
  let answered = false;
  let sawDone = false;
  let stray = ""; // lines that aren't events: some providers send an error this way mid-stream
  // A reply that ended unfinished is reported (and continued by streamChat), never passed off as complete.
  // Only for DevSpace's own route: your own endpoints and Ollama may not report how a reply ended.
  const check = () => {
    if (direct) return;
    const why = incompleteReason(finish, sawDone, stray, answered);
    if (why) throw why.resumable ? new IncompleteError(why.message, why.kind) : new Error(why.message);
  };
  try {
    for (;;) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await nextChunk();
      } catch (e) {
        if (signal?.aborted || e instanceof ThoughtTooLong || e instanceof ProviderError) throw e;
        throw new NetworkError(offline() ? "Network error: you went offline during the reply. Reconnect, then press Retry." : "Network error: the connection dropped during the reply. Press Retry.");
      }
      const { done, value } = chunk;
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = done ? "" : (lines.pop() ?? ""); // at the end, the last line counts even without a newline
      for (const line of lines) {
        const event = readEvent(line);
        if (event === DONE) { sawDone = true; check(); return; }
        if (!event) { if (!line.startsWith("data:") && !line.startsWith(":") && stray.length < 4000) stray += line; continue; }
        lastEvent = Date.now();
        if (event.usage) usage = event.usage;
        if (event.finish) finish = event.finish;
        if (event.thinking) { thinkingSince ||= Date.now(); onThinking?.(event.thinking); }
        if (event.text) {
          if (!answered) { answered = true; report(model, true); }
          yield event.text;
        }
      }
      if (done) { check(); return; }
    }
  } finally {
    reader.cancel().catch(() => {});
    if (usage) onUsage?.(usage);
    onFinish?.(finish);
    try {
      usageSink(model, usage);
    } catch {
      /* counting must never break a reply */
    }
  }
}

const DONE = Symbol("done");

type Event = { text?: string; thinking?: string; usage?: Usage; finish?: string };
const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);

/** One SSE line: text, usage or finish reason; DONE; or null to skip. Throws when the server reports an error mid-stream. */
export function readEvent(line: string): Event | typeof DONE | null {
  if (!line.startsWith("data:")) return null;
  const data = line.slice(5).trim();
  if (data === "[DONE]") return DONE;
  let json: { choices?: { delta?: { content?: unknown; reasoning?: unknown; reasoning_content?: unknown }; finish_reason?: unknown }[]; error?: unknown; usage?: Record<string, unknown> | null };
  try {
    json = JSON.parse(data);
  } catch {
    return null; // a partial or non-JSON line
  }
  if (json.error) {
    const msg = errorText(json.error) || "The model stopped with an error.";
    const code = typeof json.error === "object" && json.error && "code" in json.error ? Number((json.error as { code: unknown }).code) : NaN;
    if (CONTEXT_ERROR.test(msg)) throw new ContextLimitError(msg);
    if (code === 429 || /rate limit|resource exhausted|quota/i.test(msg)) throw new RateLimitError(msg, null);
    if (code >= 500 || /overloaded|unavailable|internal error/i.test(msg)) throw new ProviderError(msg);
    throw new Error(msg);
  }
  const out: Event = {};
  const text = json.choices?.[0]?.delta?.content;
  if (typeof text === "string" && text) out.text = text;
  const thinking = json.choices?.[0]?.delta?.reasoning ?? json.choices?.[0]?.delta?.reasoning_content;
  if (typeof thinking === "string" && thinking) out.thinking = thinking;
  const finish = json.choices?.[0]?.finish_reason;
  if (typeof finish === "string") out.finish = finish;
  if (json.usage && typeof json.usage === "object") {
    const u = { input: count(json.usage.prompt_tokens), output: count(json.usage.completion_tokens), total: count(json.usage.total_tokens) };
    if (u.input !== null || u.output !== null || u.total !== null) out.usage = u;
  }
  return out.text || out.thinking || out.finish || out.usage ? out : null;
}

function errorText(error: unknown): string {
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    const e = error as Record<string, unknown>;
    if (typeof e.message === "string") return e.message;
    // NVIDIA's own format: { status, title, detail }
    if (typeof e.detail === "string") return typeof e.title === "string" && e.title !== e.detail ? `${e.title}: ${e.detail}` : e.detail;
  }
  return "";
}

/** A short, readable reason from a failed response (OpenAI-style, Gemini-style or plain text). */
async function errorDetail(res: Response): Promise<string> {
  const raw = (await res.text().catch(() => "")).trim();
  if (!raw || raw.startsWith("<")) return ""; // empty or an HTML error page
  try {
    const json: unknown = JSON.parse(raw);
    const first = Array.isArray(json) ? json[0] : json;
    const text = first && typeof first === "object" ? errorText("error" in first ? first.error : first) : "";
    return text.slice(0, 300);
  } catch {
    return raw.slice(0, 300);
  }
}

/** One short non-streaming call, used for connection tests and summaries. */
export async function complete(req: Request): Promise<string> {
  let out = "";
  for await (const chunk of streamChat(req)) out = joinChunk(out, chunk);
  return out;
}
