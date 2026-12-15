// Your own model connections: any number of OpenAI-compatible endpoints (cloud services or servers on this
// computer), plus your own Gemini key and Ollama. Pure functions: no React, no storage, so they can be tested.
// NVIDIA needs nothing from you: the DevSpace server holds its key.

export type Endpoint = {
  id: string;
  name: string; // shown in the model menu, e.g. "OpenRouter"
  url: string; // base URL ending in /v1 (or wherever /chat/completions lives)
  key: string; // stays in this browser; sent only to this endpoint
  models: string[]; // the models from it that appear in the model menu
};

export type Connections = {
  geminiKey: string; // optional: use your own quota instead of the shared one
  endpoints: Endpoint[];
  localUrl: string; // Ollama
  serviceUrl: string; // the DevSpace local service
  serviceToken: string;
};

export const DEFAULT_CONNECTIONS: Connections = {
  geminiKey: "",
  endpoints: [],
  localUrl: "http://localhost:11434",
  serviceUrl: "http://127.0.0.1:4317",
  serviceToken: "",
};

/** Starting points for common services. All speak the OpenAI chat format; you still bring the key. */
export const PRESETS: { name: string; url: string; local?: boolean; keyless?: boolean }[] = [
  { name: "OpenRouter", url: "https://openrouter.ai/api/v1" },
  { name: "Groq", url: "https://api.groq.com/openai/v1" },
  { name: "Together AI", url: "https://api.together.xyz/v1" },
  { name: "Mistral", url: "https://api.mistral.ai/v1" },
  { name: "DeepSeek", url: "https://api.deepseek.com/v1" },
  { name: "OpenAI", url: "https://api.openai.com/v1" },
  { name: "LM Studio", url: "http://localhost:1234/v1", local: true, keyless: true },
  { name: "llama.cpp server", url: "http://localhost:8080/v1", local: true, keyless: true },
  { name: "vLLM", url: "http://localhost:8000/v1", local: true, keyless: true },
];

const str = (v: unknown, fallback = "") => (typeof v === "string" ? v : fallback);
export const MODEL_NAME = /^[\w.:/@+-]{1,200}$/;
const cleanModels = (v: unknown) => [...new Set((Array.isArray(v) ? v : []).filter((m): m is string => typeof m === "string" && MODEL_NAME.test(m.trim())).map((m) => m.trim()))];

/** A valid http(s) base URL without a trailing slash, or "" when it isn't one. */
export function cleanUrl(url: string): string {
  const u = url.trim().replace(/\/+$/, "");
  try {
    const p = new URL(u);
    return p.protocol === "http:" || p.protocol === "https:" ? u : "";
  } catch {
    return "";
  }
}

/** Unique, readable id for a new endpoint ("openrouter", "openrouter-2"). */
export function endpointId(name: string, taken: string[]): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "endpoint";
  if (!taken.includes(base)) return base;
  for (let n = 2; ; n++) if (!taken.includes(`${base}-${n}`)) return `${base}-${n}`;
}

/**
 * Saved settings in any earlier format → the current one. Version 1 had one custom endpoint (customUrl, customKey,
 * customModel) and a personal NVIDIA key; the key is dropped (the server's is used), the endpoint becomes the first.
 */
export function migrateConnections(raw: unknown): Connections {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const endpoints: Endpoint[] = [];
  for (const e of Array.isArray(r.endpoints) ? r.endpoints : []) {
    if (!e || typeof e !== "object") continue;
    const o = e as Record<string, unknown>;
    const id = str(o.id);
    if (!/^[a-z0-9-]{1,60}$/.test(id) || endpoints.some((x) => x.id === id)) continue;
    endpoints.push({ id, name: str(o.name, id).slice(0, 60) || id, url: str(o.url), key: str(o.key), models: cleanModels(o.models) });
  }
  const oldUrl = str(r.customUrl).trim();
  const oldModel = str(r.customModel).trim();
  if (oldUrl && !endpoints.length) {
    endpoints.push({ id: "custom", name: "Custom", url: oldUrl, key: str(r.customKey), models: oldModel && MODEL_NAME.test(oldModel) ? [oldModel] : [] });
  }
  return {
    geminiKey: str(r.geminiKey),
    endpoints,
    localUrl: str(r.localUrl, DEFAULT_CONNECTIONS.localUrl) || DEFAULT_CONNECTIONS.localUrl,
    serviceUrl: str(r.serviceUrl, DEFAULT_CONNECTIONS.serviceUrl) || DEFAULT_CONNECTIONS.serviceUrl,
    serviceToken: str(r.serviceToken),
  };
}

/** True when saved settings still hold an old field (including a personal NVIDIA key that should not be kept). */
export const needsMigration = (raw: unknown) =>
  !!raw && typeof raw === "object" && ["nvidiaKey", "nvidiaModels", "customUrl", "customKey", "customModel"].some((k) => k in (raw as object));

/** The model names an OpenAI-compatible /models answer lists (chat or not: the endpoint decides what it serves). */
export function listedModels(body: unknown): string[] {
  const data = body && typeof body === "object" && Array.isArray((body as { data?: unknown }).data) ? (body as { data: unknown[] }).data : [];
  return cleanModels(data.map((m) => (m && typeof m === "object" ? (m as { id?: unknown }).id : null))).sort((a, b) => a.localeCompare(b));
}
