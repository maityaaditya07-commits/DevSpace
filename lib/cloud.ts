// Cloud providers that run on the DevSpace server's own keys (set in .env.local), so every user gets their models
// without configuring anything. Server-only: keys never reach the browser. Every address is fixed here; a request
// can pick a provider and a model, never a URL.
import { MODEL_ID_LOOSE, NOT_CHAT } from "./nvidia";

export type CloudProvider = {
  id: string;
  name: string;
  env: string; // the environment variable holding its key
  base: string; // OpenAI-compatible base URL; "{account}" is filled from `account` below
  account?: { env: string; pattern: RegExp }; // a per-account part of the address, from the server's settings only
  models?: string[]; // a fixed list, for providers whose model list isn't OpenAI-style
  /** Which listed models to offer (default: every chat model it lists). */
  offer?: (id: string) => boolean;
  /**
   * For hosts whose free allowance depends on the account: an answer meaning "this account has no free allowance".
   * The catalog then asks one model for a single token (free) and offers nothing while that answer comes back.
   */
  noAllowance?: RegExp;
  /**
   * Off unless this server setting is "1": the provider is kept in the code but DevSpace never contacts it
   * (no model list, no checks, no chats). For hosts that currently give this account nothing free.
   */
  optIn?: string;
  /** Output tokens to ask for when the host's default is too low for long work (Groq stops at 3,072). */
  maxOutput?: number;
};

// Free only: each has a free tier (or free models) that needs an account but no payment. Paid-only hosts are left
// out on purpose. Limits are the providers' (requests per minute or per day); DevSpace never charges anything.
export const CLOUD: CloudProvider[] = [
  // Only its free models (":free"); everything else on OpenRouter costs money.
  { id: "openrouter", name: "OpenRouter", env: "OPENROUTER_API_KEY", base: "https://openrouter.ai/api/v1", offer: (id) => id.endsWith(":free") },
  { id: "groq", name: "Groq", env: "GROQ_API_KEY", base: "https://api.groq.com/openai/v1", maxOutput: 8192 }, // free plan: 8,000 tokens a minute
  { id: "cerebras", name: "Cerebras", env: "CEREBRAS_API_KEY", base: "https://api.cerebras.ai/v1" },
  { id: "sambanova", name: "SambaNova", env: "SAMBANOVA_API_KEY", base: "https://api.sambanova.ai/v1" },
  { id: "mistral", name: "Mistral", env: "MISTRAL_API_KEY", base: "https://api.mistral.ai/v1" },
  { id: "zai", name: "Z.ai (GLM)", env: "ZAI_API_KEY", base: "https://api.z.ai/api/paas/v4", offer: (id) => /-flash$/i.test(id), noAllowance: /insufficient balance|no resource package|recharge|"1113"/i, optIn: "ZAI_ENABLED" }, // only plain "-flash" models are free ("flashx" is paid). Off: the account had no free allowance (Dec 2026); set ZAI_ENABLED=1 to turn it back on
  { id: "cohere", name: "Cohere", env: "COHERE_API_KEY", base: "https://api.cohere.ai/compatibility/v1" },
  // Hugging Face's chat models are left out on purpose: they bill a tiny monthly credit on free accounts, so
  // offering ~100 of them would use it up quickly. HF_TOKEN is used for video only (lib/video.ts).
  // A free daily allowance (10,000 "neurons"). Its list of models isn't OpenAI-style, so the main free text models
  // are named here; a model Cloudflare drops simply fails its check and is dimmed.
  {
    id: "cloudflare",
    name: "Cloudflare Workers AI",
    env: "CLOUDFLARE_API_TOKEN",
    base: "https://api.cloudflare.com/client/v4/accounts/{account}/ai/v1",
    account: { env: "CLOUDFLARE_ACCOUNT_ID", pattern: /^[a-f0-9]{32}$/ },
    models: ["@cf/openai/gpt-oss-120b", "@cf/openai/gpt-oss-20b", "@cf/meta/llama-3.3-70b-instruct-fp8-fast", "@cf/qwen/qwen2.5-coder-32b-instruct", "@cf/mistralai/mistral-small-3.1-24b-instruct"],
  },
];

