import { connection } from "next/server";
import { BUILTIN_MODELS } from "@/lib/models";
import { nvidiaCatalog, serverNvidiaKey } from "@/lib/nvidia";

/**
 * What this server offers without a key of your own: which shared keys are configured (yes or no, never the keys)
 * and the chat models NVIDIA's catalog lists.
 */
export async function GET() {
  await connection(); // per request: the configuration and the catalog are read when asked, not at build time
  const nvidia = serverNvidiaKey();
  return Response.json({ gemini: !!process.env.GEMINI_API_KEY?.trim(), nvidia: !!nvidia, nvidiaModels: await nvidiaCatalog(nvidia) }, { headers: { "Cache-Control": "no-store" } });
}

// Model limits as the provider reports them. Fixed host only; the shared key only for allowlisted models.
export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  const { provider, model, apiKey } = body ?? {};
  if (provider !== "gemini" || typeof model !== "string" || !/^[\w.-]+$/.test(model)) {
    return Response.json({ contextTokens: null, outputTokens: null, note: "This provider does not report limits through its API." });
  }
  const own = typeof apiKey === "string" && apiKey.trim() ? apiKey.trim() : "";
  if (!own && !BUILTIN_MODELS.some((m) => m.provider === "gemini" && m.id === model)) return new Response("Model not allowed", { status: 400 });
  const key = own || process.env.GEMINI_API_KEY;
  if (!key) return new Response("Missing API key", { status: 401 });
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}`, { headers: { "x-goog-api-key": key }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return Response.json({ contextTokens: null, outputTokens: null, note: `The provider answered ${res.status}.` });
    const info = (await res.json()) as { inputTokenLimit?: unknown; outputTokenLimit?: unknown };
    const n = (v: unknown) => (typeof v === "number" && v > 0 ? v : null);
    return Response.json({ contextTokens: n(info.inputTokenLimit), outputTokens: n(info.outputTokenLimit) });
  } catch {
    return Response.json({ contextTokens: null, outputTokens: null, note: "Could not reach the provider." });
  }
}
