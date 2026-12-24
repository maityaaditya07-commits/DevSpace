import { memo } from "react";
import type { Span } from "@/lib/ansi";
import { links, type TermLink } from "@/lib/code/links";

export const TERM_COLOR: Record<string, string> = {
  faint: "text-faint", red: "text-danger", green: "text-nv-text", yellow: "text-warn", blue: "text-blue-500", magenta: "text-fuchsia-500", cyan: "text-cyan-500", fg: "text-fg",
};
const signature = (spans: Span[]) => spans.map((s) => `${s.color ?? ""}${s.bold ? "!" : ""}${s.text}`).join("\u0001");

type Props = { spans: Span[]; root: string; onOpen?: (path: string, line: number) => void };

/** One line of terminal output. Web addresses open in a new tab, "file:line" opens the file; colours may split a link. */
const Row = memo(function Row({ spans, root, onOpen }: Props & { sig: string }) {
  let at = 0;
  const slice = (from: number, to: number) => {
    const out: React.ReactNode[] = [];
    let pos = 0;
    for (const [i, s] of spans.entries()) {
      const a = Math.max(from, pos);
      const b = Math.min(to, pos + s.text.length);
      if (a < b) out.push(<span key={i} className={`${s.color ? TERM_COLOR[s.color] : ""} ${s.bold ? "font-semibold" : ""}`}>{s.text.slice(a - pos, b - pos)}</span>);
      pos += s.text.length;
    }
    return out;
  };
  return links(spans.map((s) => s.text).join(""), root).map(({ text, link }, i) => {
    const part = slice(at, (at += text.length));
    if (!link || ("path" in link && !onOpen)) return <span key={i}>{part}</span>;
    return "url" in link
      ? <a key={i} href={link.url} target="_blank" rel="noreferrer" className="underline decoration-faint underline-offset-2 hover:decoration-current">{part}</a>
      : <button key={i} onClick={(e) => { e.stopPropagation(); openPlace(link, onOpen); }} title={`Open ${link.path} at line ${link.line}`} className="text-left underline decoration-faint underline-offset-2 hover:decoration-current">{part}</button>;
  });
}, (a, b) => a.sig === b.sig && a.root === b.root && a.onOpen === b.onOpen);

const openPlace = (link: TermLink, onOpen: Props["onOpen"]) => { if ("path" in link) onOpen?.(link.path, link.line); };

// The screen edits its lines in place, so a line is compared by what it shows.
export default function TermLine(p: Props) {
  return <Row {...p} sig={signature(p.spans)} />;
}
