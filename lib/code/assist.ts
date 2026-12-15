// The editor's AI help, as pure functions: prompts, cleaning model output, context windows, caching, and a local
// keyword autocorrect that needs no model at all. No DOM, no network.
import { isSensitive } from "@/local/secrets";
import type { ApiMsg } from "../stream";
import type { LanguageId } from "./text";

// ---------------------------------------------------------------- context

export const CONTEXT_BEFORE = 3000;
export const CONTEXT_AFTER = 1000;
export const MAX_SUGGESTION_LINES = 8;

/** The text before and after the cursor, cut at line starts so the model sees whole lines. */
export function contextAround(doc: string, pos: number, before = CONTEXT_BEFORE, after = CONTEXT_AFTER) {
  let start = Math.max(0, pos - before);
  if (start > 0) start = doc.indexOf("\n", start) + 1 || start;
  let end = Math.min(doc.length, pos + after);
  if (end < doc.length) end = Math.max(pos, doc.lastIndexOf("\n", end));
  return { prefix: doc.slice(start, pos), suffix: doc.slice(pos, end) };
}

/** Suggest at the end of a line, or before closing brackets/quotes; not in the middle of a word or a blank file. */
export function shouldSuggest(lineBefore: string, lineAfter: string, prefix: string): boolean {
  if (!/^[\s)\]}>"'`;,]*$/.test(lineAfter)) return false;
  if (/\w$/.test(lineBefore) && lineBefore.trim().length < 2) return false;
  return prefix.trim().length >= 8;
}

/** Credential files never go to a model. */
export const mayAssist = (path: string) => !isSensitive(path);

// ---------------------------------------------------------------- prompts

const LANG_NAME: Partial<Record<LanguageId, string>> = { typescript: "TypeScript", tsx: "TypeScript (React)", javascript: "JavaScript", jsx: "JavaScript (React)", python: "Python", html: "HTML", css: "CSS", scss: "SCSS", json: "JSON", markdown: "Markdown", shell: "shell script", yaml: "YAML" };
const lang = (l: LanguageId) => LANG_NAME[l] ?? "code";

export function inlinePrompt(path: string, language: LanguageId, prefix: string, suffix: string): ApiMsg[] {
  return [
    {
      role: "system",
      content: `You complete ${lang(language)} code at the cursor, like an editor's autocomplete. Reply with ONLY the text to insert at <CURSOR>: no explanation, no markdown fences, no repetition of the code before the cursor. Keep it short (at most ${MAX_SUGGESTION_LINES} lines) and consistent with the surrounding style. If nothing useful fits, reply with nothing.`,
    },
    { role: "user", content: `File: ${path}\n\n${prefix}<CURSOR>${suffix}` },
  ];
}

export type ImproveKind = "fix" | "improve" | "optimize" | "simplify" | "document";
export const IMPROVE: Record<ImproveKind, { label: string; ask: string }> = {
  fix: { label: "Fix", ask: "Fix the errors and bugs in this code. Change as little as possible." },
  improve: { label: "Improve", ask: "Improve this code: clearer names and structure, fewer bugs, same behaviour." },
  optimize: { label: "Optimize", ask: "Make this code faster and use less memory where it clearly helps, keeping the same behaviour and readability." },
  simplify: { label: "Simplify", ask: "Simplify this code: remove duplication and unnecessary complexity, keeping the same behaviour." },
  document: { label: "Add comments", ask: "Add concise doc comments and comments where the code is not obvious. Do not change the code itself." },
};

export function rewritePrompt(kind: ImproveKind, path: string, language: LanguageId, code: string, around: { before: string; after: string }, problem?: string): ApiMsg[] {
  return [
    {
      role: "system",
      content: `You rewrite a part of a ${lang(language)} file. ${IMPROVE[kind].ask} Reply with the full replacement for the marked part in ONE fenced code block, then at most 3 short bullet points saying what you changed. Keep the original indentation. Do not invent APIs that are not used or imported in the file.`,
    },
    {
      role: "user",
      content: `File: ${path}${problem ? `\nProblem reported by the editor: ${problem}` : ""}\n\nContext before:\n${around.before.slice(-1500)}\n\n<<<REWRITE THIS PART\n${code}\nEND>>>\n\nContext after:\n${around.after.slice(0, 800)}`,
    },
  ];
}

// ---------------------------------------------------------------- cleaning model output

