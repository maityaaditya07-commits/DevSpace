import type { Attachment } from "./stream";
import { extractKind, MAX_UPLOAD_BYTES } from "./extract-kind";

const TEXT = /\.(txt|md|mdx|json|csv|tsv|js|jsx|ts|tsx|mjs|cjs|py|html|htm|css|scss|java|kt|c|cc|cpp|h|hpp|cs|go|rs|rb|php|swift|sh|bash|zsh|ps1|yml|yaml|xml|svg|sql|log|toml|ini|env\.example|gitignore|vue|svelte|astro|r|lua|dart|tex)$/i;
const OFFICE = /\.(docx?|pptx?|xlsx?|odt|odp|ods|pages|key|numbers)$/i;
const SKIP_DIRS = /(^|\/)(node_modules|\.git|\.next|dist|build|out|\.venv|venv|__pycache__|\.cache|coverage|target)\//;
export const MAX_FILES = 5;
const MAX_TEXT = 200_000;
const MAX_FOLDER_TEXT = 120_000; // about 30k tokens, so most free models can still answer

const readDataUrl = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });

/** The file's type, from its name when the browser doesn't say (some systems leave audio and video untyped). */
function mimeOf(file: File): string {
  if (file.type) return file.type;
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  return ({ pdf: "application/pdf", mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", ogg: "audio/ogg", flac: "audio/flac", webm: "video/webm", mp4: "video/mp4", mov: "video/quicktime", mkv: "video/x-matroska" } as Record<string, string>)[ext] ?? "";
}

/** Sends a PDF, audio or video file to DevSpace's server, which reads it into text with a free model. */
async function readOnServer(file: File, mime: string): Promise<string> {
  const res = await fetch("/api/extract", { method: "POST", headers: { "Content-Type": mime }, body: file });
  if (!res.ok) throw new Error((await res.text().catch(() => "")) || `could not be read (${res.status})`);
  const j = (await res.json()) as { text: string; by: string };
  const what = extractKind(mime) === "pdf" ? "Content" : extractKind(mime) === "video" ? "Description and transcript" : "Transcript";
  return `[${what} of ${file.name}, read by ${j.by}]\n\n${j.text}`;
}

/**
 * Turns picked files into attachments: images are sent as pictures, text and code as text, and PDFs, audio and
 * video are read into text on the server. Anything else is reported back with the reason.
 */
export async function readFiles(files: File[], existing: number, onProgress?: (status: string) => void): Promise<{ ok: Attachment[]; rejected: string[] }> {
  const ok: Attachment[] = [];
  const rejected: string[] = [];
  for (const file of files) {
    const mime = mimeOf(file);
    if (existing + ok.length >= MAX_FILES) {
      rejected.push(`${file.name} (limit is ${MAX_FILES} files)`);
    } else if (mime.startsWith("image/") && !/svg/.test(mime)) {
      if (file.size > 4_000_000) rejected.push(`${file.name} (over 4 MB)`);
      else ok.push({ name: file.name, kind: "image", dataUrl: await readDataUrl(file) });
    } else if (TEXT.test(file.name) || mime.startsWith("text/")) {
      if (file.size > MAX_TEXT) rejected.push(`${file.name} (over 200 KB)`);
      else ok.push({ name: file.name, kind: "text", text: await file.text() });
    } else if (extractKind(mime)) {
      if (file.size > MAX_UPLOAD_BYTES) { rejected.push(`${file.name} (over 4 MB)`); continue; }
      onProgress?.(`Reading ${file.name}…`);
      try {
        ok.push({ name: file.name, kind: "text", text: await readOnServer(file, mime) });
      } catch (e) {
        rejected.push(`${file.name} (${(e as Error).message})`);
      }
    } else if (OFFICE.test(file.name)) {
      rejected.push(`${file.name} (save Office files as PDF first)`);
    } else {
      rejected.push(`${file.name} (this file type can't be read)`);
    }
  }
  onProgress?.("");
  return { ok, rejected };
}

/**
 * A picked folder becomes one attachment: its text and code files, each under its path, skipping dependency and
 * build folders, binaries and anything past the size budget (which is reported).
 */
export async function readFolder(files: File[]): Promise<{ attachment: Attachment | null; skipped: number; name: string }> {
  const path = (f: File) => (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
  const name = path(files[0] ?? new File([], "folder")).split("/")[0] || "folder";
  let budget = MAX_FOLDER_TEXT;
  let skipped = 0;
  const parts: string[] = [];
  const listed: string[] = [];
  for (const f of [...files].sort((a, b) => path(a).localeCompare(path(b)))) {
    const p = path(f);
    if (SKIP_DIRS.test(p) || !(TEXT.test(f.name) || f.type.startsWith("text/")) || f.size > MAX_TEXT || f.size > budget) { skipped++; continue; }
    const text = await f.text();
    budget -= text.length;
    listed.push(p);
    parts.push(`--- ${p} ---\n${text}`);
  }
  if (!parts.length) return { attachment: null, skipped, name };
  const header = `[Folder ${name}: ${listed.length} file${listed.length === 1 ? "" : "s"}${skipped ? `, ${skipped} skipped (binary, too large or in build/dependency folders)` : ""}]`;
  return { attachment: { name: `${name}/`, kind: "text", text: `${header}\n\n${parts.join("\n\n")}` }, skipped, name };
}
