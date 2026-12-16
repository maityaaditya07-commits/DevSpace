import { protect } from "@/lib/guard";
import { readPage, ReadError } from "@/lib/webread";

// Reads one public web page for research (Cowork's web_read tool). The checks are in lib/webread.ts:
// public http(s) addresses only (every redirect re-checked), robots.txt, no credentials, size and time limits.
export async function POST(req: Request) {
  const refused = await protect(req, "read");
  if (refused) return refused;
  const body = (await req.json().catch(() => null)) as { url?: unknown } | null;
  const url = typeof body?.url === "string" ? body.url.trim().slice(0, 2000) : "";
  if (!url) return Response.json({ error: { code: "bad_url", message: "Give the page's URL." } }, { status: 400 });
  try {
    return Response.json({ page: await readPage(url, { signal: AbortSignal.any([req.signal, AbortSignal.timeout(15_000)]) }) }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof ReadError) return Response.json({ error: { code: e.code, message: e.message } }, { status: 422 });
    if (req.signal.aborted) return new Response(null, { status: 499 });
    return Response.json({ error: { code: "network", message: "The page could not be reached." } }, { status: 502 });
  }
}
