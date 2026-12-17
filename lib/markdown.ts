// How model replies are rendered as Markdown in Chat (kept in a .ts module so tests render exactly the same thing).
// react-markdown escapes raw HTML (no rehype-raw) and drops unsafe URLs (javascript:, data:, vbscript:).
// Links a model writes open in a new tab without a referrer, so a click never navigates away from a running chat.
// Math ($…$, $$…$$, \(…\), \[…\]) is typeset by KaTeX, which builds its own safe markup (trust is off).
import { createElement, type ReactNode } from "react";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";

export const MD_PLUGINS = [remarkGfm, remarkMath];
export const MD_REHYPE = [[rehypeKatex, { throwOnError: false, strict: "ignore" }] as [typeof rehypeKatex, object]];

export const linkComponent = ({ href, children }: { href?: string; children?: ReactNode }) =>
  createElement("a", { href, target: "_blank", rel: "noopener noreferrer nofollow" }, children);

/**
 * Prepares a reply for the math plugin: \(…\) and \[…\] become $…$ and $$…$$, and a dollar sign used for money
 * ("$5 and $10") is escaped so it is not read as math. Code blocks and inline code are left untouched.
 */
export function prepareMath(text: string): string {
  if (!text.includes("$") && !text.includes("\\(") && !text.includes("\\[")) return text;
  return text
    .split(/(```[\s\S]*?(?:```|$))/)
    .map((part, i) => (i % 2 ? part : part.split(/(`[^`\n]*`)/).map((s, j) => (j % 2 ? s : prose(s))).join("")))
    .join("");
}

function prose(s: string): string {
  const converted = s
    .replace(/\\\[([\s\S]+?)\\\]/g, (_, m: string) => `$$${m}$$`)
    .replace(/\\\(([\s\S]+?)\\\)/g, (_, m: string) => `$${m.trim()}$`)
    // A display formula that starts a line ("$$x = 1$$", or "$$x = 1" continuing to "... = 2$$" lines later) is
    // put on lines of its own. The math plugin only reads $$ blocks whose fences stand alone: otherwise it drops
    // the first line and runs the block to the end of the reply.
    .replace(/(^|\n)[ \t]*\$\$(?!\s*\n)([\s\S]+?)\$\$[ \t]*(?=\n|$)/g, (_, start: string, m: string) => `${start}$$\n${m.trim()}\n$$`);
  return converted.split("\n").map(money).join("\n");
}

/** Escapes "$" before a number when it does not open a formula: no closing "$" follows, or the closing one comes after a space. */
function money(line: string): string {
  let out = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === "\\") { out += c + (line[i + 1] ?? ""); i++; continue; }
    if (c !== "$") { out += c; continue; }
    if (line[i + 1] === "$") { // display math: copy up to the closing $$
      const end = line.indexOf("$$", i + 2);
      if (end < 0) { out += line.slice(i); break; }
      out += line.slice(i, end + 2);
      i = end + 1;
      continue;
    }
    const end = line.indexOf("$", i + 1);
    const opensMath = end > i + 1 && !/\s/.test(line[i + 1]) && !/\s/.test(line[end - 1]);
    if (/\d/.test(line[i + 1] ?? "") && !opensMath) { out += "\\$"; continue; }
    if (end < 0 || !opensMath) { out += c; continue; }
    out += line.slice(i, end + 1);
    i = end;
  }
  return out;
}
