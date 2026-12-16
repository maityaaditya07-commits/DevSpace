// Media providers: images, video, speech and transcription with FREE services only. Server-only: keys stay here,
// every address is fixed, and a request can only pick a provider by id. A failed request is reported, never
// switched to another kind of media or to a paid service.
//
// Tested live 2026-12-15:
//  - Pollinations' anonymous image model (Sana): works without a key; ~1 image a minute per network; small watermark.
//  - Gemini 2.5 Flash TTS (free AI Studio tier): works.
//  - Gemini transcription (gemini-3.5-transcribe, gemini-transcribe-1, flash-lite): all transcribed a sample exactly.
//  - Gemini image models, Lyria music: quota 0 on the free tier. No Veo (video) model is offered to free keys.
//  - Hugging Face ZeroGPU Spaces (LTX-Video, CogVideoX): reachable, but anonymous jobs are refused; a free HF token
//    is needed. Not verified without one.
import { cloudBase, cloudById, cloudKey } from "./cloud";

export type Capability = "image" | "text-to-video" | "image-to-video" | "text-to-speech" | "speech-to-text";
export type Cost = "free" | "free-tier" | "free-daily-allowance";
export type Env = Record<string, string | undefined>;

export type MediaProvider = {
  id: string;
  name: string; // the model, as users see it
  host: string; // who runs it
  capabilities: Capability[];
  cost: Cost; // never paid: paid-only services are not listed at all
  auth: string[]; // environment variables it needs (empty: none)
  models: string[];
  endpoint: string; // fixed address (account parts filled from the server's settings)
  note: string;
  verified: boolean; // a real request succeeded in testing
};

