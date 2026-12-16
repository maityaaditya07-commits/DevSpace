// Reads attachments the browser can't: PDFs and videos go to Gemini on the AI Studio free tier, which returns
// their text (a PDF's content, a video's description and speech); audio goes through speech-to-text. The result
// is plain text the user's chosen model then reads like any text file. Failures are reported, never invented.
import { configured, MediaError, providerById, type Env } from "./media";
import { transcribe } from "./transcribe";
import { extractKind, MAX_UPLOAD_BYTES, type ExtractKind } from "./extract-kind";

const MODELS = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"];
export { extractKind, MAX_UPLOAD_BYTES, type ExtractKind } from "./extract-kind";

const PROMPTS: Record<Exclude<ExtractKind, "audio">, string> = {
  pdf: "Extract all the text of this PDF, in reading order, as Markdown. Keep headings, lists and tables (as Markdown tables) and write formulas in LaTeX. Describe each figure or chart in one line in square brackets. Reply with only the content.",
  video: "Describe this video for someone who cannot see it: what happens, scene by scene, with approximate timestamps (m:ss), any text shown on screen, and a transcript of everything said. Use Markdown headings 'Description' and 'Transcript'. Only state what is in the video.",
};

export type Extracted = { text: string; by: string };

export async function extract(data: Uint8Array, mime: string, o: { fetcher?: typeof fetch; signal?: AbortSignal; e?: Env } = {}): Promise<Extracted> {
  const kind = extractKind(mime);
  if (!kind) throw new MediaError("DevSpace can read PDFs, audio and video this way. Other files are read in the browser.", 415);
  if (data.length === 0) throw new MediaError("The file is empty.", 422);
  if (data.length > MAX_UPLOAD_BYTES) throw new MediaError("The file is over 4 MB, the most DevSpace can upload.", 413);
  if (kind === "audio") {
    const t = await transcribe(data, mime, { fetcher: o.fetcher, signal: o.signal, e: o.e });
    if (!t.text) throw new MediaError("No speech was found in the audio.", 422);
    return t;
  }
  const f = o.fetcher ?? fetch;
  const e = o.e ?? process.env;
  const gemini = providerById("gemini-transcribe")!;
  if (!configured(gemini, e)) throw new MediaError(`Reading ${kind === "pdf" ? "PDFs" : "videos"} needs GEMINI_API_KEY on the server.`, 409);
  const signal = o.signal ? AbortSignal.any([o.signal, AbortSignal.timeout(120_000)]) : AbortSignal.timeout(120_000);
  const body = JSON.stringify({
    contents: [{ parts: [{ text: PROMPTS[kind] }, { inlineData: { mimeType: mime.split(";")[0].trim().toLowerCase(), data: Buffer.from(data).toString("base64") } }] }],
    generationConfig: { temperature: 0 },
  });
  const errors: string[] = [];
  let limited = false;
  for (const model of MODELS) {
    if (signal.aborted) break;
    try {
      const res = await f(`${gemini.endpoint}/${model}:generateContent`, { method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": e.GEMINI_API_KEY!.trim() }, body, signal });
      if (res.status === 429) { limited = true; errors.push(`${model}: rate limited`); continue; }
      const j = (await res.json().catch(() => null)) as { candidates?: { content?: { parts?: { text?: string }[] } }[] } | null;
      if (!res.ok) { errors.push(`${model}: ${res.status}`); continue; }
      const text = (j?.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("").trim();
      if (!text) { errors.push(`${model}: empty reply`); continue; }
      return { text, by: "Gemini" };
    } catch (err) {
      if (o.signal?.aborted) throw err;
      errors.push(`${model}: ${(err as Error).name === "TimeoutError" ? "timed out" : "unreachable"}`);
    }
  }
  if (limited) throw new MediaError("The free file-reading limit was reached. Try again in a minute.", 429);
  throw new MediaError(`Could not read the file (${errors.join("; ")}).`, 502);
}
