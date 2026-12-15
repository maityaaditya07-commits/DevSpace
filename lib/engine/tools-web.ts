// Research tools available today. web_search runs through the app's existing /api/search route
// (Tavily when TAVILY_API_KEY is set, otherwise Wikipedia). It returns snippets; it does not open pages.
import type { Tool } from "./tools";
import type { ToolResult } from "./types";

type Hit = { title: string; url: string; snippet: string };

export function webSearchTool(fetcher: typeof fetch = (...a) => fetch(...a)): Tool {
  return {
    name: "web_search",
    description: "Search the web. Returns result titles, URLs and short snippets only (pages are not opened).",
    params: { query: { type: "string", description: "What to search for", required: true } },
    risk: "read",
    unavailable: () => null,
    preview: (args) => `Search the web for "${String(args.query)}"`,
    async run(args, { signal }): Promise<ToolResult> {
      const query = String(args.query).trim().slice(0, 300);
      let res: Response;
      try {
        res = await fetcher(`/api/search?q=${encodeURIComponent(query)}`, { signal });
      } catch (e) {
        if (signal.aborted) throw e;
        return { ok: false, text: "The search service could not be reached.", error: { code: "network", message: "Search unreachable", recoverable: true } };
      }
      if (!res.ok) return { ok: false, text: `Search failed (${res.status}).`, error: { code: `http_${res.status}`, message: `Search failed (${res.status})`, recoverable: res.status >= 500 } };
      const data = (await res.json().catch(() => null)) as { results?: Hit[] } | null;
      const hits = (data?.results ?? []).filter((h) => h && typeof h.url === "string");
      if (!hits.length) return { ok: true, text: `No results for "${query}".`, data: [], sources: [] };
      return {
        ok: true,
        text: `Search results for "${query}" (snippets only; the pages were not opened):\n\n${hits.map((h, i) => `[${i + 1}] ${h.title}\n${h.url}\n${h.snippet}`).join("\n\n")}`,
        data: hits,
        sources: hits.map(({ title, url }) => ({ title, url })),
      };
    },
  };
}