export const MEDIA_PROVIDERS: MediaProvider[] = [
  { id: "cloudflare-flux", name: "FLUX.1 schnell", host: "Cloudflare Workers AI", capabilities: ["image"], cost: "free-daily-allowance", auth: ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN"], models: ["@cf/black-forest-labs/flux-1-schnell"], endpoint: "https://api.cloudflare.com/client/v4/accounts/{account}/ai/run", note: "Free daily allowance, no watermark", verified: false },
  { id: "pollinations", name: "Sana", host: "Pollinations", capabilities: ["image"], cost: "free", auth: [], models: ["sana"], endpoint: "https://image.pollinations.ai/prompt", note: "Free with no key; small watermark; about 1 image a minute per network", verified: true },
  { id: "hf-ltx-video", name: "LTX-Video", host: "Hugging Face (Lightricks' Space, ZeroGPU)", capabilities: ["text-to-video", "image-to-video"], cost: "free-tier", auth: ["HF_TOKEN"], models: ["Lightricks/ltx-video-distilled"], endpoint: "https://lightricks-ltx-video-distilled.hf.space", note: "Free daily GPU quota of a Hugging Face account; 2-second clips; can queue", verified: false },
  { id: "hf-cogvideox", name: "CogVideoX-5B", host: "Hugging Face (Z.ai's Space, ZeroGPU)", capabilities: ["text-to-video", "image-to-video"], cost: "free-tier", auth: ["HF_TOKEN"], models: ["zai-org/CogVideoX-5B-Space"], endpoint: "https://zai-org-cogvideox-5b-space.hf.space", note: "Free daily GPU quota of a Hugging Face account; 6-second clips; slow", verified: false },
  { id: "gemini-tts", name: "Gemini Flash TTS", host: "Google AI Studio", capabilities: ["text-to-speech"], cost: "free-tier", auth: ["GEMINI_API_KEY"], models: ["gemini-2.5-flash-preview-tts"], endpoint: "https://generativelanguage.googleapis.com/v1beta/models", note: "Free tier; 8 voices", verified: true },
  { id: "gemini-transcribe", name: "Gemini Transcribe", host: "Google AI Studio", capabilities: ["speech-to-text"], cost: "free-tier", auth: ["GEMINI_API_KEY"], models: ["gemini-3.5-transcribe", "gemini-transcribe-1", "gemini-3.1-flash-lite"], endpoint: "https://generativelanguage.googleapis.com/v1beta/models", note: "Free tier; many languages", verified: true },
  { id: "groq-whisper", name: "Whisper large v3 turbo", host: "Groq", capabilities: ["speech-to-text"], cost: "free-tier", auth: ["GROQ_API_KEY"], models: ["whisper-large-v3-turbo"], endpoint: "https://api.groq.com/openai/v1/audio/transcriptions", note: "Free tier; open-weight Whisper", verified: false },
];

export const providerById = (id: string) => MEDIA_PROVIDERS.find((p) => p.id === id) ?? null;

/** True when every setting it needs is present (and well-formed). */
export function configured(p: MediaProvider, e: Env = process.env): boolean {
  if (p.id === "cloudflare-flux") {
    const cf = cloudById("cloudflare")!;
    return !!(cloudKey(cf, e) && cloudBase(cf, e));
  }
  return p.auth.every((k) => !!e[k]?.trim());
}

// ---------------------------------------------------------------- health (what recent requests showed)

export type Health = { state: "ok" | "rate-limited" | "unavailable" | "unknown"; reason?: string; until?: number; at?: number };
const health = new Map<string, Health>();

/** Records a request's outcome. Rate limits and outages are remembered briefly, so the menu can say so. */
export function recordOutcome(id: string, outcome: "ok" | "rate-limited" | "unavailable", reason?: string, retryAfterMs?: number, now = Date.now()) {
  const until = outcome === "ok" ? undefined : now + (retryAfterMs ?? (outcome === "rate-limited" ? 60_000 : 5 * 60_000));
  health.set(id, { state: outcome, reason, until, at: now });
}
export function healthOf(id: string, now = Date.now()): Health {
  const h = health.get(id);
  if (!h) return { state: "unknown" };
  if (h.until && now > h.until) return { state: "unknown" };
  return h;
}
export const resetMediaHealth = () => health.clear();

/** For the menu: every capability's providers, with whether each can be used right now and why not. */
export type MediaOption = MediaProvider & { status: "available" | "needs-config" | "rate-limited" | "unavailable"; reason?: string; retryAt?: number };
export function mediaOptions(e: Env = process.env, now = Date.now()): MediaOption[] {
  // `endpoint` holds no secret (accounts are filled in later), but it's of no use to the browser either.
  return MEDIA_PROVIDERS.map((p) => {
    if (!configured(p, e)) return { ...p, endpoint: "", status: "needs-config", reason: `Needs ${p.auth.join(" and ")} on the server (free account)` };
    const h = healthOf(p.id, now);
    if (h.state === "rate-limited") return { ...p, endpoint: "", status: "rate-limited", reason: h.reason ?? "Free-tier limit reached", retryAt: h.until };
    if (h.state === "unavailable") return { ...p, endpoint: "", status: "unavailable", reason: h.reason ?? "Temporarily unavailable", retryAt: h.until };
    return { ...p, endpoint: "", status: "available" };
  });
}

export class MediaError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** Raw 16-bit mono PCM (what Gemini's speech returns) → a WAV file any browser plays. */
export function pcmToWav(pcm: Uint8Array, sampleRate = 24_000): Uint8Array {
  const out = new Uint8Array(44 + pcm.length);
  const v = new DataView(out.buffer);
  const text = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  text(0, "RIFF");
  v.setUint32(4, 36 + pcm.length, true);
  text(8, "WAVE");
  text(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  text(36, "data");
  v.setUint32(40, pcm.length, true);
  out.set(pcm, 44);
  return out;
}

const b64 = (s: string) => Uint8Array.from(Buffer.from(s, "base64"));
export const VOICES = ["Kore", "Puck", "Charon", "Fenrir", "Aoede", "Leda", "Orus", "Zephyr"] as const;
const retryAfter = (res: Response) => {
  const v = res.headers.get("retry-after");
  return v && /^\d+$/.test(v) ? Number(v) * 1000 : undefined;
};

/** Checks a request against a provider: known, offers this capability, configured. */
export function usable(id: string, capability: Capability, e: Env = process.env): MediaProvider {
  const p = providerById(id);
  if (!p || !p.capabilities.includes(capability)) throw new MediaError("Unknown option.", 400);
  if (!configured(p, e)) throw new MediaError(`${p.name} needs ${p.auth.join(" and ")} on the server (a free account).`, 409);
  return p;
}

/**
 * Creates an image with the chosen option, and when that one is limited or down, with the next image option that
 * is set up and not known to be failing. `by` names the one that made it. User errors (bad prompt) never hop.
 */
export async function createImage(req: { option: string; prompt: string }, o: { fetcher?: typeof fetch; signal?: AbortSignal; e?: Env; now?: number } = {}): Promise<{ bytes: Uint8Array; type: string; by: string }> {
  const e = o.e ?? process.env;
  const others = mediaOptions(e, o.now).filter((x) => x.id !== req.option && x.capabilities.includes("image") && x.status === "available");
  const order = [req.option, ...others.map((x) => x.id)];
  let first: unknown;
  for (const id of order) {
    try {
      const made = await createMedia({ option: id, prompt: req.prompt }, o);
      return { ...made, by: providerById(id)!.name };
    } catch (err) {
      if (o.signal?.aborted || !(err instanceof MediaError) || err.status < 409 || err.status === 413) throw err;
      first ??= err;
    }
  }
  throw first;
}

/** Creates one image or one speech clip. Returns the bytes and their type. */
export async function createMedia(req: { option: string; prompt: string; voice?: string }, o: { fetcher?: typeof fetch; signal?: AbortSignal; e?: Env } = {}): Promise<{ bytes: Uint8Array; type: string }> {
  const f = o.fetcher ?? fetch;
  const e = o.e ?? process.env;
  const prompt = req.prompt.trim();
  if (!prompt) throw new MediaError("Describe what to create.", 400);
  if (prompt.length > 2000) throw new MediaError("Keep the description under 2,000 characters.", 413);
  const p = providerById(req.option);
  if (!p || !(p.capabilities.includes("image") || p.capabilities.includes("text-to-speech"))) throw new MediaError("Unknown option.", 400);
  if (!configured(p, e)) throw new MediaError(`${p.name} isn't available: it needs ${p.auth.join(" and ")} on the server (a free account).`, 409);
  const signal = o.signal ? AbortSignal.any([o.signal, AbortSignal.timeout(150_000)]) : AbortSignal.timeout(150_000);
  const fail = (outcome: "rate-limited" | "unavailable", message: string, status: number, after?: number) => {
    recordOutcome(p.id, outcome, outcome === "rate-limited" ? "Free-tier limit reached" : "Temporarily unavailable", after);
    return new MediaError(message, status);
  };

  if (p.id === "pollinations") {
    const seed = Math.floor(Math.random() * 1e9);
    // With a free key (POLLINATIONS_API_KEY) its own limits apply; without one, every caller on this server's
    // network shares one anonymous allowance (about 1 image every 45 seconds).
    const key = e.POLLINATIONS_API_KEY?.trim();
    const url = key
      ? `https://gen.pollinations.ai/image/${encodeURIComponent(prompt)}?model=flux&width=1024&height=1024&nologo=true&seed=${seed}`
      : `${p.endpoint}/${encodeURIComponent(prompt)}?width=1024&height=1024&nologo=true&seed=${seed}`;
    const ask = () => f(url, { signal, ...(key ? { headers: { Authorization: `Bearer ${key}` } } : {}) });
    let res = await ask();
    if (res.status === 503 || res.status === 502) {
      // Busy for a moment (seen often on the free service): one more try after a short pause.
      await res.body?.cancel().catch(() => {});
      await new Promise((r) => setTimeout(r, o.fetcher ? 0 : 2500));
      res = await ask();
    }
    const type = res.headers.get("content-type") ?? "";
    if (!type.startsWith("image/")) {
      const detail = await res.text().catch(() => "");
      const wait = /retry after (\d+)\s*s/i.exec(detail)?.[1];
      if (res.status === 429 || res.status === 402 || /FREE_LIMIT|rate limit/i.test(detail)) throw fail("rate-limited", `Pollinations' free limit was reached${key ? "" : " (one image every 45 seconds for everyone on this server)"}. Try again ${wait ? `in ${wait} seconds` : "shortly"}.`, 429, wait ? Number(wait) * 1000 : (retryAfter(res) ?? 45_000));
      if (res.status === 401 || res.status === 403) throw fail("unavailable", "Pollinations refused the server's key (POLLINATIONS_API_KEY).", 502);
      throw fail("unavailable", `Pollinations couldn't create the image (${res.status}). It may be busy; try again shortly.`, 502);
    }
    if (!res.ok) throw fail("unavailable", `Pollinations couldn't create the image (${res.status}).`, 502);
    recordOutcome(p.id, "ok");
    return { bytes: new Uint8Array(await res.arrayBuffer()), type };
  }

  if (p.id === "cloudflare-flux") {
    const cf = cloudById("cloudflare")!;
    const base = cloudBase(cf, e)!.replace(/\/ai\/v1$/, "/ai/run");
    const res = await f(`${base}/${p.models[0]}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${cloudKey(cf, e)}` }, body: JSON.stringify({ prompt, steps: 6 }), signal });
    if (res.status === 429) throw fail("rate-limited", "Cloudflare's free daily allowance is used up. It resets daily.", 429, 60 * 60_000);
    const j = (await res.json().catch(() => null)) as { result?: { image?: string }; errors?: { code?: number; message?: string }[] } | null;
    const why = j?.errors?.[0];
    if (why?.code === 10000 || res.status === 401 || res.status === 403) throw fail("unavailable", "Cloudflare refused the server's token. In Cloudflare, check that CLOUDFLARE_API_TOKEN has Workers AI access and no IP address filter (hosts like Vercel change addresses).", 502);
    if (/allowance|neurons|quota|limit/i.test(why?.message ?? "")) throw fail("rate-limited", "Cloudflare's free daily allowance is used up. It resets daily.", 429, 60 * 60_000);
    if (!res.ok || !j?.result?.image) throw fail("unavailable", `Cloudflare couldn't create the image${why?.message ? `: ${why.message}` : ` (${res.status})`}.`, 502);
    recordOutcome(p.id, "ok");
    return { bytes: b64(j.result.image), type: "image/jpeg" };
  }

  // gemini-tts
  const voice = VOICES.includes(req.voice as (typeof VOICES)[number]) ? req.voice! : "Kore";
  const res = await f(`${p.endpoint}/${p.models[0]}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": e.GEMINI_API_KEY!.trim() },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } } }),
    signal,
  });
  if (res.status === 429) throw fail("rate-limited", "Google's free speech limit was reached. Try again in a minute.", 429, retryAfter(res));
  const j = (await res.json().catch(() => null)) as { candidates?: { content?: { parts?: { inlineData?: { mimeType?: string; data?: string } }[] } }[]; error?: { message?: string } } | null;
  const part = j?.candidates?.[0]?.content?.parts?.find((x) => x.inlineData?.data)?.inlineData;
  if (!res.ok || !part?.data) throw fail("unavailable", `Google couldn't create the speech${j?.error?.message ? `: ${j.error.message.slice(0, 160)}` : ` (${res.status})`}.`, 502);
  recordOutcome(p.id, "ok");
  const rate = Number(/rate=(\d+)/.exec(part.mimeType ?? "")?.[1]) || 24_000;
  return { bytes: pcmToWav(b64(part.data), rate), type: "audio/wav" };
}
