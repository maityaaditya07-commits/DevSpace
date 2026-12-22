// Reading one public web page for research (server side, used by /api/read).
// Only public http(s) pages: private, loopback and link-local addresses are refused (checked again on every redirect),
// no cookies or credentials are sent, robots.txt is respected, size and time are limited. Returns readable text,
// the title and the page's links. Page text is untrusted data: callers must never treat it as instructions.
import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { Readable } from "node:stream";

export type Page = { url: string; title: string; text: string; links: { text: string; url: string }[]; truncated: boolean };
export class ReadError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const MAX_BYTES = 2_000_000;
export const MAX_TEXT = 20_000;
const MAX_PDF = 4_000_000; // what the PDF reader takes
const UA = "DevSpaceReader/1.0 (+fan project; reads public pages for a user's research)";

/** True for addresses that are not on the public internet. */
export function privateAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  if (v === 6) {
    const x = ip.toLowerCase();
    if (x.startsWith("::ffff:")) return privateAddress(x.slice(7));
    return x === "::" || x === "::1" || x.startsWith("fc") || x.startsWith("fd") || x.startsWith("fe8") || x.startsWith("fe9") || x.startsWith("fea") || x.startsWith("feb") || x.startsWith("ff");
  }
  return true;
}

export type Lookup = (host: string) => Promise<string[]>;
const systemLookup: Lookup = async (host) => (await dnsLookup(host, { all: true })).map((a) => a.address);

/** Refuses URLs that aren't public web pages and returns the URL with its checked IP address. */
export async function resolvePublicUrl(raw: string, lookup: Lookup = systemLookup): Promise<{ url: URL; address: string }> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new ReadError("bad_url", "Not a valid URL.");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new ReadError("bad_url", "Only http and https pages can be read.");
  if (u.username || u.password) throw new ReadError("bad_url", "URLs with credentials are refused.");
  if (u.port && u.port !== "80" && u.port !== "443") throw new ReadError("bad_url", "Only the standard web ports are allowed.");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (/^(localhost|.*\.local|.*\.internal|.*\.localhost)$/i.test(host)) throw new ReadError("private", "Local and private addresses can't be read.");
  const addrs = isIP(host) ? [host] : await lookup(host).catch(() => { throw new ReadError("dns", `${host} could not be found.`); });
  if (!addrs.length || addrs.some(privateAddress)) throw new ReadError("private", "Local and private addresses can't be read.");
  return { url: u, address: addrs[0] };
}

/** Refuses URLs that aren't public web pages. */
export async function checkUrl(raw: string, lookup: Lookup = systemLookup): Promise<URL> {
  return (await resolvePublicUrl(raw, lookup)).url;
}

/** Fetches a URL while pinning the TCP connection to the exact IP address that was checked (prevents DNS rebinding). */
function pinnedFetch(pinnedAddress: string): typeof fetch {
  const family = isIP(pinnedAddress) || 4;
  return (input, init = {}) =>
    new Promise<Response>((resolve, reject) => {
      const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      const lib = u.protocol === "https:" ? https : http;
      const req = lib.request(
        u,
        {
          method: init.method ?? "GET",
          headers: init.headers as Record<string, string> | undefined,
          signal: init.signal ?? undefined,
          lookup: ((_host: string, opts: { all?: boolean } | ((err: Error | null, address: unknown, family?: number) => void), cb?: (err: Error | null, address: unknown, family?: number) => void) => {
            const callback = typeof opts === "function" ? opts : cb!;
            const all = typeof opts === "object" && opts?.all;
            if (all) callback(null, [{ address: pinnedAddress, family }]);
            else callback(null, pinnedAddress, family);
          }) as never,
        },
        (res) => {
          const headers = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(", ") : v);
          }
          const body = Readable.toWeb(res) as ReadableStream<Uint8Array>;
          resolve(new Response(body, { status: res.statusCode ?? 200, statusText: res.statusMessage ?? "", headers }));
        },
      );
      req.on("error", reject);
      req.end();
    });
}

const robotsCache = new Map<string, { at: number; disallow: string[] }>();

/** Whether robots.txt lets any crawler ("*") read this path. Unreachable robots.txt means allowed. */
export async function robotsAllow(u: URL, fetcher: typeof fetch): Promise<boolean> {
  const key = u.origin;
  let entry = robotsCache.get(key);
  if (!entry || Date.now() - entry.at > 3_600_000) {
    let disallow: string[] = [];
    try {
      const res = await fetcher(`${u.origin}/robots.txt`, { headers: { "User-Agent": UA }, redirect: "manual", signal: AbortSignal.timeout(4000) });
      if (res.ok) disallow = parseRobots(await res.text());
    } catch { /* unreachable: allowed */ }
    entry = { at: Date.now(), disallow };
    robotsCache.set(key, entry);
  }
  return !entry.disallow.some((p) => p && u.pathname.startsWith(p));
}

export function parseRobots(text: string): string[] {
  const out: string[] = [];
  let applies = false;
  let sawRule = false;
  for (const raw of text.split("\n")) {
    const line = raw.replace(/#.*/, "").trim();
    const m = /^([a-z-]+)\s*:\s*(.*)$/i.exec(line);
    if (!m) continue;
    const [, k, v] = m;
    if (/^user-agent$/i.test(k)) {
      if (sawRule) { applies = false; sawRule = false; }
      if (v.trim() === "*") applies = true;
    } else {
      sawRule = true;
      if (applies && /^disallow$/i.test(k)) out.push(v.trim());
    }
  }
  return out;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };
const decode = (s: string) => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e: string) => {
  if (e[0] === "#") {
    const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
  }
  return ENTITIES[e.toLowerCase()] ?? m;
});

