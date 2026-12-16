import { protect } from "@/lib/guard";
import { MediaError } from "@/lib/media";
import { extract, MAX_UPLOAD_BYTES } from "@/lib/extract";

export const maxDuration = 120; // a PDF or video can take a while to read

/** Reads a PDF, video or audio attachment into text. The body is the file itself (its Content-Type says the format). */
export async function POST(req: Request) {
  const refused = await protect(req, "extract");
  if (refused) return refused;
  if (Number(req.headers.get("content-length") ?? 0) > MAX_UPLOAD_BYTES) return new Response("The file is over 4 MB, the most DevSpace can upload.", { status: 413 });
  const data = new Uint8Array(await req.arrayBuffer().catch(() => new ArrayBuffer(0)));
  try {
    return Response.json(await extract(data, req.headers.get("content-type") ?? "", { signal: req.signal }), { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (req.signal.aborted) return new Response(null, { status: 499 });
    if (e instanceof MediaError) return new Response(e.message, { status: e.status });
    return new Response("Could not read the file.", { status: 502 });
  }
}
