import { protect } from "@/lib/guard";
import { tavilySearch, TavilyError, type WebHit } from "@/lib/tavily";

const strip = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&#039;/g, "'");

async function wikipedia(q: string, signal: AbortSignal): Promise<WebHit[]> {
  const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=5&format=json&origin=*`;
  const res = await fetch(url, { headers: { "User-Agent": "DevSpace/1.0 (fan project)" }, signal });
  if (!res.ok) throw new Error(`Wikipedia answered ${res.status}`);
  const data = await res.json();
  return (data.query?.search ?? []).map((r: { title: string; snippet: string; timestamp?: string }) => ({
    title: r.title,
    url: `https://en.wikipedia.org/wiki/${encodeURIComponent(r.title.replace(/ /g, "_"))}`,
    snippet: strip(r.snippet),
    date: r.timestamp?.slice(0, 10),
  }));
}

// Web search. Uses Tavily when TAVILY_API_KEY is set (free tier available), otherwise Wikipedia. `limited` says why
// only Wikipedia was searched, so the answer can tell the reader instead of passing it off as the whole web.
export async function GET(req: Request) {
  const refused = await protect(req, "search");
  if (refused) return refused;
  const params = new URL(req.url).searchParams;
  const q = params.get("q")?.trim().slice(0, 300);
  if (!q) return Response.json({ results: [] });
  const signal = AbortSignal.any([req.signal, AbortSignal.timeout(25_000)]);
  let limited = "Only Wikipedia was searched (no web search key is set on this server).";
  const key = process.env.TAVILY_API_KEY?.trim();
  if (key) {
    try {
      const results = await tavilySearch(q, { key, topic: params.get("topic") === "news" ? "news" : "general", signal });
      return Response.json({ results: params.get("full") ? results : results.map((r) => ({ ...r, content: undefined })) });
    } catch (e) {
      if (req.signal.aborted) return new Response(null, { status: 499 });
      limited = `Only Wikipedia was searched. ${e instanceof TavilyError ? e.message : "The web search service could not be reached."}`;
    }
  }
  try {
    return Response.json({ results: await wikipedia(q, signal), limited });
  } catch {
    return new Response("The web search service could not be reached.", { status: 502 });
  }
}
