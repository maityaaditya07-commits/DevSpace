// NVIDIA on the server: which endpoint to call, and which chat models NVIDIA's catalog offers.
// Used only by route handlers: the server key (NVIDIA_API_KEY) never reaches the browser.

/** NVIDIA's hosted API. A self-hosted NIM endpoint can replace it with NVIDIA_BASE_URL (set by whoever runs the server). */
export const NVIDIA_DEFAULT_URL = "https://integrate.api.nvidia.com/v1";

export function nvidiaBase(env: Record<string, string | undefined> = process.env): string {
  const url = env.NVIDIA_BASE_URL?.trim();
  return url && /^https?:\/\/[^\s/]+(\/[^\s]*)?$/.test(url) ? url.replace(/\/+$/, "") : NVIDIA_DEFAULT_URL;
}

/** Removes account and function identifiers from a provider error, e.g. "Not found for account 'abc…'". */
export const redactAccount = (text: string) =>
  text.replace(/(account|org(?:anization)?|function(?: id)?)\s*'[^']{6,}'/gi, "$1 (hidden)").replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "(id hidden)");

export const serverNvidiaKey = (env: Record<string, string | undefined> = process.env) => env.NVIDIA_API_KEY?.trim() || "";

// The catalog also lists embedding, reranking, safety, speech, vision-only and science models; they can't chat.
// Also excluded after testing: qubit-calibration models, code-completion base models (StarCoder) and routing
// classifiers ("decider"), which answer chat requests badly or not at all.
export const NOT_CHAT = /embed|rerank|retriev|reward|guard|safety|content-?safety|topic-control|pii|clip|ocr|parse|detect|segment|grounding|asr|tts|riva|whisper|canary|parakeet|audio|diffusion|flux|sdxl|stable-|cosmos|fourcastnet|esm\d|alphafold|molmim|genmol|diffdock|deplot|paddle|vista|vila|neva|kosmos|fuyu|paligemma|streampetr|bevformer|sparsedrive|usdcode|usdsearch|corrdiff|nemoretriever|nv-embed|bge-|e5-|arctic-embed|snowflake|calibration|starcoder|decider|transcribe|toolcall|orpheus|playai/i;
export const MODEL_ID = /^[\w.-]+\/[\w.:-]+$/;
/** Other providers' ids: with or without an owner ("llama-3.3-70b-versatile", "org/model:variant"). */
export const MODEL_ID_LOOSE = /^[\w.@+-]+(\/[\w.:@+-]+){0,2}$/;

/** The catalog's chat models: NVIDIA's own first, then the others it hosts, alphabetically. */
export function chatModels(ids: unknown[]): string[] {
  const ok = [...new Set(ids.filter((id): id is string => typeof id === "string" && MODEL_ID.test(id) && !NOT_CHAT.test(id)))];
  return ok.sort((a, b) => Number(b.startsWith("nvidia/")) - Number(a.startsWith("nvidia/")) || a.localeCompare(b));
}

const HOUR = 3_600_000;
let cache: { at: number; base: string; ids: string[] } | null = null;

