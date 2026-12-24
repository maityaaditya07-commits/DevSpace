"use client";
import { useState } from "react";
import ConfirmDialog from "@/components/ConfirmDialog";
import { Icon, type IconName } from "@/components/Icons";
import type { Files } from "@/lib/files";
import { compare, gitAdd, gitCommit, gitDiscard, gitStage, gitUnstage, head, NO_GIT, status, type FileChange, type Git } from "@/lib/git";
import type { Compare } from "./ide/DiffPane";

type Props = { git: Git; files: Files; onChange: (git: Git, files?: Files) => void; onCompare: (c: Compare) => void; onOpen: (path: string) => void };

const TONE = { new: "text-nv-text", modified: "text-warn", deleted: "text-danger" };

function Row({ change, onClick, actions }: { change: FileChange; onClick: () => void; actions?: [icon: IconName, label: string, run: () => void][] }) {
  const { path, status: what } = change;
  return (
    <li className="group flex h-6 items-center rounded pr-1 hover:bg-surface">
      <button onClick={onClick} title={`Compare ${path}`} className="flex min-w-0 flex-1 items-center gap-1.5 pl-2 text-left">
        <span className="truncate text-fg">{path.split("/").pop()}</span>
        <span className="truncate text-[11px] text-faint">{path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ""}</span>
      </button>
      <span className="flex opacity-0 focus-within:opacity-100 group-hover:opacity-100">
        {actions?.map(([icon, label, run]) => <button key={label} onClick={run} aria-label={`${label} ${path}`} title={label} className="grid size-5 place-items-center rounded text-muted hover:bg-surface-2 hover:text-fg"><Icon name={icon} className="size-3.5" /></button>)}
      </span>
      <span className={`w-14 shrink-0 text-right text-[11px] ${TONE[what]}`}>{what}</span>
    </li>
  );
}

/** Version control for a browser session: compare, stage, discard, commit and look back. */
export default function GitPanel({ git, files, onChange, onCompare, onOpen }: Props) {
  const [message, setMessage] = useState("");
  const [note, setNote] = useState("");
  const [discarding, setDiscarding] = useState<string | null>(null);
  const [opened, setOpened] = useState<string | null>(null); // the commit whose files are listed

  if (!git.init) {
    return (
      <div className="grid flex-1 place-items-center p-6 text-center">
        <div>
          <Icon name="branch" className="mx-auto size-9 text-faint" />
          <p className="mt-3 text-muted">Keep versions of this project and see what changed.</p>
          <button onClick={() => onChange({ ...NO_GIT, init: true })} className="mt-4 rounded-lg bg-nv px-4 py-2 text-sm font-medium text-on-nv transition-colors hover:bg-nv-hover">Start tracking changes</button>
        </div>
      </div>
    );
  }

  const { staged, unstaged } = status(git, files);
  const last = head(git);
  const base = git.index ?? last;
  const show = (path: string, note: string, before?: string, after?: string) => onCompare({ path, note, load: async () => ({ before: before ?? "", after: after ?? "" }) });
  const commit = () => {
    const result = gitCommit(git, files, message.trim(), !staged.length); // with nothing staged, everything is committed
    setNote(result.out.split("\n")[0]);
    if (result.git !== git) { onChange(result.git); setMessage(""); }
  };

  return (
    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-3 pb-4 text-[13px]">
      <p className="flex items-center gap-2 text-muted"><Icon name="branch" className="size-3.5" /> {git.branch}</p>
      <form onSubmit={(e) => { e.preventDefault(); if (message.trim()) commit(); }} className="space-y-2">
        <input value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Describe the changes" aria-label="Commit message" className="h-8 w-full rounded-lg border border-line bg-bg px-2.5 outline-none focus:border-nv" />
        <button disabled={!message.trim() || (!staged.length && !unstaged.length)} className="h-8 w-full rounded-lg bg-nv font-medium text-on-nv transition-colors hover:bg-nv-hover disabled:bg-surface-2 disabled:text-faint">{staged.length ? `Commit ${staged.length} staged` : "Commit all"}</button>
        {note && <p role="status" className="truncate text-xs text-muted">{note}</p>}
      </form>

      {staged.length > 0 && (
        <section>
          <h3 className="mb-1 text-xs text-faint">Staged</h3>
          <ul>{staged.map((c) => <Row key={c.path} change={c} onClick={() => show(c.path, "last commit and staged", last[c.path], git.index?.[c.path])} actions={[["x", "Unstage", () => onChange(gitUnstage(git, c.path))]]} />)}</ul>
        </section>
      )}
      {unstaged.length > 0 && (
        <section>
          <div className="mb-1 flex items-center text-xs text-faint">
            <h3 className="flex-1">Changes</h3>
            <button onClick={() => onChange(gitAdd(git, files))} className="hover:text-fg">Stage all</button>
          </div>
          <ul>
            {unstaged.map((c) => (
              <Row key={c.path} change={c} onClick={() => show(c.path, git.index ? "staged and now" : "last commit and now", base[c.path], files[c.path])} actions={[
                ...(c.status === "deleted" ? [] : [["file", "Open", () => onOpen(c.path)] as [IconName, string, () => void]]),
                ["retry", "Discard", () => setDiscarding(c.path)],
                ["plus", "Stage", () => onChange(gitStage(git, files, c.path))],
              ]} />
            ))}
          </ul>
        </section>
      )}
      {!staged.length && !unstaged.length && <p className="text-xs text-faint">Nothing has changed since the last commit.</p>}

      <section>
        <h3 className="mb-1 text-xs text-faint">History</h3>
        {git.commits.length === 0 && <p className="text-xs text-faint">Your commits will be listed here.</p>}
        <ul>
          {git.commits.map((c, i) => ({ c, before: git.commits[i - 1]?.files ?? {} })).reverse().map(({ c, before }) => (
            <li key={c.id}>
              <button onClick={() => setOpened(opened === c.id ? null : c.id)} aria-expanded={opened === c.id} className="flex w-full items-center gap-2 rounded px-2 py-1 text-left hover:bg-surface">
                <span className="min-w-0 flex-1 truncate">{c.message}</span>
                <span className="shrink-0 text-[11px] text-faint">{new Date(c.time).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
              </button>
              {opened === c.id && <ul className="mb-1 ml-3 border-l border-line pl-1">{compare(before, c.files).map((x) => <Row key={x.path} change={x} onClick={() => show(x.path, `in ${c.id}`, before[x.path], c.files[x.path])} />)}</ul>}
            </li>
          ))}
        </ul>
      </section>
      {discarding && (
        <ConfirmDialog
          title="Discard changes?"
          message={<><span className="font-medium text-fg">{discarding}</span> goes back to its {git.index ? "staged" : "last committed"} version. This can&apos;t be undone.</>}
          confirmLabel="Discard"
          onCancel={() => setDiscarding(null)}
          onConfirm={() => { onChange(git, gitDiscard(git, files, discarding)); setDiscarding(null); }}
        />
      )}
    </div>
  );
}
