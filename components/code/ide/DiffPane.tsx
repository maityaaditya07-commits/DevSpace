"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "@/components/Icons";
import { blocksOf, changedPart, foldRows, sideRows, takeRows, type SideRow } from "@/lib/code/changes";
import { displayPath } from "@/lib/code/folders";
import { diffLines, diffStats } from "@/lib/diff";
import { setUserString, useUserString } from "@/lib/store";

/** Two versions of a file to compare. `load` is called once, when the comparison opens. */
export type Compare = {
  path: string;
  note: string;
  load: () => Promise<{ before: string; after: string }>;
  /** Moves one block of changes in or out of the staging area. `text` is what should be staged afterwards. */
  stage?: { label: "Stage" | "Unstage"; run: (text: string, sides: { before: string; after: string }) => Promise<void> };
};

const button = "grid size-6 place-items-center rounded text-muted hover:bg-surface hover:text-fg disabled:opacity-40";

/** A file's changes, side by side or in one column, over the editor. Long unchanged stretches are folded. */
export default function DiffPane({ compare, onOpen, onClose }: { compare: Compare; onOpen?: () => void; onClose: () => void }) {
  const [sides, setSides] = useState<{ before: string; after: string } | null>(null);
  const [error, setError] = useState("");
  const [whole, setWhole] = useState(false);
  const inline = useUserString("code:diff-inline") === "1";
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    compare.load().then((s) => { if (live) setSides(s); }, (e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [compare]);
  const { rows, stats, all, blocks } = useMemo(() => {
    const lines = sides ? diffLines(sides.before, sides.after) : [];
    const all = sideRows(lines);
    const ids = blocksOf(all);
    return { rows: whole ? all : foldRows(all, (r) => r.changed), stats: diffStats(lines), all, blocks: new Map(all.map((r, i) => [r, ids[i]])) };
  }, [sides, whole]);
  const changes = stats.added + stats.removed;
  const { stage } = compare;
  const move = async (block: number) => {
    if (!stage || !sides) return;
    const mine = (r: SideRow) => blocks.get(r) === block;
    try {
      await stage.run(takeRows(all, stage.label === "Stage" ? mine : (r) => !mine(r)), sides);
      setSides(await compare.load());
      setError("");
    } catch (e) { setError((e as Error).message); }
  };

  /** Scrolls to the next or previous block of changes. */
  const jump = (step: 1 | -1) => {
    const el = box.current;
    if (!el) return;
    const tops = [...el.querySelectorAll<HTMLElement>("[data-block]")].map((x) => x.offsetTop - 40);
    const at = el.scrollTop;
    const to = step === 1 ? tops.find((t) => t > at + 4) : tops.findLast((t) => t < at - 4);
    if (to !== undefined) el.scrollTo({ top: to, behavior: "smooth" });
  };

  return (
    <div role="region" aria-label={`Changes in ${displayPath(compare.path)}`} onKeyDown={(e) => { if (e.key === "Escape") onClose(); }} className="absolute inset-0 z-10 flex flex-col bg-bg">
      <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-x-1 whitespace-nowrap border-b border-line px-3 py-1 text-xs">
        <span className="min-w-40 flex-1 truncate">{displayPath(compare.path)} <span className="ml-1 text-faint">{compare.note}</span></span>
        {changes > 0 && <span className="mr-2 shrink-0 font-mono"><span className="text-nv-text">+{stats.added}</span> <span className="text-danger">−{stats.removed}</span></span>}
        <button onClick={() => jump(-1)} disabled={!changes} aria-label="Previous change" title="Previous change" className={button}><Icon name="arrowUp" className="size-3.5" /></button>
        <button onClick={() => jump(1)} disabled={!changes} aria-label="Next change" title="Next change" className={button}><Icon name="arrowUp" className="size-3.5 rotate-180" /></button>
        <button onClick={() => setUserString("code:diff-inline", inline ? "0" : "1")} className="rounded px-2 py-0.5 text-muted hover:bg-surface hover:text-fg">{inline ? "Side by side" : "One column"}</button>
        <button onClick={() => setWhole((w) => !w)} aria-pressed={whole} className="rounded px-2 py-0.5 text-muted hover:bg-surface hover:text-fg">{whole ? "Changes only" : "Whole file"}</button>
        {onOpen && <button onClick={onOpen} className="rounded px-2 py-0.5 text-muted hover:bg-surface hover:text-fg">Open file</button>}
        <button autoFocus onClick={onClose} aria-label="Close comparison" title="Close (Esc)" className={button}><Icon name="x" className="size-3.5" /></button>
      </div>
      {error && <p role="alert" className="p-3 text-xs text-danger">{error}</p>}
      {error && !sides ? null
        : !sides ? <p className="p-3 text-xs text-muted">Loading…</p>
        : !changes ? <p className="p-3 text-xs text-muted">These versions are the same.</p>
        : (
          <div ref={box} className="relative min-h-0 flex-1 overflow-auto py-1 font-mono text-[13px] leading-5">
            {rows.map((r, i) => {
              if (typeof r === "number") return <button key={i} onClick={() => setWhole(true)} className="my-1 block w-full bg-surface px-3 text-left font-sans text-xs leading-6 text-faint hover:text-fg">{r} unchanged line{r === 1 ? "" : "s"}</button>;
              const before = rows[i - 1];
              const starts = r.changed && (typeof before !== "object" || !before.changed);
              const row = inline ? <Inline key={i} row={r} starts={starts} /> : <Side key={i} row={r} starts={starts} />;
              return starts && stage ? (
                <div key={i} className="relative">
                  {row}
                  <button onClick={() => void move(blocks.get(r)!)} className="absolute right-2 top-0 z-10 rounded border border-line bg-surface px-1.5 font-sans text-[11px] leading-[18px] text-fg hover:border-nv">{stage.label}</button>
                </div>
              ) : row;
            })}
          </div>
        )}
    </div>
  );
}

function Text({ row, side }: { row: SideRow; side: "left" | "right" }) {
  const cell = row[side];
  if (!cell) return null;
  if (!row.changed || !row.left || !row.right) return <>{cell.text || " "}</>;
  const [from, to] = changedPart(row.left.text, row.right.text)[side === "left" ? "a" : "b"];
  return <>{cell.text.slice(0, from)}<mark className="rounded-sm bg-current/20 text-inherit">{cell.text.slice(from, to)}</mark>{cell.text.slice(to) || (cell.text ? "" : " ")}</>;
}
const tone = (row: SideRow, side: "left" | "right") => (!row.changed ? "text-muted" : !row[side] ? "bg-surface" : side === "left" ? "diff-del" : "diff-add");

function Side({ row, starts }: { row: SideRow; starts: boolean }) {
  return (
    <div data-block={starts || undefined} className="grid grid-cols-2">
      {(["left", "right"] as const).map((side) => (
        <div key={side} className={`flex min-w-0 ${side === "right" ? "border-l border-line" : ""} ${tone(row, side)}`}>
          <span className="w-11 shrink-0 select-none pr-2 text-right text-faint">{row[side]?.n}</span>
          <span className="min-w-0 flex-1 whitespace-pre-wrap break-all pr-2"><Text row={row} side={side} /></span>
        </div>
      ))}
    </div>
  );
}

function Inline({ row, starts }: { row: SideRow; starts: boolean }) {
  const line = (side: "left" | "right") => row[side] && (
    <div className={`flex ${tone(row, side)}`}>
      <span className="w-11 shrink-0 select-none pr-2 text-right text-faint">{row[side].n}</span>
      <span className="w-4 shrink-0 select-none">{row.changed ? (side === "left" ? "−" : "+") : ""}</span>
      <span className="min-w-0 flex-1 whitespace-pre-wrap break-all pr-2"><Text row={row} side={side} /></span>
    </div>
  );
  return <div data-block={starts || undefined}>{row.changed && line("left")}{line("right")}</div>;
}