/** The chat models the NVIDIA endpoint lists right now (cached for an hour; an empty list when it can't be reached). */
export async function nvidiaCatalog(key: string, o: { fetcher?: typeof fetch; now?: () => number; base?: string } = {}): Promise<string[]> {
  const now = (o.now ?? Date.now)();
  const base = o.base ?? nvidiaBase();
  if (cache && cache.base === base && now - cache.at < HOUR) return cache.ids;
  try {
    const res = await (o.fetcher ?? fetch)(`${base}/models`, { headers: key ? { Authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(25_000) });
    if (!res.ok) return cache?.base === base ? cache.ids : [];
    const body = (await res.json()) as { data?: { id?: unknown }[] };
    const ids = chatModels((body.data ?? []).map((m) => m.id));
    if (ids.length) cache = { at: now, base, ids };
    return ids;
  } catch {
    return cache?.base === base ? cache.ids : [];
  }
}

export const resetNvidiaCache = () => { cache = null; };

// ---------------------------------------------------------------- health: which models answer right now

export type Health = { state: "ok" | "down" | "unknown"; reason?: string; checkedAt: number; retryAfterMs?: number };

/** Plain-language reason for a failed probe; null when the failure says nothing about the model (rate limits). */
export function healthReason(status: number, detail: string): { state: Health["state"]; reason?: string } {
  if (status === 429) return { state: "unknown", reason: "Rate limited while checking" };
  if (/DEGRADED/i.test(detail)) return { state: "down", reason: "Paused by the provider (degraded)" };
  if (status === 404) return { state: "down", reason: "Not offered to this server's key" };
  if (status === 401 || status === 403) return { state: "down", reason: "The server's key was refused" };
  if (status === 503 || status === 502 || /overloaded|unavailable/i.test(detail)) return { state: "down", reason: "Overloaded right now" };
  // Anything else (a 400 for the tiny probe itself, a 500) doesn't show the model can't serve real requests.
  return { state: "unknown", reason: `Check answered ${status}` };
}

/**
 * One tiny request (a single output token). Only the answer's status matters, not its text.
 * Fair to busy and slow models: an "overloaded" answer is asked once more after a short pause and, if it stays,
 * remembered for 5 minutes only; slow models get 60 s (tested: Step 5 takes 25-45 s to its first token).
 */
export async function probeModel(url: string, key: string, model: string, o: { fetcher?: typeof fetch; timeoutMs?: number; now?: () => number; retryDelayMs?: number } = {}): Promise<Health> {
  const now = (o.now ?? Date.now)();
  const timeoutMs = o.timeoutMs ?? 60_000;
  const once = () =>
    (o.fetcher ?? fetch)(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({ model, messages: [{ role: "user", content: "Reply with OK." }], max_tokens: 1, stream: false }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  try {
    let res = await once();
    if (res.status === 503 || res.status === 502) {
      await new Promise((r) => setTimeout(r, o.retryDelayMs ?? 3000));
      res = await once();
    }
    if (res.ok) return { state: "ok", checkedAt: now };
    const h = healthReason(res.status, (await res.text().catch(() => "")).slice(0, 500));
    // Busy is temporary: checked again in 5 minutes instead of 30.
    return { ...h, checkedAt: now, ...(h.reason === "Overloaded right now" ? { retryAfterMs: 5 * 60_000 } : {}) };
  } catch (e) {
    const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    // Down, but only remembered briefly (see TTL): a cold start or a network blip passes.
    return { state: timedOut ? "down" : "unknown", reason: timedOut ? `No answer within ${Math.round(timeoutMs / 1000)} s` : "Could not reach the provider", checkedAt: now, retryAfterMs: 5 * 60_000 };
  }
}

const HEALTH_TTL = 30 * 60_000; // definite answers: it works, or the provider said why it can't
const UNKNOWN_TTL = 3 * 60_000; // rate limits and unclear answers: asked again soon, not on every page load
const MAX_PER_ROUND = 40; // the catalog can grow; never spend more than this many requests in one round
const ttl = (h: Health) => h.retryAfterMs ?? (h.state === "unknown" ? UNKNOWN_TTL : HEALTH_TTL);
const health = new Map<string, Health>();
const inflight = new Map<string, Promise<Health>>();

/**
 * Health of each model, probing at most `concurrency` at a time and at most 40 per round. Definite answers are kept
 * for 30 minutes, timeouts for 5, rate limits and unclear answers for 3. Once the provider rate-limits a probe the
 * round stops, so checking never eats the quota real chats need. Several callers at once share the same probes.
 */
export async function checkHealth(jobs: { id: string; url: string; key: string; model?: string }[], o: { fetcher?: typeof fetch; now?: () => number; concurrency?: number; timeoutMs?: number } = {}): Promise<Record<string, Health>> {
  const now = (o.now ?? Date.now)();
  const out: Record<string, Health> = {};
  const todo = jobs.filter((j) => {
    const h = health.get(j.id);
    if (h && now - h.checkedAt < ttl(h)) {
      out[j.id] = h;
      return false;
    }
    return true;
  });
  for (const j of todo.splice(MAX_PER_ROUND)) out[j.id] = health.get(j.id) ?? { state: "unknown", reason: "Not checked yet", checkedAt: now };
  let next = 0;
  let limited = false;
  const worker = async () => {
    while (next < todo.length) {
      const j = todo[next++];
      if (limited) {
        out[j.id] = health.get(j.id) ?? { state: "unknown", reason: "Not checked: the provider is rate limiting", checkedAt: now };
        continue;
      }
      let p = inflight.get(j.id);
      if (!p) {
        p = probeModel(j.url, j.key, j.model ?? j.id, o).then((h) => { health.set(j.id, h); return h; }).finally(() => inflight.delete(j.id));
        inflight.set(j.id, p);
      }
      out[j.id] = await p;
      if (out[j.id].reason === "Rate limited while checking") limited = true;
    }
  };
  await Promise.all(Array.from({ length: Math.min(o.concurrency ?? 3, todo.length) }, worker));
  return out;
}

export const resetHealth = () => { health.clear(); inflight.clear(); };
