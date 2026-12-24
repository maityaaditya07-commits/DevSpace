// Small letter badges for files, coloured by kind. No icon font or image set, so nothing extra to download.
export type FileBadge = { text: string; tone: string };

const TONE = {
  js: "text-amber-500", ts: "text-blue-500", web: "text-orange-500", style: "text-sky-500", data: "text-warn", text: "text-cyan-500",
  py: "text-emerald-500", system: "text-rose-500", image: "text-fuchsia-500", config: "text-violet-500", plain: "text-faint",
};
const BY_EXT: Record<string, FileBadge> = {};
const add = (tone: keyof typeof TONE, text: string, ...exts: string[]) => exts.forEach((e) => { BY_EXT[e] = { text, tone: TONE[tone] }; });
add("js", "JS", "js", "mjs", "cjs"); add("js", "JSX", "jsx"); add("ts", "TS", "ts", "mts", "cts"); add("ts", "TSX", "tsx");
add("web", "<>", "html", "htm", "vue", "svelte", "astro", "xml"); add("style", "#", "css", "scss", "sass", "less");
add("data", "{}", "json", "jsonc", "json5", "webmanifest"); add("data", "▦", "csv", "tsv", "sql", "db", "sqlite"); add("text", "M↓", "md", "mdx", "markdown"); add("text", "≡", "txt", "log", "pdf", "doc", "docx");
add("py", "PY", "py", "pyw", "pyi", "ipynb"); add("system", "C", "c", "h"); add("system", "C+", "cpp", "cc", "cxx", "hpp"); add("system", "RS", "rs"); add("style", "GO", "go"); add("system", "JV", "java", "kt"); add("system", "RB", "rb"); add("config", "PHP", "php");
add("py", "$", "sh", "bash", "zsh", "fish"); add("config", "Y", "yml", "yaml"); add("config", "T", "toml", "ini", "conf"); add("config", "⧉", "code-workspace");
add("image", "▣", "png", "jpg", "jpeg", "gif", "webp", "avif", "ico", "bmp", "svg"); add("image", "♪", "mp3", "wav", "ogg", "m4a", "flac"); add("image", "▶", "mp4", "webm", "mov"); add("plain", "Aa", "woff", "woff2", "ttf", "otf"); add("plain", "▤", "zip", "gz", "tar", "tgz", "vsix");
const BY_NAME: [RegExp, FileBadge][] = [
  [/^package(-lock)?\.json$/, { text: "{}", tone: TONE.system }],
  [/^[jt]sconfig.*\.json$/, { text: "{}", tone: TONE.ts }],
  [/^(readme|license|changelog)/i, { text: "i", tone: TONE.style }],
  [/^(dockerfile|docker-compose\.)/i, { text: "D", tone: TONE.style }],
  [/^\.git(ignore|attributes|modules)$/, { text: "G", tone: TONE.web }],
  [/^\.env/, { text: "=", tone: TONE.data }],
  [/\.(test|spec)\.[cm]?[jt]sx?$/, { text: "✓", tone: TONE.py }],
  [/^(\.eslintrc|eslint\.config|\.prettierrc|prettier\.config|vite\.config|next\.config|tailwind\.config|postcss\.config)/, { text: "⚙", tone: TONE.config }],
];

export function fileBadge(path: string): FileBadge {
  const name = path.split("/").pop() ?? path;
  return BY_NAME.find(([re]) => re.test(name))?.[1] ?? BY_EXT[name.includes(".") ? name.split(".").pop()!.toLowerCase() : ""] ?? { text: "·", tone: TONE.plain };
}

// ---------------------------------------------------------------- files that are looked at, not edited

/** The type a browser needs to show a file, or null when it can't be previewed. */
export const MEDIA: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", ico: "image/x-icon", bmp: "image/bmp", svg: "image/svg+xml",
  mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", m4a: "audio/mp4", flac: "audio/flac", mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime",
};
export const mediaType = (path: string): string | null => MEDIA[path.split(".").pop()?.toLowerCase() ?? ""] ?? null;
/** Text files that also have something to look at. */
export const HAS_PREVIEW = /\.(md|mdx|markdown|svg)$/i;
