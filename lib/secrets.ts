// Keeps API keys and tokens out of what models see, what is stored in history, and what tools return.
// Only high-confidence key formats plus the keys configured in Settings: ordinary words like "password" are left alone.

const KEY = /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}|\bnvapi-[A-Za-z0-9_-]{16,}|\bAIza[0-9A-Za-z_-]{30,}|\bgh[pousr]_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}|\bxox[abpr]-[A-Za-z0-9-]{10,}|\bAKIA[0-9A-Z]{16}\b|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g;
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g;
export const REDACTED = "[redacted secret]";

export function redactSecrets(text: string, known: string[] = []): { text: string; count: number } {
  let count = 0;
  let out = text;
  for (const k of known.filter((x) => x && x.length >= 8).sort((a, b) => b.length - a.length)) {
    if (out.includes(k)) {
      count += out.split(k).length - 1;
      out = out.split(k).join(REDACTED);
    }
  }
  out = out.replace(PRIVATE_KEY, () => {
    count++;
    return REDACTED;
  });
  out = out.replace(KEY, () => {
    count++;
    return REDACTED;
  });
  return { text: out, count };
}

/** The keys configured in Settings (connections), so they can be removed wherever they appear. */
export const keysOf = (c: { geminiKey?: string; endpoints?: { key: string }[]; serviceToken?: string } | null | undefined) =>
  [c?.geminiKey, ...(c?.endpoints ?? []).map((e) => e.key), c?.serviceToken].filter((k): k is string => !!k && k.length >= 8);

/** Text a tool wants to write that still contains a redaction placeholder would replace a real secret with it. */
export const containsRedaction = (text: string) => text.includes(REDACTED);