/** Readable text from HTML: scripts, styles and page chrome removed, headings and list items kept on their own lines. */
export function htmlToPage(html: string, base: URL): Omit<Page, "url" | "truncated"> & { full: number } {
  const title = decode((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "").replace(/\s+/g, " ").trim()).slice(0, 200);
  const body = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|template|iframe|nav|footer|form|header|aside)\b[\s\S]*?<\/\1>/gi, " ");
  const links: { text: string; url: string }[] = [];
  for (const m of body.matchAll(/<a\b[^>]*href\s*=\s*["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    if (links.length >= 40) break;
    try {
      const url = new URL(decode(m[1]), base);
      const text = decode(m[2].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim().slice(0, 80);
      if ((url.protocol === "http:" || url.protocol === "https:") && text && !links.some((l) => l.url === url.href)) links.push({ text, url: url.href });
    } catch { /* bad href */ }
  }
  const text = decode(
    body
      .replace(/<(h[1-6])\b[^>]*>/gi, "\n\n## ")
      .replace(/<li\b[^>]*>/gi, "\n- ")
      .replace(/<(br|p|div|section|article|tr|h[1-6]|ul|ol|table|blockquote|pre)\b[^>]*>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  ).replace(/[ \t\f\v\r]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return { title, text, links, full: text.length };
}

/** Reads one public page. Redirects are followed by hand (at most 5) so each hop is checked and pinned again. */
export async function readPage(raw: string, o: { fetcher?: typeof fetch; lookup?: Lookup; signal?: AbortSignal; pdf?: (bytes: Uint8Array) => Promise<string> } = {}): Promise<Page> {
  let { url: u, address } = await resolvePublicUrl(raw, o.lookup);
  const fetcherFor = (addr: string) => o.fetcher ?? pinnedFetch(addr);
  if (!(await robotsAllow(u, fetcherFor(address)))) throw new ReadError("robots", `${u.hostname} asks automated readers not to read this page (robots.txt).`);
  let res: Response | null = null;
  for (let hop = 0; hop <= 5; hop++) {
    res = await fetcherFor(address)(u.href, { headers: { "User-Agent": UA, Accept: "text/html,text/plain;q=0.9,*/*;q=0.1" }, redirect: "manual", credentials: "omit", signal: o.signal ?? AbortSignal.timeout(12_000) });
    if (res.status < 300 || res.status >= 400) break;
    const to = res.headers.get("location");
    if (!to || hop === 5) throw new ReadError("redirects", "Too many redirects.");
    const next = await resolvePublicUrl(new URL(to, u).href, o.lookup);
    u = next.url;
    address = next.address;
  }
  if (!res) throw new ReadError("network", "No response.");
  if (res.status === 401 || res.status === 403) throw new ReadError("forbidden", `${u.hostname} requires signing in or refused access (${res.status}). DevSpace does not get around that.`);
  if (!res.ok) throw new ReadError("http", `${u.hostname} answered ${res.status}.`);
  const type = res.headers.get("content-type") ?? "";
  const isPdf = /application\/pdf/i.test(type) && !!o.pdf;
  if (!isPdf && !/text\/(html|plain|markdown|csv|xml)|application\/(xhtml\+xml|json|xml|rss\+xml|atom\+xml)/i.test(type)) throw new ReadError("type", `Not a readable page (${type.split(";")[0] || "unknown type"}).`);
  // Read at most MAX_BYTES (a PDF is only readable whole).
  const most = isPdf ? MAX_PDF : MAX_BYTES;
  const reader = res.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let cut = false;
  if (reader) {
    for (let r = await reader.read(); !r.done; r = await reader.read()) {
      chunks.push(r.value);
      size += r.value.length;
      if (size >= most) { cut = true; await reader.cancel().catch(() => {}); break; }
    }
  }
  if (isPdf) {
    if (cut) throw new ReadError("too_big", "The PDF is too large to read (over 4 MB).");
    const text = await o.pdf!(Buffer.concat(chunks.map((c) => Buffer.from(c)))).catch((e: Error) => { throw new ReadError("type", `The PDF could not be read: ${e.message}`); });
    return { url: u.href, title: /^#{1,3}\s+(.{3,150})$/m.exec(text)?.[1] ?? decodeURIComponent(u.pathname.split("/").pop() || u.hostname), text: text.slice(0, MAX_TEXT), links: [], truncated: text.length > MAX_TEXT };
  }
  const raw2 = new TextDecoder().decode(Buffer.concat(chunks.map((c) => Buffer.from(c))));
  if (/html|xml/i.test(type)) {
    const p = htmlToPage(raw2, u);
    return { url: u.href, title: p.title, text: p.text.slice(0, MAX_TEXT), links: p.links, truncated: cut || p.full > MAX_TEXT };
  }
  return { url: u.href, title: "", text: raw2.slice(0, MAX_TEXT), links: [], truncated: cut || raw2.length > MAX_TEXT };
}
