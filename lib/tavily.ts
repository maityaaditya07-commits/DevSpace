// Server-side web search and page extraction through Tavily (free plan: 1,000 credits a month). A basic search is
// one credit and returns the pages' text and dates along with it; extraction is one credit per five pages.

export type WebHit = { title: string; url: string; snippet: string; content?: string; date?: string };
export type SearchTopic = "general" | "news";

const MAX_CONTENT = 12_000; // characters of page text kept per result

/** Thrown when Tavily can't be used right now; `quota`: the monthly allowance is used up. */
export class TavilyError extends Error {
  quota: boolean;
  constructor(message: string, quota = false) {
    super(message);
    this.quota = quota;
  }
}

async function call(path: string, body: object, key: string, fetcher: typeof fetch, signal: AbortSignal) {
  const res = await fetcher(`https://api.tavily.com/${path}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` }, body: JSON.stringify(body), signal });
  // 432 and 433: the plan's or the key's credit limit.
  if (!res.ok) throw new TavilyError(res.status === 432 || res.status === 433 ? "The monthly web search allowance is used up." : `The search service answered ${res.status}.`, res.status === 432 || res.status === 433);
  return (await res.json()) as { results?: Record<string, unknown>[] };
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
/** "2026-12-20T…" or an RFC date -> "2026-12-20"; anything else is left out. */
export const isoDay = (v: unknown): string | undefined => {
  const t = Date.parse(str(v));
  return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : undefined;
};

export async function tavilySearch(query: string, o: { key: string; topic?: SearchTopic; max?: number; fetcher?: typeof fetch; signal?: AbortSignal }): Promise<WebHit[]> {
  const data = await call("search", { query, search_depth: "basic", topic: o.topic ?? "general", max_results: o.max ?? 6, include_raw_content: "markdown", include_published_date: true }, o.key, o.fetcher ?? fetch, o.signal ?? AbortSignal.timeout(18_000));
  return (data.results ?? []).filter((r) => /^https?:/.test(str(r.url))).map((r) => ({
    title: str(r.title) || str(r.url),
    url: str(r.url),
    snippet: str(r.content).slice(0, 1000),
    content: str(r.raw_content).trim().slice(0, MAX_CONTENT) || undefined,
    date: isoDay(r.published_date),
  }));
}

/** The text of one page Tavily can open (PDFs and script-built pages included), or null. */
export async function tavilyExtract(url: string, o: { key: string; fetcher?: typeof fetch; signal?: AbortSignal }): Promise<string | null> {
  const data = await call("extract", { urls: [url], extract_depth: "basic", format: "markdown" }, o.key, o.fetcher ?? fetch, o.signal ?? AbortSignal.timeout(20_000)).catch(() => null);
  return str(data?.results?.[0]?.raw_content).trim() || null;
}
