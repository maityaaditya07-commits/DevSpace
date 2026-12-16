/** cloud: a provider running on the DevSpace server's key (lib/cloud.ts); its id is in `endpoint`. */
export type Provider = "gemini" | "nvidia" | "ollama" | "custom" | "cloud";
export type Task = "reasoning" | "coding" | "vision" | "fast" | "long";
/** endpoint: for "custom" models, the id of the connection (Settings › Connections) that serves it. */
/**
 * How a choice of model is saved. Your own connections can offer a model with the same name as NVIDIA's (or each
 * other's), so theirs include the connection: "custom:openrouter:qwen/qwen4-35b-a3b". Others keep the plain id.
 */
export const pickId = (m: Model) => (m.provider === "custom" || m.provider === "cloud" ? `${m.provider}:${m.endpoint ?? ""}:${m.id}` : m.id);
/** The model a saved choice means. Plain ids saved before connections had their own still find their model. */
export const findModel = (models: Model[], id: string | null | undefined): Model | null =>
  id ? (models.find((m) => pickId(m) === id) ?? models.find((m) => m.id === id) ?? null) : null;
/** tasks: what the model is suited to (lib/cloud.ts tasksOf). contextTokens: only when the provider reported it. */
export type Model = { id: string; label: string; provider: Provider; note: string; vision?: boolean; endpoint?: string; tasks?: Task[]; contextTokens?: number | null };

// Verify against build.nvidia.com and ai.google.dev: IDs change often. NVIDIA IDs can also be added in Settings.
export const BUILTIN_MODELS: Model[] = [
  { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash Lite", provider: "gemini", note: "Free default, fast, sees images", vision: true },
  { id: "nvidia/nemotron-3.5-super-vl-120b-a12b", label: "Nemotron 3.5 Super 120B", provider: "nvidia", note: "NVIDIA, agentic reasoning and vision", vision: true },
  { id: "nvidia/nemotron-3.5-lightning-30b-a3b", label: "Nemotron 3.5 Lightning 30B", provider: "nvidia", note: "NVIDIA, fast and light" },
  { id: "nvidia/nemotron-3-ultra-550b-a55b", label: "Nemotron 3 Ultra 550B", provider: "nvidia", note: "NVIDIA, largest" },
];

// More free models on the same Google AI Studio key. Tested on the free tier 2026-12-15: each answered a question
// with a known answer. (Gemma 3 and Gemini 2.5 Flash were retired for new keys, so they're gone.)
export const GEMMA_MODELS: Model[] = [
  { id: "gemini-3-flash-preview", label: "Gemini 3 Flash", provider: "gemini", note: "Google, free tier, stronger reasoning, sees images", vision: true },
  { id: "gemini-3.1-flash-lite", label: "Gemini 3.1 Flash Lite", provider: "gemini", note: "Google, free tier, fastest", vision: true },
  { id: "gemini-flash-lite-latest", label: "Gemini Flash Lite (latest)", provider: "gemini", note: "Google, free tier, always the newest Lite", vision: true },
  { id: "gemma-4-31b-it", label: "Gemma 4 31B", provider: "gemini", note: "Google Gemma 4, open weights, free tier (slow: ~30 s)" },
];

export const POWER = [
  { id: "low", label: "Low", hint: "Quick, brief answers" },
  { id: "medium", label: "Medium", hint: "Balanced" },
  { id: "high", label: "High", hint: "Careful reasoning" },
  { id: "max", label: "Max", hint: "Deepest, slowest" },
] as const;
export type Power = (typeof POWER)[number]["id"];

// Applied through the system prompt so it works the same on every provider.
export const POWER_PROMPT: Record<Power, string> = {
  low: "Be brief. Answer directly with minimal reasoning.",
  medium: "",
  high: "Think the problem through carefully before answering, and show the key reasoning steps concisely.",
  max: "Reason very carefully and thoroughly. Consider edge cases and alternatives, and double-check your answer before finalising it.",
};

// ---------------------------------------------------------------- capabilities (separate from names)

/** How DevSpace uses a model when routing: light (fast, cheap jobs), standard, strong (hard reasoning). */
export type Tier = "light" | "standard" | "strong";

/**
 * What is known about a model. A number is only filled in when it came from the provider (its model info) or
 * from you in Settings; otherwise it is null ("unknown"), never guessed.
 */
export type Capabilities = { contextTokens: number | null; outputTokens: number | null; source: "provider" | "user" | null; checkedAt?: number };
export const UNKNOWN_CAPS: Capabilities = { contextTokens: null, outputTokens: null, source: null };

/**
 * Routing tiers for the built-in models. These are DevSpace's defaults, taken from how the providers describe the
 * models (a "Lite"/"Lightning" model is the light one, "Ultra" the strongest), not measurements. Change them in Settings.
 */
export const DEFAULT_TIERS: Record<string, Tier> = {
  "gemini-3.5-flash-lite": "light",
  "gemini-3-flash-preview": "standard",
  "gemini-3.1-flash-lite": "light",
  "gemini-flash-lite-latest": "light",
  "gemma-4-31b-it": "standard",
  "nvidia/nemotron-3.5-lightning-30b-a3b": "light",
  "nvidia/nemotron-3.5-super-vl-120b-a12b": "standard",
  "nvidia/nemotron-3-ultra-550b-a55b": "strong",
};
