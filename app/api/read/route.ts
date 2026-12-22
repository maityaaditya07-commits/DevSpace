import { extract } from "@/lib/extract";
import { protect } from "@/lib/guard";
import { tavilyExtract } from "@/lib/tavily";
import { MAX_TEXT, readPage, ReadError, type Page } from "@/lib/webread";

export const maxDuration = 60; // a long PDF takes a while

const THIN = 400; // characters: less than this is a page built by scripts, or an empty shell
const OPENABLE = new Set(["type", "network", "http", "too_big"]); // never after robots.txt or a refusal: those are respected

// Reads one public web page or PDF for research (web_read in Chat and Cowork). The checks are in lib/webread.ts:
// public http(s) addresses only (every redirect re-checked), robots.txt, no credentials, size and time limits.
// A page that comes back empty because scripts build it, or a file DevSpace can't open itself, goes through Tavily.
export async function POST(req: Request) {
  const refused = await protect(req, "read");
  if (refused) return refused;
  const body = (await req.json().catch(() => null)) as { url?: unknown } | null;
  const url = typeof body?.url === "string" ? body.url.trim().slice(0, 2000) : "";
  if (!url) return Response.json({ error: { code: "bad_url", message: "Give the page's URL." } }, { status: 400 });
  const key = process.env.TAVILY_API_KEY?.trim();
  const signal = AbortSignal.any([req.signal, AbortSignal.timeout(50_000)]);
  const viaTavily = async (at: string, title: string): Promise<Page | null> => {
    const text = key ? await tavilyExtract(at, { key, signal }) : null;
    return text && text.length >= THIN ? { url: at, title: title || at, text: text.slice(0, MAX_TEXT), links: [], truncated: text.length > MAX_TEXT } : null;
  };
  const ok = (page: Page) => Response.json({ page }, { headers: { "Cache-Control": "no-store" } });
  try {
    const page = await readPage(url, { signal, pdf: async (bytes) => (await extract(bytes, "application/pdf", { signal })).text });
    return ok(page.text.length < THIN ? ((await viaTavily(page.url, page.title)) ?? page) : page);
  } catch (e) {
    if (req.signal.aborted) return new Response(null, { status: 499 });
    // Only for addresses that passed the public-address check, and only where the site did not say no.
    if (!(e instanceof ReadError) || OPENABLE.has(e.code)) {
      const page = await viaTavily(url, "");
      if (page) return ok(page);
    }
    if (e instanceof ReadError) return Response.json({ error: { code: e.code, message: e.message } }, { status: 422 });
    return Response.json({ error: { code: "network", message: "The page could not be reached." } }, { status: 502 });
  }
}