export const cloudKey = (p: CloudProvider, env: Record<string, string | undefined> = process.env) => env[p.env]?.trim() || "";
/** The provider's base address, or null when a required account part is missing or malformed. */
export function cloudBase(p: CloudProvider, env: Record<string, string | undefined> = process.env): string | null {
  if (!p.account) return p.base;
  const acct = env[p.account.env]?.trim() || "";
  return p.account.pattern.test(acct) ? p.base.replace("{account}", acct) : null;
}
/** False for a provider that is switched off (see `optIn`): nothing may contact it. */
export const cloudEnabled = (p: CloudProvider, env: Record<string, string | undefined> = process.env) => !p.optIn || env[p.optIn]?.trim() === "1";
export const configuredClouds = (env: Record<string, string | undefined> = process.env) => CLOUD.filter((p) => cloudEnabled(p, env) && cloudKey(p, env) && cloudBase(p, env));
export const cloudById = (id: unknown) => CLOUD.find((p) => p.id === id) ?? null;

export type CloudModel = { id: string; contextTokens: number | null };

/** A provider's /models answer → the chat models to offer. Handles both { data: [...] } and a bare array. */
export function cloudChatModels(p: CloudProvider, body: unknown): CloudModel[] {
  const list = Array.isArray(body) ? body : body && typeof body === "object" && Array.isArray((body as { data?: unknown }).data) ? (body as { data: unknown[] }).data : [];
  const seen = new Set<string>();
  const out: CloudModel[] = [];
  for (const m of list) {
    if (!m || typeof m !== "object") continue;
    const o = m as Record<string, unknown>;
    const id = typeof o.id === "string" ? o.id : "";
    if (!id || seen.has(id) || !MODEL_ID_LOOSE.test(id) || NOT_CHAT.test(id)) continue;
    if (typeof o.type === "string" && o.type !== "chat" && o.type !== "language") continue; // Together labels each model's kind
    if (p.offer && !p.offer(id)) continue;
    seen.add(id);
    const ctx = [o.context_length, o.context_window, o.max_model_len].find((v) => typeof v === "number" && v > 0) as number | undefined;
    out.push({ id, contextTokens: ctx ?? null });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

const HOUR = 3_600_000;
const catalogs = new Map<string, { at: number; models: CloudModel[] }>();

/** The provider's offered chat models (cached for an hour; the last good list, or empty, when it can't be reached). */
export async function cloudCatalog(p: CloudProvider, key: string, o: { fetcher?: typeof fetch; now?: () => number } = {}): Promise<CloudModel[]> {
  if (!cloudEnabled(p)) return []; // switched off: never contacted
  const now = (o.now ?? Date.now)();
  const cached = catalogs.get(p.id);
  if (cached && now - cached.at < HOUR) return cached.models;
  if (p.models) return p.models.map((id) => ({ id, contextTokens: null }));
  const base = cloudBase(p);
  if (!base) return [];
  try {
    const res = await (o.fetcher ?? fetch)(`${base}/models`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) return cached?.models ?? [];
    let models = cloudChatModels(p, await res.json());
    if (models.length && p.noAllowance && !(await hasAllowance(p, base, key, models[0].id, o.fetcher))) models = [];
    catalogs.set(p.id, { at: now, models }); // an empty list is remembered too, so the check runs at most hourly
    return models;
  } catch {
    return cached?.models ?? [];
  }
}

/** One single-token request to a free model: false only when the host says the account has no free allowance. */
async function hasAllowance(p: CloudProvider, base: string, key: string, model: string, fetcher?: typeof fetch): Promise<boolean> {
  try {
    const res = await (fetcher ?? fetch)(`${base}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({ model, messages: [{ role: "user", content: "Reply with OK." }], max_tokens: 1, stream: false }),
      signal: AbortSignal.timeout(20_000),
    });
    return res.ok || !p.noAllowance!.test(await res.text().catch(() => ""));
  } catch {
    return true; // a network problem says nothing about the allowance
  }
}

export const resetCloudCache = () => catalogs.clear();

/**
 * The same model on OpenRouter's free list as an NVIDIA catalog id, for failover ("nvidia/nemotron-3-ultra-550b-a55b"
 * → "nvidia/nemotron-3-ultra-550b-a55b:free"; OpenRouter may also use a shorter name). Its free variants run on
 * NVIDIA's servers too, but through OpenRouter's own account and queue, so they can answer when ours is turned away.
 */
export function openRouterTwin(nvidiaId: string, openRouterIds: string[]): string | null {
  const free = openRouterIds.filter((id) => id.startsWith("nvidia/") && id.endsWith(":free")).map((id) => id.slice(0, -":free".length));
  const base = free.find((id) => id === nvidiaId) ?? free.filter((id) => nvidiaId.startsWith(`${id}-`)).sort((a, b) => b.length - a.length)[0];
  return base ? `${base}:free` : null;
}

export { tasksOf } from "./tasks";
