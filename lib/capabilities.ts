// Finding out what a model can take, from the provider itself. Unknown stays unknown.
import type { Capabilities, Model } from "./models";
import type { Connections } from "./settings";

export type Detected = Capabilities & { note?: string };
const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : null);

/** Asks the provider. Gemini: model info (input/output limits). Ollama: the runtime window when set. Custom: the /models list. */
export async function detectCapabilities(model: Model, conn: Connections, fetcher: typeof fetch = (...a) => fetch(...a)): Promise<Detected> {
  const at = Date.now();
  try {
    // Cloud providers report context sizes in their model lists, which the server passes on.
    if (model.provider === "cloud") {
      const ctx = model.contextTokens ?? null;
      return { contextTokens: ctx, outputTokens: null, source: ctx ? "provider" : null, checkedAt: at, note: ctx ? undefined : "The provider's model list has no context size." };
    }
    if (model.provider === "gemini" || model.provider === "nvidia") {
      const res = await fetcher("/api/models", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ provider: model.provider, model: model.id, ...(model.provider === "gemini" && conn.geminiKey ? { apiKey: conn.geminiKey } : {}) }) });
      const j = (await res.json().catch(() => ({}))) as { contextTokens?: unknown; outputTokens?: unknown; note?: string };
      const ctx = n(j.contextTokens);
      return { contextTokens: ctx, outputTokens: n(j.outputTokens), source: ctx ? "provider" : null, checkedAt: at, note: j.note };
    }
    if (model.provider === "ollama") {
      const res = await fetcher(`${conn.localUrl.replace(/\/$/, "")}/api/show`, { method: "POST", body: JSON.stringify({ model: model.id }) });
      const j = (await res.json()) as { parameters?: string; model_info?: Record<string, unknown> };
      const numCtx = n(Number(/(?:^|\n)\s*num_ctx\s+(\d+)/.exec(j.parameters ?? "")?.[1]));
      const trained = n(Object.entries(j.model_info ?? {}).find(([k]) => k.endsWith(".context_length"))?.[1]);
      // The window Ollama actually uses is num_ctx; the trained length is only what the model could take.
      return { contextTokens: numCtx, outputTokens: null, source: numCtx ? "provider" : null, checkedAt: at, note: numCtx ? undefined : trained ? `Trained for ${trained.toLocaleString()} tokens, but Ollama's runtime window (num_ctx) isn't set for it, so the actual limit depends on your Ollama version and settings.` : "Ollama did not report a context size." };
    }
    if (model.provider === "custom") {
      const ep = conn.endpoints.find((e) => e.id === model.endpoint);
      if (!ep?.url) return { contextTokens: null, outputTokens: null, source: null, checkedAt: at, note: "This model's connection was removed." };
      const res = await fetcher(`${ep.url.replace(/\/$/, "")}/models`, { headers: ep.key ? { Authorization: `Bearer ${ep.key}` } : {} });
      const j = (await res.json()) as { data?: Record<string, unknown>[] };
      const entry = j.data?.find((m) => m.id === model.id);
      const ctx = n(entry?.context_length) ?? n(entry?.max_model_len) ?? n(entry?.context_window);
      return { contextTokens: ctx, outputTokens: n((entry?.top_provider as Record<string, unknown> | undefined)?.max_completion_tokens), source: ctx ? "provider" : null, checkedAt: at, note: ctx ? undefined : "The endpoint's model list has no context size." };
    }
  } catch {
    return { contextTokens: null, outputTokens: null, source: null, checkedAt: at, note: "The provider could not be asked." };
  }
  return { contextTokens: null, outputTokens: null, source: null, checkedAt: at };
}
