import { BUILTIN_MODELS, GEMMA_MODELS } from "@/lib/models";
import { nvidiaBase, nvidiaCatalog, redactAccount, serverNvidiaKey } from "@/lib/nvidia";

// Fixed hosts only: this route never fetches a URL chosen by the client. NVIDIA's can be changed by the server's
// own configuration (NVIDIA_BASE_URL, for a self-hosted NIM), never by a request.
const endpoint = (provider: "gemini" | "nvidia") =>
  provider === "gemini" ? "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions" : `${nvidiaBase()}/chat/completions`;

export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  const { provider, model, messages, apiKey } = body ?? {};

  if ((provider !== "gemini" && provider !== "nvidia") || typeof model !== "string" || !Array.isArray(messages)) {
    return new Response("Bad request", { status: 400 });
  }
  if (JSON.stringify(messages).length > 12_000_000) return new Response("Request too large", { status: 413 });

  const own = typeof apiKey === "string" && apiKey.trim() ? apiKey.trim() : "";
  // The shared Gemini key may only be used with allowlisted models. Your own key can use any model.
  if (provider === "gemini" && !own && ![...BUILTIN_MODELS, ...GEMMA_MODELS].some((m) => m.provider === "gemini" && m.id === model)) {
    return new Response("Model not allowed", { status: 400 });
  }
  if (provider === "nvidia" && !/^[\w.-]+\/[\w.:-]+$/.test(model)) return new Response("Bad model id", { status: 400 });

  const key = own || (provider === "gemini" ? (model.startsWith("gemma-") ? process.env.GEMMA_API_KEY?.trim() || process.env.GEMINI_API_KEY : process.env.GEMINI_API_KEY) : serverNvidiaKey());
  if (!key) return new Response("Missing API key", { status: 401 });
  // The server's NVIDIA key may only be used with models NVIDIA lists for chat (or the built-in ones).
  // If the catalog endpoint timed out (empty list), allow valid model IDs so NVIDIA itself validates them.
  if (provider === "nvidia" && !own && !BUILTIN_MODELS.some((m) => m.id === model)) {
    const catalog = await nvidiaCatalog(key);
    if (catalog.length && !catalog.includes(model)) return new Response("Model not allowed", { status: 400 });
  }

  const sleep = (ms: number) =>
    new Promise<void>((resolve, reject) => {
      if (req.signal.aborted) return reject(new Error("aborted"));
      const t = setTimeout(resolve, ms);
      req.signal.addEventListener("abort", () => { clearTimeout(t); reject(new Error("aborted")); }, { once: true });
    });

  // TODO: per-user daily cap for the shared Gemini key (needs a database; see README).
  let upstream!: Response;
  const send = (usage: boolean) =>
    fetch(endpoint(provider), {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      // include_usage: the provider's own token counts arrive in the last chunk (never estimated by DevSpace)
      body: JSON.stringify({ model, messages, stream: true, ...(usage ? { stream_options: { include_usage: true } } : {}) }),
      signal: req.signal, // stop generating (and spending quota) when the user presses Stop or leaves
    });
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      upstream = await send(true);
      if (upstream.status === 400 && /stream_options|include_usage/i.test(await upstream.clone().text().catch(() => ""))) {
        upstream = await send(false);
      }
      if ((upstream.status === 502 || upstream.status === 503 || upstream.status === 504) && attempt < 2) {
        const ra = upstream.headers.get("retry-after");
        const raMs = ra && /^\d+$/.test(ra) ? Math.min(5000, Number(ra) * 1000) : 0;
        const delay = Math.max(raMs, Math.min(4000, 500 * 2 ** attempt) + Math.floor(Math.random() * 400));
        await upstream.body?.cancel().catch(() => {});
        await sleep(delay);
        continue;
      }
      break;
    }
  } catch {
    if (req.signal.aborted) return new Response(null, { status: 499 });
    return new Response("Could not reach the model provider.", { status: 502 });
  }

  // Errors keep the provider's content type so the client can show the provider's reason. With the server's own
  // key, identifiers of the server's account (NVIDIA names it in some errors) are removed first.
  if (!upstream.ok && !own) {
    const text = redactAccount(await upstream.text().catch(() => ""));
    return new Response(text, {
      status: upstream.status,
      headers: {
        "Content-Type": upstream.headers.get("Content-Type") ?? "text/plain",
        "Cache-Control": "no-store",
        ...(upstream.headers.get("Retry-After") ? { "Retry-After": upstream.headers.get("Retry-After")! } : {}),
      },
    });
  }
  return new Response(upstream.body, {
    status: upstream.status,
    headers: {
      "Content-Type": upstream.ok ? "text/event-stream" : (upstream.headers.get("Content-Type") ?? "text/plain"),
      "Cache-Control": "no-store",
      ...(upstream.headers.get("Retry-After") ? { "Retry-After": upstream.headers.get("Retry-After")! } : {}),
    },
  });
}
