// Speech-to-text on the server with free services: Gemini's transcription models on the AI Studio free tier
// (tested: exact transcript of a 5.6 s sample in 2.2 s), then Groq's free Whisper when GROQ_API_KEY is set. Only
// speech-to-text models stand in for each other; a failure is reported, never turned into something else.
import { configured, MediaError, providerById, recordOutcome, type Env } from "./media";

export const MAX_AUDIO_BYTES = 15 * 1024 * 1024; // Gemini takes up to ~20 MB inline; 15 MB is ~8 min of 16 kHz WAV
const AUDIO_TYPES = /^audio\/(wav|x-wav|wave|webm|ogg|mpeg|mp3|mp4|aac|flac|x-m4a|m4a)(;.*)?$/i;
const NO_SPEECH = /^[\s[(]*(no speech|silence|inaudible|no audio|empty)[\s\])./]*$/i;

const PROMPT =
  "Transcribe the speech in this audio exactly as spoken, from start to end, in the language spoken (do not translate). Keep every repetition: if words or sentences are said several times, write them that many times. Add normal punctuation. Reply with only the transcript. If there is no speech, reply with nothing.";

export type Transcript = { text: string; by: string };

/** Cleans a model's transcript: trims, and treats "[no speech]"-style replies as empty. */
export function cleanTranscript(raw: string): string {
  const t = raw.replace(/^["“]|["”]$/g, "").trim();
  return NO_SPEECH.test(t) ? "" : t;
}

export async function transcribe(audio: Uint8Array, mime: string, o: { fetcher?: typeof fetch; signal?: AbortSignal; e?: Env; language?: string } = {}): Promise<Transcript> {
  const f = o.fetcher ?? fetch;
  const e = o.e ?? process.env;
  const type = mime.split(";")[0].trim().toLowerCase();
  if (!AUDIO_TYPES.test(type)) throw new MediaError("That isn't an audio format DevSpace can transcribe.", 415);
  if (audio.length < 1000) throw new MediaError("The recording was empty. Hold the mic a little longer and speak.", 422);
  if (audio.length > MAX_AUDIO_BYTES) throw new MediaError("The recording is too long. Keep it under about 8 minutes.", 413);
  const signal = o.signal ? AbortSignal.any([o.signal, AbortSignal.timeout(90_000)]) : AbortSignal.timeout(90_000);
  const errors: string[] = [];
  let limited = false;

  const gemini = providerById("gemini-transcribe")!;
  if (configured(gemini, e)) {
    const data = Buffer.from(audio).toString("base64");
    const hint = o.language && /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(o.language) ? ` The speaker's language setting is ${o.language}, but transcribe whatever language is actually spoken.` : "";
    for (const model of gemini.models) {
      if (signal.aborted) break;
      try {
        const res = await f(`${gemini.endpoint}/${model}:generateContent`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": e.GEMINI_API_KEY!.trim() },
          body: JSON.stringify({ contents: [{ parts: [{ text: PROMPT + hint }, { inlineData: { mimeType: type === "audio/x-wav" || type === "audio/wave" ? "audio/wav" : type, data } }] }], generationConfig: { temperature: 0 } }),
          signal,
        });
        if (res.status === 429) { limited = true; errors.push(`${model}: rate limited`); continue; }
        const j = (await res.json().catch(() => null)) as { candidates?: { content?: { parts?: { text?: string }[] } }[]; error?: { message?: string } } | null;
        if (!res.ok) { errors.push(`${model}: ${res.status}`); continue; }
        recordOutcome(gemini.id, "ok");
        return { text: cleanTranscript((j?.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join(" ")), by: "Gemini" };
      } catch (err) {
        if (o.signal?.aborted) throw err;
        errors.push(`${model}: ${(err as Error).name === "TimeoutError" ? "timed out" : "unreachable"}`);
      }
    }
    recordOutcome(gemini.id, limited ? "rate-limited" : "unavailable", limited ? "Free-tier limit reached" : "Temporarily unavailable");
  }

  const groq = providerById("groq-whisper")!;
  if (configured(groq, e) && !signal.aborted) {
    const form = new FormData();
    const ext = type.split("/")[1].replace("x-", "").replace("mpeg", "mp3");
    form.append("file", new Blob([audio as BlobPart], { type }), `audio.${ext}`);
    form.append("model", groq.models[0]);
    form.append("response_format", "json");
    try {
      const res = await f(groq.endpoint, { method: "POST", headers: { Authorization: `Bearer ${e.GROQ_API_KEY!.trim()}` }, body: form, signal });
      if (res.ok) {
        const j = (await res.json().catch(() => null)) as { text?: string } | null;
        recordOutcome(groq.id, "ok");
        return { text: cleanTranscript(j?.text ?? ""), by: "Whisper (Groq)" };
      }
      if (res.status === 429) limited = true;
      recordOutcome(groq.id, res.status === 429 ? "rate-limited" : "unavailable");
      errors.push(`whisper: ${res.status}`);
    } catch (err) {
      if (o.signal?.aborted) throw err;
      errors.push("whisper: unreachable");
    }
  }

  if (!configured(gemini, e) && !configured(groq, e)) throw new MediaError("Transcription needs GEMINI_API_KEY (or GROQ_API_KEY) on the server.", 409);
  if (limited) throw new MediaError("The free transcription limit was reached. Try again in a minute.", 429);
  throw new MediaError(`Transcription failed (${errors.join("; ")}). Try again.`, 502);
}
