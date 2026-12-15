"use client";
import { useMemo } from "react";
import { Icon } from "@/components/Icons";
import { IMPROVE, parseRewrite, type ImproveKind } from "@/lib/code/assist";
import { diffLines } from "@/lib/diff";
import DiffView from "../DiffView";

export type ReviewState = { id: number; path: string; kind: ImproveKind; from: number; to: number; original: string; raw: string; done: boolean; error?: string; model: string };

/** A rewrite suggested by the model, as a diff that streams in. Nothing changes until Accept (and Accept is undoable). */
export default function AiReview({ review, onAccept, onDiscard, onStop }: { review: ReviewState; onAccept: (code: string) => void; onDiscard: () => void; onStop: () => void }) {
  const parsed = useMemo(() => parseRewrite(review.raw), [review.raw]);
  const lines = useMemo(() => (parsed.code !== null ? diffLines(review.original, parsed.code) : []), [parsed.code, review.original]);
  const unchanged = parsed.complete && parsed.code !== null && parsed.code === review.original;
  return (
    <div className="absolute inset-x-0 bottom-0 z-20 flex max-h-[70%] flex-col border-t border-nv/60 bg-bg shadow-2xl">
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-line px-3 text-xs">
        <Icon name="layers" className="size-3.5 text-nv-text" />
        <span className="min-w-0 flex-1 truncate">
          <b>AI: {IMPROVE[review.kind].label}</b> <span className="text-faint">{review.path} · {review.model}</span>
        </span>
        {!review.done && <span className="shimmer">Writing…</span>}
        {!review.done && <button onClick={onStop} className="rounded px-2 py-0.5 text-muted hover:bg-surface hover:text-fg">Stop</button>}
        <button onClick={onDiscard} aria-label="Discard suggestion" className="grid size-6 place-items-center rounded text-muted hover:bg-surface hover:text-fg"><Icon name="x" className="size-3.5" /></button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {review.error && <p className="px-3 py-2 text-xs text-red-500">{review.error}</p>}
        {parsed.code === null && !review.error && <p className="px-3 py-2 text-xs text-muted">{review.done ? "The model didn't return code. Try again or pick another model." : "Waiting for the model…"}</p>}
        {unchanged && <p className="px-3 py-2 text-xs text-muted">The model suggests no changes.</p>}
        {parsed.code !== null && !unchanged && <DiffView lines={lines} />}
        {parsed.notes.length > 0 && (
          <ul className="space-y-0.5 border-t border-line px-3 py-2 text-xs text-muted">
            {parsed.notes.map((n, i) => <li key={i}>• {n}</li>)}
          </ul>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2 border-t border-line px-3 py-1.5 text-xs">
        <span className="min-w-0 flex-1 text-faint">Check the change before accepting. You can undo it with {typeof navigator !== "undefined" && /Mac/.test(navigator.platform) ? "⌘Z" : "Ctrl+Z"}.</span>
        <button onClick={onDiscard} className="rounded border border-line px-2.5 py-1 hover:border-faint">Discard</button>
        <button disabled={!parsed.complete || parsed.code === null || unchanged} onClick={() => parsed.code !== null && onAccept(parsed.code)} className="rounded bg-nv px-2.5 py-1 font-medium text-black disabled:opacity-40">Accept</button>
      </div>
    </div>
  );
}