/** Turns a model reply into text to insert at the cursor, or "" when it isn't usable. */
export function cleanCompletion(raw: string, prefix: string, suffix: string): string {
  let text = raw.replace(/\r\n/g, "\n");
  const fence = /```[\w-]*\n([\s\S]*?)(```|$)/.exec(text);
  if (fence) text = fence[1];
  if (/^(sure|here('s| is)|certainly|the (code|completion))\b/i.test(text.trim())) return "";
  text = text.replace(/<\/?CURSOR>/g, "");
  // Models often repeat the line up to the cursor: drop the overlap.
  const line = prefix.slice(prefix.lastIndexOf("\n") + 1);
  if (line.trim() && text.startsWith(line)) text = text.slice(line.length);
  else if (line.trim() && text.trimStart().startsWith(line.trim())) text = text.trimStart().slice(line.trim().length);
  // ...or repeat what already follows the cursor.
  const next = suffix.split("\n")[0].trim();
  if (next && text.trimEnd().endsWith(next)) text = text.trimEnd().slice(0, -next.length);
  const lines = text.split("\n").slice(0, MAX_SUGGESTION_LINES);
  while (lines.length > 1 && !lines[lines.length - 1].trim()) lines.pop();
  text = lines.join("\n").replace(/\s+$/, (m) => (m.includes("\n") ? "" : m));
  return text.trim() ? text : "";
}

/** The code block and the notes after it, from a rewrite reply (also while it is still streaming). */
export function parseRewrite(raw: string): { code: string | null; notes: string[]; complete: boolean } {
  const m = /```[\w-]*\n([\s\S]*?)(```|$)/.exec(raw);
  if (!m) return { code: null, notes: [], complete: false };
  const complete = m[2] === "```";
  const after = complete ? raw.slice(m.index + m[0].length) : "";
  const notes = after.split("\n").map((l) => l.replace(/^\s*[-*•]\s*/, "").trim()).filter(Boolean).slice(0, 3);
  return { code: m[1].replace(/\n$/, ""), notes, complete };
}

// ---------------------------------------------------------------- cache

export class Lru<V> {
  private map = new Map<string, V>();
  private max: number;
  constructor(max = 50) {
    this.max = max;
  }
  get(k: string): V | undefined {
    const v = this.map.get(k);
    if (v !== undefined) {
      this.map.delete(k);
      this.map.set(k, v);
    }
    return v;
  }
  set(k: string, v: V) {
    this.map.delete(k);
    this.map.set(k, v);
    if (this.map.size > this.max) this.map.delete(this.map.keys().next().value!);
  }
}

export const cacheKey = (path: string, prefix: string, suffix: string) => `${path}\u0000${prefix.slice(-600)}\u0000${suffix.slice(0, 200)}`;

// ---------------------------------------------------------------- local autocorrect (no model, instant)

const JS_WORDS = ["function", "return", "const", "let", "await", "async", "class", "extends", "implements", "interface", "import", "export", "default", "typeof", "instanceof", "constructor", "prototype", "undefined", "false", "true", "null", "while", "switch", "case", "break", "continue", "throw", "catch", "finally", "string", "number", "boolean", "console", "document", "window", "length", "Promise", "JSON", "require", "useState", "useEffect", "useMemo", "useCallback", "readonly", "private", "public", "protected", "static", "delete", "yield", "debugger", "this"];
const PY_WORDS = ["return", "import", "from", "lambda", "print", "while", "class", "True", "False", "None", "self", "yield", "raise", "except", "finally", "global", "nonlocal", "assert", "continue", "break", "elif", "else", "with", "async", "await", "range", "len", "list", "dict", "tuple", "isinstance", "__init__", "super"];
const WORDS: Partial<Record<LanguageId, string[]>> = { javascript: JS_WORDS, jsx: JS_WORDS, typescript: JS_WORDS, tsx: JS_WORDS, python: PY_WORDS };

/** Damerau-Levenshtein distance capped at 2 (cheap: words are short). */
export function editDistance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 1) return 2;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)] as number[]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/**
 * The keyword a mistyped word was meant to be, or null. Conservative on purpose: only well-known keywords and
 * globals, one edit away, with a single candidate, and never a word the file uses elsewhere (that's a name of
 * yours, not a typo). `fileWords`: words that appear in the file other than this occurrence.
 */
export function autocorrectWord(word: string, language: LanguageId, fileWords: Set<string>): string | null {
  const words = WORDS[language];
  if (!words || word.length < 4 || words.includes(word) || fileWords.has(word)) return null;
  const swapped = (w: string) => w.length === word.length && [...w].sort().join("") === [...word].sort().join("");
  // Swapped letters (retrun, cosnt) from 4 letters; other slips only in longer words, so a new name like "cast"
  // is never turned into "case".
  const hits = words.filter((w) => w.length >= 4 && w[0].toLowerCase() === word[0].toLowerCase() && editDistance(word, w) === 1 && (swapped(w) || word.length >= 6));
  return hits.length === 1 ? hits[0] : null;
}

/** Identifiers used in the file, counted (a word used twice is intentional). */
export function wordsIn(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const m of text.matchAll(/[A-Za-z_$][\w$]*/g)) counts.set(m[0], (counts.get(m[0]) ?? 0) + 1);
  return counts;
}
