import { protect } from "@/lib/guard";
import { MediaError } from "@/lib/media";
import { MAX_AUDIO_BYTES, transcribe } from "@/lib/transcribe";

/** Speech-to-text: the request body is the recording itself (its Content-Type says the format). */
export async function POST(req: Request) {
  const refused = await protect(req, "transcribe");
  if (refused) return refused;
  const type = req.headers.get("content-type") ?? "";
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > MAX_AUDIO_BYTES) return new Response("The recording is too long. Keep it under about 8 minutes.", { status: 413 });
  const audio = new Uint8Array(await req.arrayBuffer().catch(() => new ArrayBuffer(0)));
  const language = new URL(req.url).searchParams.get("lang") ?? undefined;
  try {
    const t = await transcribe(audio, type, { signal: req.signal, language });
    return Response.json(t, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (req.signal.aborted) return new Response(null, { status: 499 });
    if (e instanceof MediaError) return new Response(e.message, { status: e.status });
    return new Response("Could not transcribe the recording.", { status: 502 });
  }
}
