// Opens a public GitHub repository as a browser session: its text files, straight from GitHub to this browser. No account
// or token. GitHub allows 60 of these questions an hour; one import asks two.
import { cleanPath, type Files } from "../files";

export type RepoRef = { owner: string; repo: string; ref?: string; dir?: string };
export type Imported = { title: string; files: Files; skipped: number };
const MAX_FILES = 400;
const MAX_FILE = 250_000;
const MAX_TOTAL = 6_000_000;
const LEFT_OUT = /(^|\/)(node_modules|\.git|dist|build|out|\.next|vendor|__pycache__|coverage)\/|(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock)$|\.(png|jpe?g|gif|webp|avif|ico|bmp|pdf|zip|gz|tar|7z|rar|mp[34]|mov|webm|wav|ogg|flac|ttf|otf|woff2?|eot|exe|dll|so|dylib|bin|wasm|class|jar|pyc|psd|sketch|fig|sqlite|db|min\.js|min\.css|map)$/i;

/** "owner/repo", a github.com address, or one that points at a branch or folder; null for anything else. */
export function parseRepo(input: string): RepoRef | null {
  const text = input.trim().replace(/^git@github\.com:/, "").replace(/^(https?:\/\/)?(www\.)?github\.com\//i, "").replace(/[?#].*$/, "").replace(/\/+$/, "");
  if (/^https?:|^\w+\.\w+\//i.test(text) && !/^[\w-]+\/[\w.-]+$/.test(text)) return null;
  const m = /^([a-z\d](?:[a-z\d-]{0,38}))\/([\w.-]{1,100}?)(?:\.git)?(?:\/(?:tree|blob)\/([^/]+)(?:\/(.+))?)?$/i.exec(text);
  return m && m[2] !== "." && m[2] !== ".." ? { owner: m[1], repo: m[2], ...(m[3] ? { ref: decodeURIComponent(m[3]) } : {}), ...(m[4] ? { dir: decodeURIComponent(m[4]) } : {}) } : null;
}

async function ask(url: string, signal?: AbortSignal): Promise<Response> {
  let r: Response;
  try {
    r = await fetch(url, { signal, credentials: "omit", referrerPolicy: "no-referrer" });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new Error("GitHub can't be reached. Check your connection.");
  }
  if (r.status === 404) throw new Error("GitHub has no public repository there. Private ones can be opened as a folder: clone it, then Open a folder.");
  if (r.status === 403 || r.status === 429) throw new Error("GitHub allows a limited number of imports an hour without an account. Try again later.");
  if (!r.ok) throw new Error(`GitHub answered ${r.status}. Try again in a moment.`);
  return r;
}

export async function importRepo(ref: RepoRef, onProgress: (text: string) => void = () => {}, signal?: AbortSignal): Promise<Imported> {
  const at = `https://api.github.com/repos/${ref.owner}/${ref.repo}`;
  onProgress("Looking at the repository…");
  const branch = ref.ref ?? ((await (await ask(at, signal)).json()) as { default_branch: string }).default_branch;
  const { tree } = (await (await ask(`${at}/git/trees/${encodeURIComponent(branch)}?recursive=1`, signal)).json()) as { tree: { path: string; type: string; mode: string; size?: number }[] };
  const inside = ref.dir ? `${ref.dir.replace(/\/$/, "")}/` : "";
  const all = tree.filter((f) => f.type === "blob" && f.mode !== "120000" && (f.path.startsWith(inside) || f.path === ref.dir));
  let total = 0;
  // Files near the top first: they say the most about a project that is too big to bring in whole.
  const wanted = all.filter((f) => !LEFT_OUT.test(f.path) && (f.size ?? 0) <= MAX_FILE && cleanPath(f.path)).sort((a, b) => a.path.split("/").length - b.path.split("/").length)
    .filter((f, i) => i < MAX_FILES && (total += f.size ?? 0) <= MAX_TOTAL);
  if (!wanted.length) throw new Error("There are no code or text files to open there.");
  const files: Files = {};
  let done = 0;
  const queue = [...wanted];
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let f = queue.shift(); f; f = queue.shift()) {
      const text = await (await ask(`https://raw.githubusercontent.com/${ref.owner}/${ref.repo}/${encodeURIComponent(branch)}/${f.path.split("/").map(encodeURIComponent).join("/")}`, signal)).text();
      if (!text.includes("\0")) files[f.path === ref.dir ? f.path.split("/").pop()! : f.path.slice(inside.length)] = text;
      onProgress(`Opening ${++done} of ${wanted.length} files…`);
    }
  }));
  return { title: ref.dir ? `${ref.repo}/${ref.dir}` : ref.repo, files, skipped: all.length - Object.keys(files).length };
}
