// A project inside a link: everything is packed into the part after the "#", which browsers never send to a server. There is
// no upload, and nothing to delete later; whoever has the link has the copy.
import { cleanPath, type Files } from "../files";
import { redactSecrets } from "../secrets";

export type Shared = { title: string; files: Files };
export const MAX_LINK = 100_000; // characters; longer ones get cut by chat apps and some browsers
const MAX_UNPACKED = 3_000_000;
const PRIVATE = /(^|\/)(\.env(\..*)?|\.npmrc|\.netrc|id_[a-z\d]+|credentials(\.\w+)?|.*\.(pem|key|p12|pfx))$/i;

/** The files that may leave: private ones are left out, and keys found in the others are blanked. */
export function shareable(files: Files): { files: Files; left: string[]; blanked: number } {
  const out: Files = {};
  const left: string[] = [];
  let blanked = 0;
  for (const [path, text] of Object.entries(files)) {
    if (PRIVATE.test(path) && !/\.example$/.test(path)) { left.push(path); continue; }
    const clean = redactSecrets(text);
    blanked += clean.count;
    out[path] = clean.text;
  }
  return { files: out, left, blanked };
}

const through = async (bytes: Uint8Array<ArrayBuffer>, how: CompressionStream | DecompressionStream, max = Infinity): Promise<Uint8Array<ArrayBuffer>> => {
  const reader = (new Blob([bytes]).stream().pipeThrough(how as ReadableWritablePair<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>)).getReader();
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  for (let r = await reader.read(); !r.done; r = await reader.read()) {
    if ((size += r.value.length) > max) {
      await reader.cancel();
      throw new Error("This shared project is too large to open.");
    }
    parts.push(r.value);
  }
  return new Uint8Array(await new Blob(parts).arrayBuffer());
};

/** The part after "#". Compare its length with MAX_LINK. */
export async function pack(p: Shared): Promise<string> {
  const bytes = await through(new TextEncoder().encode(JSON.stringify([p.title.slice(0, 80), p.files])), new CompressionStream("deflate-raw"));
  let s = "";
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return `v1.${btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
}

/** Everything in a link is checked again: it can come from anyone. */
export async function unpack(hash: string): Promise<Shared> {
  const broken = () => new Error("This link is damaged or incomplete. Ask for it again.");
  const m = /^#?v1\.([\w-]+)$/.exec(hash);
  if (!m) throw broken();
  let raw: unknown;
  try {
    const bytes = Uint8Array.from(atob(m[1].replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
    raw = JSON.parse(new TextDecoder().decode(await through(bytes, new DecompressionStream("deflate-raw"), MAX_UNPACKED)));
  } catch (e) {
    throw /too large/.test((e as Error).message) ? e : broken();
  }
  if (!Array.isArray(raw) || typeof raw[0] !== "string" || !raw[1] || typeof raw[1] !== "object" || Array.isArray(raw[1])) throw broken();
  const files = Object.fromEntries(Object.entries(raw[1] as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string" && cleanPath(e[0]) === e[0]).slice(0, 500));
  if (!Object.keys(files).length) throw broken();
  return { title: raw[0].slice(0, 80) || "Shared project", files };
}
