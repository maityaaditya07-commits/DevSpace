// Research tools available today. web_search runs through the app's existing /api/search route
// (Tavily when TAVILY_API_KEY is set, otherwise Wikipedia). It returns snippets; it does not open pages.
import type { Tool } from "./tools";
import type { ToolResult } from "./types";

type Hit = { title: string; url: string; snippet: string; content?: string; date?: string };

/**
 * DevSpace's own per-minute limits (searches, page reads) answer 429 with Retry-After. A short wait is waited out
 * once, so a research step doesn't spend a round on an error; a long one is reported with its wait time.
 */
export async function politeFetch(fetcher: typeof fetch, url: string, init: RequestInit & { signal: AbortSignal }, maxWaitMs = 65_000): Promise<Response> {
  const res = await fetcher(url, init);
  if (res.status !== 429) return res;
  const ra = Number(res.headers.get("retry-after"));
  const wait = Number.isFinite(ra) && ra > 0 ? ra * 1000 : 30_000;
  if (wait > maxWaitMs) return res;
  await res.body?.cancel().catch(() => {});
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, wait);
    init.signal.addEventListener("abort", () => { clearTimeout(t); reject(init.signal.reason ?? new DOMException("Aborted", "AbortError")); }, { once: true });
  });
  return fetcher(url, init);
}

const EXCERPT = 1100; // characters per result: six results fit in what a step is shown

/** `full`: return the pages' text in `data` (Chat's research). Otherwise the text shows an excerpt of each page, so a
 *  step rarely has to open them one by one, and `data` stays small because Cowork stores it. */
export function webSearchTool(fetcher: typeof fetch = (...a) => fetch(...a), full = false): Tool {
  return {
    name: "web_search",
    description: "Search the web. Returns titles, URLs and excerpts of the pages.",
    params: { query: { type: "string", description: "What to search for", required: true }, topic: { type: "string", description: "\"news\" for current events" } },
    risk: "read",
    unavailable: () => null,
    preview: (args) => `Search the web for "${String(args.query)}"`,
    async run(args, { signal }): Promise<ToolResult> {
      const query = String(args.query).trim().slice(0, 300);
      let res: Response;
      try {
        res = await politeFetch(fetcher, `/api/search?q=${encodeURIComponent(query)}${args.topic === "news" ? "&topic=news" : ""}&full=1`, { signal });
      } catch (e) {
        if (signal.aborted) throw e;
        return { ok: false, text: "The search service could not be reached.", error: { code: "network", message: "Search unreachable", recoverable: true } };
      }
      if (!res.ok) {
        const why = res.status === 429 ? ` ${(await res.text().catch(() => "")).slice(0, 200)} Use the results you already have, or search again later.` : "";
        return { ok: false, text: `Search failed (${res.status}).${why}`, error: { code: `http_${res.status}`, message: `Search failed (${res.status})`, recoverable: res.status >= 500 } };
      }
      const data = (await res.json().catch(() => null)) as { results?: Hit[]; limited?: string } | null;
      const hits = (data?.results ?? []).filter((h) => h && typeof h.url === "string");
      if (!hits.length) return { ok: true, text: `No results for "${query}".${data?.limited ? ` ${data.limited}` : ""}`, data: [], sources: [] };
      const excerpt = (h: Hit) => (!full && h.content ? h.content.replace(/\s+/g, " ").slice(0, EXCERPT) : h.snippet);
      const excerpts = !full && hits.some((h) => h.content);
      return {
        ok: true,
        text: `Search results for "${query}" (${excerpts ? "with excerpts of the pages; open one with web_read only if you need more" : "snippets only; the pages were not opened"}):${data?.limited ? ` ${data.limited}` : ""}\n\n${hits.map((h, i) => `[${i + 1}] ${h.title}${h.date ? ` (${h.date})` : ""}\n${h.url}\n${excerpt(h)}`).join("\n\n")}`,
        note: data?.limited,
        data: full ? hits : hits.map((h) => ({ ...h, content: undefined })),
        sources: hits.map(({ title, url }) => ({ title, url })),
      };
    },
  };
}
