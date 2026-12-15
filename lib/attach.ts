import type { Attachment } from "./stream";

const TEXT = /\.(txt|md|json|csv|js|jsx|ts|tsx|mjs|py|html|css|java|c|cpp|h|go|rs|sh|yml|yaml|xml|sql|log|toml)$/i;
export const MAX_FILES = 5;

const readDataUrl = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });

/** Turns picked files into attachments. Text files and images are supported; anything else is reported back. */
export async function readFiles(files: File[], existing: number): Promise<{ ok: Attachment[]; rejected: string[] }> {
  const ok: Attachment[] = [];
  const rejected: string[] = [];
  for (const file of files) {
    if (existing + ok.length >= MAX_FILES) {
      rejected.push(`${file.name} (limit is ${MAX_FILES} files)`);
    } else if (file.type.startsWith("image/")) {
      if (file.size > 4_000_000) rejected.push(`${file.name} (over 4 MB)`);
      else ok.push({ name: file.name, kind: "image", dataUrl: await readDataUrl(file) });
    } else if (TEXT.test(file.name) || file.type.startsWith("text/")) {
      if (file.size > 200_000) rejected.push(`${file.name} (over 200 KB)`);
      else ok.push({ name: file.name, kind: "text", text: await file.text() });
    } else {
      rejected.push(`${file.name} (PDFs and Office files can't be read yet)`);
    }
  }
  return { ok, rejected };
}
