import { protect } from "@/lib/guard";
const strip = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&#039;/g, "'");

// Web search for Chat. Uses Tavily when TAVILY_API_KEY is set (free tier available), otherwise Wikipedia.
export async function GET(req: Request) {
  const refused = await protect(req, "search");
  if (refused) return refused;
  const q = new URL(req.url).searchParams.get("q")?.trim().slice(0, 300);
  if (!q) return Response.json({ results: [] });

  try {
    if (process.env.TAVILY_API_KEY) {
      const res = await fetch("https://api.tavily.com/search", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.TAVILY_API_KEY}` },
        body: JSON.stringify({ query: q, max_results: 5 }),
      });
      if (res.ok) {
        const data = await res.json();
        return Response.json({ results: (data.results ?? []).map((r: { title: string; url: string; content: string }) => ({ title: r.title, url: r.url, snippet: r.content.slice(0, 400) })) });
      }
    }
    const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=5&format=json&origin=*`;
    const res = await fetch(url, { headers: { "User-Agent": "DevSpace/1.0 (fan project)" } });
    const data = await res.json();
    return Response.json({
      results: (data.query?.search ?? []).map((r: { title: string; pageid: number; snippet: string }) => ({
        title: r.title,
        url: `https://en.wikipedia.org/?curid=${r.pageid}`,
        snippet: strip(r.snippet),
      })),
    });
  } catch {
    return Response.json({ results: [] });
  }
}
