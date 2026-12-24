"use client";
import { useState } from "react";
import type { LocalClient } from "@/lib/local/client";
import type { RootInfo } from "@/local/protocol";

type Change = { path: string; change: "added" | "changed" | "deleted" };

/** Shown in a sandbox session: what it is, what it changed, and the choice to apply the result or throw it away. */
export default function SandboxBar({ client, root, onNote, onDiscarded }: { client: LocalClient; root: RootInfo; onNote: (s: string) => void; onDiscarded: () => void }) {
  const [changes, setChanges] = useState<Change[] | null>(null);
  const [confirm, setConfirm] = useState<"apply" | "discard" | null>(null);
  const [busy, setBusy] = useState(false);

  const review = async () => {
    if (changes) return setChanges(null);
    try {
      setChanges(await client.sandboxChanges(root.id));
    } catch (e) {
      onNote((e as Error).message);
    }
  };
  const run = async () => {
    const what = confirm;
    setConfirm(null);
    setBusy(true);
    try {
      if (what === "apply") {
        const r = await client.applySandbox(root.id);
        setChanges(null);
        onNote(`Applied ${r.applied.length} change${r.applied.length === 1 ? "" : "s"} to the original folder${r.checkpoint ? " (a checkpoint was saved first)" : ""}.${r.conflicts.length ? ` Skipped ${r.conflicts.length} file(s) that changed in the original since the sandbox was made: ${r.conflicts.join(", ")}.` : ""}`);
      } else if (what === "discard") {
        await client.discardSandbox(root.id);
        onDiscarded();
      }
    } catch (e) {
      onNote((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mb-2 rounded-xl border border-line bg-surface px-3 py-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1">
          <b>Sandbox.</b> <span className="text-muted">A disposable copy; the original folder is untouched until you apply. {root.isolation === "os" ? "macOS blocks writes outside the copy." : "Copy only: this computer has no OS isolation, so commands can still reach outside it."}</span>
        </span>
        <button disabled={busy} onClick={() => void review()} className="rounded-lg border border-line px-2.5 py-1 text-xs hover:border-faint">{changes ? "Hide changes" : "Review changes"}</button>
        <button disabled={busy} onClick={() => setConfirm("apply")} className="rounded-lg bg-nv px-2.5 py-1 text-xs font-medium text-on-nv">Apply to folder</button>
        <button disabled={busy} onClick={() => setConfirm("discard")} className="rounded-lg px-2.5 py-1 text-xs text-muted hover:text-fg">Discard</button>
      </div>
      {confirm && (
        <div role="alertdialog" className="mt-2 flex flex-wrap items-center gap-2 border-t border-line pt-2 text-xs">
          <span className="min-w-0 flex-1">{confirm === "apply" ? "Copy the sandbox's changes into the original folder? Files you changed there since are skipped, never overwritten." : "Delete this sandbox and everything in it? This can't be undone."}</span>
          <button autoFocus onClick={() => void run()} className="rounded bg-nv px-2 py-0.5 text-on-nv">{confirm === "apply" ? "Apply" : "Discard sandbox"}</button>
          <button onClick={() => setConfirm(null)} className="rounded px-2 py-0.5 text-muted hover:text-fg">Cancel</button>
        </div>
      )}
      {changes && (
        <ul className="mt-2 max-h-40 overflow-y-auto border-t border-line pt-2 font-mono text-xs">
          {changes.length === 0 && <li className="font-sans text-faint">No changes yet.</li>}
          {changes.map((c) => <li key={c.path}><span className={c.change === "deleted" ? "text-danger" : c.change === "added" ? "text-nv-text" : "text-yellow-500"}>{c.change.padEnd(8)}</span> {c.path}</li>)}
        </ul>
      )}
    </div>
  );
}
