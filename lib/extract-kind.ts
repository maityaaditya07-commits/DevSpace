// Shared by the browser and the server: which uploads the server reads into text, and the upload size limit.

/** Vercel refuses request bodies over 4.5 MB, so uploads stay under 4 MB everywhere. */
export const MAX_UPLOAD_BYTES = 4_000_000;

export type ExtractKind = "pdf" | "video" | "audio";

export function extractKind(mime: string): ExtractKind | null {
  const t = mime.split(";")[0].trim().toLowerCase();
  if (t === "application/pdf") return "pdf";
  if (/^video\/(mp4|mpeg|quicktime|webm|x-msvideo|x-flv|3gpp|x-matroska)$/.test(t)) return "video";
  if (/^audio\/(wav|x-wav|wave|webm|ogg|mpeg|mp3|mp4|aac|flac|x-m4a|m4a)$/.test(t)) return "audio";
  return null;
}
