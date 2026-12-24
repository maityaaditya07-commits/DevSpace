// Shared between the local service (node) and the browser client. Types and constants only.

export const AGENT_PORT = 4317;
export const AGENT_VERSION = "0.1.0";

/** Who is asking. The model's tools send "agent"; it is refused files that look like secrets. */
export type Actor = "user" | "agent";

export type Encoding = "utf8" | "utf16le" | "utf16be" | "latin1";

export type RootInfo = {
  id: string;
  name: string;
  path: string; // real absolute path on disk
  ignore: string[]; // names (or *.ext) hidden from listings, search and change events
  deny: string[]; // extra names the agent may never read or write, on top of the built-in secret patterns
  watching: boolean; // false when the OS refused to watch it; clients then re-check what they show
  watchError?: string;
  profile: "ask" | "balanced" | "autonomous" | "sandboxed";
  sandboxOf?: string;
  isolation?: "os" | "copy"; // sandboxes: OS-enforced write isolation, or a copy only
};

export type Entry = {
  name: string;
  path: string; // relative to the root, "/" separated
  kind: "file" | "dir" | "symlink";
  size: number;
  mtime: number;
  outside?: boolean; // a symlink that points outside the root: listed, never followed
};

export type FileData = {
  path: string;
  content: string | null; // null for binary files
  binary: boolean;
  encoding: Encoding;
  bom: boolean;
  size: number;
  mtime: number;
  hash: string; // sha256 of the bytes on disk, for conflict detection
};

export type FsEvent = { seq: number; root: string; path: string; type: "change" | "delete"; kind: "file" | "dir" | "unknown"; at: number };

export type ApiError = { error: { code: string; message: string } };

export const DEFAULT_IGNORE = [
  "node_modules", ".git", ".next", "dist", "build", "out", "coverage", ".cache", ".turbo", ".parcel-cache",
  ".svelte-kit", ".nuxt", ".output", ".vercel", "__pycache__", ".pytest_cache", ".mypy_cache", ".venv", "venv",
  "target", ".gradle", ".idea", ".DS_Store", "Thumbs.db",
];

export const MAX_READ_BYTES = 5_000_000;
export const MAX_MEDIA_BYTES = 50_000_000;
export const MAX_BODY_BYTES = 12_000_000;
