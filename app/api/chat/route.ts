import { protect } from "@/lib/guard";
import { BUILTIN_MODELS, GEMMA_MODELS } from "@/lib/models";
import { cloudBase, cloudById, cloudCatalog, cloudEnabled, cloudKey, openRouterTwin } from "@/lib/cloud";
import { MODEL_ID_LOOSE, nvidiaBase, nvidiaCatalog, redactAccount, serverNvidiaKey } from "@/lib/nvidia";
import { resilientStream } from "@/lib/sse";

/** Long replies from thinking models can take minutes; 300 s is the most Vercel's free plan allows. */
export const maxDuration = 300;
const FIRST_RESPONSE_MS = 45_000; // twice that at High and Max, which ask for depth

// Fixed hosts only: this route never fetches a URL chosen by the client. NVIDIA's can be changed by the server's
// own configuration (NVIDIA_BASE_URL, for a self-hosted NIM), never by a request.
const endpoint = (provider: "gemini" | "nvidia") =>
  provider === "gemini" ? "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions" : `${nvidiaBase()}/chat/completions`;

export async function POST(req: Request) {
  const refused = await protect(req, "chat");
  if (refused) return refused;
  const body = await req.json().catch(() => null);
  const { provider, model, messages, apiKey, cloud, power, thinking } = body ?? {};

  if ((provider !== "gemini" && provider !== "nvidia" && provider !== "cloud") || typeof model !== "string" || !Array.isArray(messages)) {
    return new Response("Bad request", { status: 400 });
  }
  if (JSON.stringify(messages).length > 12_000_000) return new Response("Request too large", { status: 413 });

  const own = typeof apiKey === "string" && apiKey.trim() ? apiKey.trim() : "";
  // The shared Gemini key may only be used with allowlisted models. Your own key can use any model.
  if (provider === "gemini" && !own && ![...BUILTIN_MODELS, ...GEMMA_MODELS].some((m) => m.provider === "gemini" && m.id === model)) {
    return new Response("Model not allowed", { status: 400 });
  }
  if (provider === "nvidia" && !/^[\w.-]+\/[\w.:-]+$/.test(model)) return new Response("Bad model id", { status: 400 });

  // A cloud provider on the server's key: a fixed address, and only models it lists (and DevSpace offers).
  const cloudP = provider === "cloud" ? cloudById(cloud) : null;
  if (provider === "cloud") {
    if (!cloudP || !MODEL_ID_LOOSE.test(model)) return new Response("Bad request", { status: 400 });
    const ck = cloudKey(cloudP);
    if (!cloudEnabled(cloudP)) return new Response(`${cloudP.name} is switched off on this server`, { status: 403 });
    if (!ck || !cloudBase(cloudP)) return new Response(`${cloudP.name} isn't set up on this server`, { status: 401 });
    const listed = await cloudCatalog(cloudP, ck);
    if (listed.length && !listed.some((m) => m.id === model)) return new Response("Model not allowed", { status: 400 });
  }

  const key = cloudP ? cloudKey(cloudP) : own || (provider === "gemini" ? (model.startsWith("gemma-") ? process.env.GEMMA_API_KEY?.trim() || process.env.GEMINI_API_KEY : process.env.GEMINI_API_KEY) : serverNvidiaKey());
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
  let via = "";
  let target = { url: cloudP ? `${cloudBase(cloudP)}/chat/completions` : endpoint(provider as "gemini" | "nvidia"), key, model };
  // The power level as the model's own reasoning control, where one is known to work (measured: gpt-oss thinks
  // ~3.5x longer on "high" than "low"). Elsewhere the power level works through the system prompt only.
  let effort = typeof power === "string" ? reasoningEffort(target.model, thinking === false ? "low" : power) : null;
  // Nemotron on NVIDIA can think for minutes. Measured on olympiad problems: thinking off answers in ~10 s but
  // misses hard ones; thinking on solves them in ~95 s. So only Low turns it off, and a client retrying after a
  // think that ran into the host's time limit asks for it off (`thinking: false`) to answer within the limit.
  let thinkingOff = typeof power === "string" && !via && nemotronThinkingOff(provider, target.model, power, thinking === false);
  // A provider that hasn't started answering after this long is treated as down, so the request can move on to a
  // fallback instead of hanging until the platform's time limit. Only the wait for headers is capped, never the reply.
  const send = async (usage: boolean) => {
    const ctl = new AbortController();
    const stop = () => ctl.abort();
    req.signal.addEventListener("abort", stop, { once: true });
    const timer = setTimeout(stop, power === "high" || power === "max" ? FIRST_RESPONSE_MS * 2 : FIRST_RESPONSE_MS);
    try {
      return await sendOnce(usage, ctl.signal);
    } finally {
      clearTimeout(timer);
      req.signal.removeEventListener("abort", stop);
    }
  };
  const sendOnce = (usage: boolean, signal: AbortSignal) =>
    fetch(target.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${target.key}` },
      // include_usage: the provider's own token counts arrive in the last chunk (never estimated by DevSpace)
      body: JSON.stringify({ model: target.model, messages, stream: true, ...(usage ? { stream_options: { include_usage: true } } : {}), ...(effort ? { reasoning_effort: effort } : {}), ...(thinkingOff && target.url.includes("nvidia") ? { chat_template_kwargs: { enable_thinking: false } } : {}), ...(cloudP?.maxOutput && !via ? { max_tokens: cloudP.maxOutput } : {}) }),
      signal, // stop generating (and spending quota) when the user presses Stop or leaves
    });
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      upstream = await send(true);
      if (upstream.status === 400 && effort && /reasoning/i.test(await upstream.clone().text().catch(() => ""))) {
        effort = null; // this host doesn't take it: the power level still applies through the prompt
        upstream = await send(true);
      }
      if (upstream.status === 400 && thinkingOff && /chat_template|enable_thinking/i.test(await upstream.clone().text().catch(() => ""))) {
        thinkingOff = false; // this model doesn't take it
        upstream = await send(true);
      }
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
    upstream = new Response("Could not reach the model provider.", { status: 502 });
  }

  // NVIDIA still busy or failing after its retries: the same model through OpenRouter's free list, which reaches
  // NVIDIA through OpenRouter's own account and queue (needs a free OPENROUTER_API_KEY).
  const orKey = process.env.OPENROUTER_API_KEY?.trim() || "";
  if (provider === "nvidia" && !own && orKey && (upstream.status >= 500 || upstream.status === 429) && !req.signal.aborted) {
    const twin = openRouterTwin(model, (await cloudCatalog(cloudById("openrouter")!, orKey)).map((m) => m.id));
    if (twin) {
      await upstream.body?.cancel().catch(() => {});
      target = { url: "https://openrouter.ai/api/v1/chat/completions", key: orKey, model: twin };
      via = "openrouter";
      try {
        upstream = await send(true);
      } catch {
        if (req.signal.aborted) return new Response(null, { status: 499 });
        upstream = new Response("Could not reach the model provider.", { status: 502 });
      }
    }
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
  return new Response(upstream.ok && upstream.body ? resilientStream(upstream.body) : upstream.body, {
    status: upstream.status,
    headers: {
      "Content-Type": upstream.ok ? "text/event-stream" : (upstream.headers.get("Content-Type") ?? "text/plain"),
      "Cache-Control": "no-store",
      ...(via ? { "X-DevSpace-Via": via } : {}),
      ...(upstream.headers.get("Retry-After") ? { "Retry-After": upstream.headers.get("Retry-After")! } : {}),
    },
  });
}

/** Whether to switch Nemotron's hidden thinking off for this power level (NVIDIA's own API only). */
export function nemotronThinkingOff(provider: string, model: string, power: string, asked = false): boolean {
  return provider === "nvidia" && /nemotron/i.test(model) && (power === "low" || asked);
}

/** A model's own reasoning-effort setting for a power level, or null where none is known to work. */
export function reasoningEffort(model: string, power: string): "low" | "medium" | "high" | null {
  if (!/gpt-oss/i.test(model)) return null;
  return power === "low" ? "low" : power === "medium" ? "medium" : power === "high" || power === "max" ? "high" : null;
}
