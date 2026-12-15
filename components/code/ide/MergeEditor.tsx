"use client";
import { useMemo } from "react";

export type ConflictHunk = {
  index: number;
  startLine: number;
  endLine: number;
  currentLabel: string;
  incomingLabel: string;
  current: string;
  incoming: string;
  fullMatch: string;
  startOffset: number;
  endOffset: number;
};

const RE = /^<{7} ([^\n]*)\n([\s\S]*?)^={7}\n([\s\S]*?)^>{7} ([^\n]*)/gm;

export function parseConflicts(text: string): ConflictHunk[] {
  const out: ConflictHunk[] = [];
  RE.lastIndex = 0;
  for (let m = RE.exec(text); m; m = RE.exec(text)) {
    const startLine = text.slice(0, m.index).split("\n").length;
    const endLine = startLine + m[0].split("\n").length - 1;
    out.push({
      index: out.length,
      startLine,
      endLine,
      currentLabel: m[1].trim() || "Current",
      incomingLabel: m[4].trim() || "Incoming",
      current: m[2],
      incoming: m[3],
      fullMatch: m[0],
      startOffset: m.index,
      endOffset: m.index + m[0].length,
    });
  }
  return out;
}

/** 3-way Merge Editor bar/overlay for files with Git conflict markers. */
export default function MergeEditor({ text, onResolve, onClose }: {
  text: string;
  onResolve: (nextText: string) => void;
  onClose: () => void;
}) {
  const hunks = useMemo(() => parseConflicts(text), [text]);

  function apply(h: ConflictHunk, choice: "current" | "incoming" | "both") {
    const replacement = choice === "current" ? h.current : choice === "incoming" ? h.incoming : `${h.current}${h.incoming}`;
    const next = text.slice(0, h.startOffset) + replacement.replace(/\n$/, "") + text.slice(h.endOffset);
    onResolve(next);
  }

  function applyAll(choice: "current" | "incoming" | "both") {
    let next = text;
    for (const h of [...hunks].reverse()) {
      const replacement = choice === "current" ? h.current : choice === "incoming" ? h.incoming : `${h.current}${h.incoming}`;
      next = next.slice(0, h.startOffset) + replacement.replace(/\n$/, "") + next.slice(h.endOffset);
    }
    onResolve(next);
  }

  return (
    <div className="border-b border-line bg-surface px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-yellow-500">Merge Conflicts ({hunks.length})</span>
        {hunks.length > 0 && (
          <>
            <button onClick={() => applyAll("current")} className="rounded border border-line px-2 py-0.5 text-fg hover:border-nv">Accept All Current</button>
            <button onClick={() => applyAll("incoming")} className="rounded border border-line px-2 py-0.5 text-fg hover:border-nv">Accept All Incoming</button>
            <button onClick={() => applyAll("both")} className="rounded border border-line px-2 py-0.5 text-fg hover:border-nv">Accept All Both</button>
          </>
        )}
        <button onClick={onClose} className="ml-auto text-muted hover:text-fg">Close</button>
      </div>
      {hunks.length > 0 && (
        <ul className="mt-2 max-h-48 space-y-2 overflow-y-auto">
          {hunks.map((h) => (
            <li key={h.index} className="rounded border border-line bg-bg p-2">
              <div className="mb-1 flex flex-wrap items-center gap-2">
                <span className="text-faint">Lines {h.startLine}–{h.endLine}</span>
                <button onClick={() => apply(h, "current")} className="rounded bg-surface-2 px-2 py-0.5 text-nv-text hover:bg-nv/20">Accept {h.currentLabel}</button>
                <button onClick={() => apply(h, "incoming")} className="rounded bg-surface-2 px-2 py-0.5 text-cyan-400 hover:bg-cyan-500/20">Accept {h.incomingLabel}</button>
                <button onClick={() => apply(h, "both")} className="rounded bg-surface-2 px-2 py-0.5 text-fg hover:bg-surface">Accept Both</button>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                <pre className="max-h-24 overflow-auto rounded bg-surface p-1.5 font-mono text-[11px] text-fg">{h.current || "(empty)"}</pre>
                <pre className="max-h-24 overflow-auto rounded bg-surface p-1.5 font-mono text-[11px] text-fg">{h.incoming || "(empty)"}</pre>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
