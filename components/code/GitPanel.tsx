"use client";
import { useState } from "react";
import { Icon } from "@/components/Icons";
import type { Files } from "@/lib/files";
import { gitAdd, gitCommit, NO_GIT, status, type Git } from "@/lib/git";

type Props = { git: Git; files: Files; onChange: (git: Git) => void };

const colour = { new: "text-nv-text", modified: "text-fg", deleted: "text-red-500" };

type Changes = ReturnType<typeof status>["staged"];

function List({ title, items }: { title: string; items: Changes }) {
  if (items.length === 0) return null;
  return (
    <section>
      <h3 className="mb-1.5 text-xs uppercase tracking-wide text-faint">{title}</h3>
      <ul className="space-y-1 font-mono text-sm">
        {items.map((c) => <li key={c.path} className="flex gap-3"><span className={`w-16 ${colour[c.status]}`}>{c.status}</span><span className="truncate">{c.path}</span></li>)}
      </ul>
    </section>
  );
}

/** Version control for the workspace: stage, commit, history. */
export default function GitPanel({ git, files, onChange }: Props) {
  const [message, setMessage] = useState("");
  const [note, setNote] = useState("");

  if (!git.init) {
    return (
      <div className="grid flex-1 place-items-center p-6 text-center">
        <div>
          <Icon name="branch" className="mx-auto size-9 text-faint" />
          <p className="mt-3 text-muted">This workspace is not a git repository yet.</p>
          <button onClick={() => onChange({ ...NO_GIT, init: true })} className="mt-4 rounded-lg bg-nv px-4 py-2 text-sm font-medium text-black transition-colors hover:bg-nv-hover">Initialize repository</button>
        </div>
      </div>
    );
  }

  const { staged, unstaged } = status(git, files);

  return (
    <div className="min-h-0 flex-1 space-y-6 overflow-y-auto p-4">
      <p className="flex items-center gap-2 text-sm text-muted"><Icon name="branch" className="size-4" /> {git.branch}</p>
      <List title="Staged" items={staged} />
      <List title="Changes" items={unstaged} />
      {!staged.length && !unstaged.length && <p className="text-sm text-faint">Working tree clean.</p>}

      <div className="space-y-2">
        <input value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Commit message" aria-label="Commit message" className="h-10 w-full rounded-lg border border-line bg-bg px-3 text-[15px] outline-none focus:border-nv" />
        <div className="flex items-center gap-2">
          <button onClick={() => onChange(gitAdd(git, files))} className="h-9 rounded-lg border border-line px-4 text-sm transition-colors hover:border-nv">Stage all</button>
          <button
            onClick={() => {
              const result = gitCommit(git, files, message.trim(), true);
              setNote(result.out);
              if (result.git !== git) { onChange(result.git); setMessage(""); }
            }}
            className="h-9 rounded-lg bg-nv px-4 text-sm font-medium text-black transition-colors hover:bg-nv-hover"
          >
            Commit all
          </button>
          <span className="truncate text-sm text-muted" role="status">{note}</span>
        </div>
      </div>

      <section>
        <h3 className="mb-2 text-xs uppercase tracking-wide text-faint">History</h3>
        {git.commits.length === 0 && <p className="text-sm text-faint">No commits yet.</p>}
        <ul className="space-y-2">
          {[...git.commits].reverse().map((c) => (
            <li key={c.id} className="rounded-xl border border-line px-3 py-2">
              <p className="truncate">{c.message}</p>
              <p className="font-mono text-xs text-faint">{c.id} · {new Date(c.time).toLocaleString()}</p>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
