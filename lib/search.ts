import type { Source } from "./stream";

export type SearchResult = Source & { snippet: string };

/** Web search through the server route (Tavily when configured, Wikipedia otherwise). Never throws. */
export async function webSearch(query: string, signal?: AbortSignal): Promise<SearchResult[]> {
  try {
    const res = await fetch(`/api/search?q=${encodeURIComponent(query)}`, { signal });
    if (!res.ok) return [];
    return (await res.json()).results ?? [];
  } catch {
    return [];
  }
}

export function searchContext(results: SearchResult[]): string {
  if (!results.length) return "";
  const list = results.map((r, i) => `[${i + 1}] ${r.title} (${r.url})\n${r.snippet}`).join("\n\n");
  return `Web search results for the user's latest message. Use them where helpful and cite sources like [1].\n\n${list}`;
}
