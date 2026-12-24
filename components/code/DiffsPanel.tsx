"use client";
import { useMemo } from "react";
import type { Change } from "@/lib/agent";
import { diffLines, diffStats } from "@/lib/diff";
import type { Verdict } from "@/lib/workspace";
import DiffView from "./DiffView";

export type Pending = { index: number; change: Change; before: string | undefined };
type Props = { pending: Pending[]; onDecide: (index: number, changes: Change[], verdict: Verdict) => void };

function Item({ p, onDecide }: { p: Pending; onDecide: Props["onDecide"] }) {
  const lines = useMemo(
    () => (p.change.content === null ? (p.before ?? "").split("\n").map((text) => ({ t: "-" as const, text })) : diffLines(p.before ?? "", p.change.content)),
    [p],
  );
  const { added, removed } = diffStats(lines);
  return (
    <section className="overflow-hidden rounded-xl border border-line">
      <header className="flex items-center gap-3 px-3 py-2.5 text-sm">
        <span className="text-faint">{p.change.content === null ? "Delete" : p.before === undefined ? "New" : "Edit"}</span>
        <span className="min-w-0 flex-1 truncate font-mono">{p.change.path}</span>
        <span className="text-muted">+{added} −{removed}</span>
      </header>
      <DiffView lines={lines} tall />
      <footer className="flex gap-2 border-t border-line px-3 py-2">
        <button onClick={() => onDecide(p.index, [p.change], "accepted")} className="rounded-lg bg-nv px-3 py-1 text-sm font-medium text-on-nv transition-colors hover:bg-nv-hover">Accept <kbd className="ml-1 text-xs opacity-60">y</kbd></button>
        <button onClick={() => onDecide(p.index, [p.change], "rejected")} className="rounded-lg border border-line px-3 py-1 text-sm transition-colors hover:border-faint">Reject <kbd className="ml-1 text-xs opacity-60">n</kbd></button>
      </footer>
    </section>
  );
}

/** Every change the agent proposed that has not been accepted or rejected yet. Press y or n to decide the first one. */
export default function DiffsPanel({ pending, onDecide }: Props) {
  if (pending.length === 0) {
    return <div className="grid flex-1 place-items-center p-6 text-center text-faint">No pending changes. Edits the agent proposes will appear here.</div>;
  }
  const first = pending[0];
  return (
    <div
      tabIndex={0}
      aria-label="Pending changes"
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "y") onDecide(first.index, [first.change], "accepted");
        if (e.key === "n") onDecide(first.index, [first.change], "rejected");
      }}
      className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 outline-none"
    >
      <div className="flex items-center gap-4 text-sm">
        <span className="text-muted">{pending.length} pending</span>
        <button onClick={() => pending.forEach((p) => onDecide(p.index, [p.change], "accepted"))} className="text-nv-text hover:underline">Accept all</button>
        <button onClick={() => pending.forEach((p) => onDecide(p.index, [p.change], "rejected"))} className="text-faint hover:text-fg">Reject all</button>
        <span className="ml-auto text-faint">Click here, then press y or n</span>
      </div>
      {pending.map((p) => <Item key={`${p.index}:${p.change.path}`} p={p} onDecide={onDecide} />)}
    </div>
  );
}
