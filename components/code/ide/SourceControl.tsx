"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Icon } from "@/components/Icons";
import { displayPath, extraKey } from "@/lib/code/folders";
import { LocalError, type Checkpoint, type GitCommit, type GitRemote, type GitStash, type GitStatus, type LocalClient } from "@/lib/local/client";
import { subscribeRoot } from "@/lib/local/watch";
import type { GitFile } from "@/local/git";

export type Git = { status: GitStatus | { repo: false } | null; error: string; refresh: () => void };

/** Real Git status for a folder, refreshed when files change (and every few seconds as a fallback). */
export function useGitStatus(client: LocalClient | null, root: string | null): Git {
  const [status, setStatus] = useState<GitStatus | { repo: false } | null>(null);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    if (!client || !root) return;
    let live = true;
    client.gitStatus(root).then((s) => { if (live) { setStatus(s); setError(""); } }, (e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [client, root, tick]);
  useEffect(() => {
    if (!client || !root) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const off = subscribeRoot(client, root, () => { clearTimeout(t); t = setTimeout(refresh, 400); });
    const poll = setInterval(refresh, 8000);
    return () => { off(); clearTimeout(t); clearInterval(poll); };
  }, [client, root, refresh]);
  return { status, error, refresh };
}

const LETTER: Record<string, string> = { M: "M", A: "A", D: "D", R: "R", C: "C", T: "M", U: "!", "?": "U" };
const TONE: Record<string, string> = { M: "text-yellow-500", A: "text-nv-text", U: "text-nv-text", D: "text-red-500", R: "text-cyan-500", C: "text-cyan-500", "!": "text-red-500" };

/** One letter per file, for the Explorer and tabs: M modified, U untracked, A added, D deleted, ! conflict. */
export function decorations(status: Git["status"]): Map<string, string> {
  const out = new Map<string, string>();
  if (!status?.repo) return out;
  for (const f of status.files) out.set(f.path, f.conflicted ? "!" : f.untracked ? "U" : LETTER[f.worktree !== "." ? f.worktree : f.index] ?? "M");
  return out;
}
export const decorationTone = (letter: string) => TONE[letter] ?? "text-muted";

type Props = {
  client: LocalClient;
  root: string;
  git: Git;
  onOpen: (path: string) => void;
  onDiff: (path: string, staged: boolean) => void;
  onNote: (note: string) => void;
};

export default function SourceControl({ client, root, git, onOpen, onDiff, onNote }: Props) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [branchMenu, setBranchMenu] = useState(false);
  const [confirm, setConfirm] = useState<{ text: string; run: () => Promise<void> } | null>(null);
  const [checkpoints, setCheckpoints] = useState<Checkpoint[] | null>(null);
  const [cpChanges, setCpChanges] = useState<{ id: string; changes: { path: string; change: string }[] } | null>(null);
  const [stashes, setStashes] = useState<GitStash[] | null>(null);
  const [remotes, setRemotes] = useState<GitRemote[] | null>(null);
  const [commits, setCommits] = useState<GitCommit[] | null>(null);
  const [remoteForm, setRemoteForm] = useState(false);
  const [remoteName, setRemoteName] = useState("origin");
  const [remoteUrl, setRemoteUrl] = useState("");
  const [cloneUrl, setCloneUrl] = useState<string | null>(null);
  const { status, refresh } = git;

  const act = useCallback(async (fn: () => Promise<unknown>, after?: string) => {
    setBusy(true);
    try {
      await fn();
      if (after) onNote(after);
    } catch (e) {
      onNote((e as Error).message);
    } finally {
      setBusy(false);
      refresh();
    }
  }, [onNote, refresh]);

  const actWithApproval = useCallback(async (fn: (approvalId?: string) => Promise<unknown>, after?: string) => {
    setBusy(true);
    try {
      await fn();
      if (after) onNote(after);
    } catch (e) {
      if (e instanceof LocalError && e.code === "needs_approval" && e.details?.approval) {
        const app = e.details.approval as { id: string; summary: string; reason: string };
        setConfirm({
          text: `Approve ${app.summary} (${app.reason})?`,
          run: async () => {
            await client.decide(app.id, true);
            await act(() => fn(app.id), after);
          },
        });
      } else {
        onNote((e as Error).message);
      }
    } finally {
      setBusy(false);
      refresh();
    }
  }, [client, onNote, refresh, act]);

  const loadCheckpoints = useCallback(() => client.checkpoints(root).then(setCheckpoints, () => setCheckpoints([])), [client, root]);
  const loadStashes = useCallback(() => client.gitStashList(root).then(setStashes, () => setStashes([])), [client, root]);
  const loadRemotes = useCallback(() => client.gitRemotes(root).then(setRemotes, () => setRemotes([])), [client, root]);
  const loadLog = useCallback(() => client.gitLog(root, 40).then(setCommits, () => setCommits([])), [client, root]);

  const groups = useMemo(() => {
    const files = status?.repo ? status.files : [];
    return {
      conflicts: files.filter((f) => f.conflicted),
      staged: files.filter((f) => f.staged),
      changes: files.filter((f) => f.unstaged && !f.conflicted),
    };
  }, [status]);

  if (git.error && !status) return <p className="px-3 text-xs text-red-500">{git.error}</p>;
  if (!status) return <p className="px-3 text-xs text-muted">Reading the repository…</p>;
  if (!status.repo) {
    return (
      <div className="space-y-3 px-3 text-xs text-muted">
        <p>This folder is not a Git repository.</p>
        <button disabled={busy} onClick={() => void act(() => client.gitInit(root), "Initialized a Git repository.")} className="w-full rounded bg-nv py-1.5 text-[13px] font-medium text-black disabled:opacity-50">Initialize Repository</button>
        <p>Checkpoints and change tracking need a repository. Nothing is committed until you commit.</p>
      </div>
    );
  }

  const commit = () => {
    if (!message.trim() || !groups.staged.length) return;
    void act(async () => {
      const c = await client.gitCommit(root, message);
      setMessage("");
      onNote(`Committed ${c.hash.slice(0, 7)}: ${c.subject}`);
    });
  };

  const discard = (files: GitFile[]) =>
    setConfirm({
      text: files.length === 1 ? `Discard changes in ${files[0].path}?` : `Discard all ${files.length} changes?`,
      run: () => act(() => client.gitDiscard(root, files.map((f) => f.path)), "Discarded. A checkpoint was saved first, and untracked files went to the DevSpace trash."),
    });

  const row = (f: GitFile, kind: "conflict" | "staged" | "change") => {
    const letter = f.conflicted ? "!" : kind === "staged" ? LETTER[f.index] ?? "M" : f.untracked ? "U" : LETTER[f.worktree] ?? "M";
    const shown = displayPath(f.path);
    const name = shown.split("/").pop();
    const dir = shown.includes("/") ? shown.slice(0, shown.lastIndexOf("/")) : "";
    const title = f.origPath ? `${displayPath(f.origPath)} → ${shown}` : shown;
    return (
      <li key={`${kind}:${f.path}`} className="group flex h-[22px] items-center pl-5 pr-1 hover:bg-surface">
        <button onClick={() => (kind === "conflict" || f.untracked || f.worktree === "D" && kind === "change" ? onOpen(f.path) : onDiff(f.path, kind === "staged"))} title={title} className={`flex min-w-0 flex-1 items-center gap-1.5 text-left ${f.index === "D" || f.worktree === "D" ? "line-through" : ""}`}>
          <span className="truncate text-fg">{name}</span>
          <span className="truncate text-[11px] text-faint">{dir}</span>
        </button>
        <span className="flex opacity-0 group-hover:opacity-100">
          <IconButton icon="file" label="Open File" onClick={() => onOpen(f.path)} />
          {kind === "change" && <IconButton icon="retry" label="Discard Changes" onClick={() => discard([f])} />}
          {kind === "change" && <IconButton icon="plus" label="Stage Changes" onClick={() => void act(() => client.gitStage(root, [f.path]))} />}
          {kind === "staged" && <IconButton icon="x" label="Unstage Changes" onClick={() => void act(() => client.gitUnstage(root, [f.path]))} />}
          {kind === "conflict" && <IconButton icon="check" label="Mark as Resolved" onClick={() => void act(() => client.gitResolve(root, f.path))} />}
        </span>
        <span className={`w-4 shrink-0 text-center text-[11px] font-bold ${decorationTone(letter)}`}>{letter}</span>
      </li>
    );
  };

  const group = (title: string, files: GitFile[], kind: "conflict" | "staged" | "change", actions: React.ReactNode) =>
    files.length > 0 && (
      <section>
        <div className="group flex h-[22px] items-center pl-1 pr-1 text-[11px] font-bold uppercase tracking-wide">
          <Icon name="chevronRight" className="size-3.5 rotate-90" />
          <span className="flex-1 pl-1">{title}</span>
          <span className="flex opacity-0 group-hover:opacity-100">{actions}</span>
          <span className="ml-1 rounded-full bg-surface-2 px-1.5 font-normal">{files.length}</span>
        </div>
        <ul>{files.map((f) => row(f, kind))}</ul>
      </section>
    );

  return (
    <div className="flex min-h-0 flex-1 flex-col text-[13px]">
      <div className="space-y-2 px-3 pb-2">
        <div className="relative flex items-center gap-1">
          <button onClick={() => setBranchMenu((v) => !v)} className="flex min-w-0 flex-1 items-center gap-1.5 rounded border border-line px-2 py-1 text-left hover:border-nv" title="Switch or create a branch">
            <Icon name="branch" className="size-3.5 shrink-0" />
            <span className="truncate">{status.branch ?? `detached at ${status.head?.slice(0, 7) ?? "?"}`}</span>
            {(status.ahead > 0 || status.behind > 0) && <span className="shrink-0 text-[11px] text-faint">↑{status.ahead} ↓{status.behind}</span>}
          </button>
          <IconButton icon="retry" label="Refresh" onClick={refresh} />
          {branchMenu && <BranchMenu client={client} root={root} onClose={() => setBranchMenu(false)} onDone={(text) => { setBranchMenu(false); onNote(text); refresh(); }} />}
        </div>
        <div className="flex flex-wrap gap-1 text-[11px]">
          <button disabled={busy} onClick={() => void actWithApproval((a) => client.gitFetch(root, undefined, a).then((r) => onNote(r.output)))} className="rounded border border-line px-2 py-0.5 text-muted hover:border-nv hover:text-fg disabled:opacity-40">Fetch</button>
          <button disabled={busy} onClick={() => void actWithApproval((a) => client.gitPull(root, undefined, undefined, a).then((r) => onNote(r.output)))} className="rounded border border-line px-2 py-0.5 text-muted hover:border-nv hover:text-fg disabled:opacity-40">Pull</button>
          <button disabled={busy} onClick={() => void actWithApproval((a) => client.gitPush(root, undefined, undefined, false, a).then((r) => onNote(r.output)))} className="rounded border border-line px-2 py-0.5 text-muted hover:border-nv hover:text-fg disabled:opacity-40">Push</button>
          <button disabled={busy} onClick={() => setCloneUrl((u) => (u === null ? "" : null))} className="rounded border border-line px-2 py-0.5 text-muted hover:border-nv hover:text-fg disabled:opacity-40">Clone…</button>
        </div>
        {cloneUrl !== null && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!cloneUrl.trim()) return;
              const u = cloneUrl.trim();
              setCloneUrl(null);
              void actWithApproval((a) => client.gitClone(root, u, undefined, a).then((r) => onNote(r.output)));
            }}
            className="flex gap-1"
          >
            <input value={cloneUrl} onChange={(e) => setCloneUrl(e.target.value)} placeholder="https://github.com/user/repo.git" className="h-6 min-w-0 flex-1 rounded border border-line bg-bg px-2 text-xs outline-none focus:border-nv" />
            <button type="submit" className="rounded bg-nv px-2 text-xs text-black">Clone</button>
          </form>
        )}
        {status.operation && (
          <p className="rounded border border-yellow-500/50 px-2 py-1 text-xs text-yellow-500">
            A {status.operation} is in progress{groups.conflicts.length ? ` with ${groups.conflicts.length} conflict${groups.conflicts.length === 1 ? "" : "s"}` : ""}. Resolve, stage, then commit. To abort, run git {status.operation} --abort in the terminal.
          </p>
        )}
        {status.outsideRoot && <p className="text-[11px] text-faint">This folder is inside a larger repository; only its own files are shown.</p>}
        <textarea
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); commit(); } }}
          placeholder={`Message (${/Mac/.test(typeof navigator !== "undefined" ? navigator.platform : "") ? "⌘" : "Ctrl+"}Enter to commit on "${status.branch ?? "HEAD"}")`}
          aria-label="Commit message"
          rows={Math.min(6, Math.max(1, message.split("\n").length))}
          className="block w-full resize-none rounded border border-line bg-bg px-2 py-1 outline-none focus:border-nv"
        />
        <button onClick={commit} disabled={busy || !message.trim() || !groups.staged.length || groups.conflicts.length > 0} title={!groups.staged.length ? "Stage changes first" : undefined} className="flex w-full items-center justify-center gap-1.5 rounded bg-nv py-1 font-medium text-black disabled:opacity-40">
          <Icon name="check" className="size-3.5" /> Commit{groups.staged.length ? ` ${groups.staged.length} file${groups.staged.length === 1 ? "" : "s"}` : ""}
        </button>
      </div>

      {confirm && (
        <div role="alertdialog" className="mx-3 mb-2 rounded border border-line bg-surface p-2 text-xs">
          <p>{confirm.text}</p>
          <p className="mt-1 text-faint">A checkpoint is saved first, so you can restore them.</p>
          <div className="mt-2 flex gap-2">
            <button autoFocus onClick={() => { const c = confirm; setConfirm(null); void c.run(); }} className="rounded bg-nv px-2 py-0.5 text-black">Discard</button>
            <button onClick={() => setConfirm(null)} className="rounded px-2 py-0.5 text-muted hover:text-fg">Cancel</button>
          </div>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto pb-2">
        {group("Merge Changes", groups.conflicts, "conflict", null)}
        {group("Staged Changes", groups.staged, "staged", <IconButton icon="x" label="Unstage All" onClick={() => void act(() => client.gitUnstage(root, groups.staged.map((f) => f.path)))} />)}
        {group("Changes", groups.changes, "change", (
          <>
            <IconButton icon="retry" label="Discard All Changes" onClick={() => discard(groups.changes)} />
            <IconButton icon="plus" label="Stage All Changes" onClick={() => void act(() => client.gitStage(root, groups.changes.map((f) => f.path)))} />
          </>
        ))}
        {!status.files.length && <p className="px-3 py-1 text-xs text-faint">No changes.</p>}

        <section className="mt-2 border-t border-line pt-1">
          <div className="flex h-[22px] items-center pl-1 pr-1 text-[11px] font-bold uppercase tracking-wide">
            <button onClick={() => (checkpoints ? setCheckpoints(null) : void loadCheckpoints())} className="flex flex-1 items-center gap-1 text-left">
              <Icon name="chevronRight" className={`size-3.5 transition-transform ${checkpoints ? "rotate-90" : ""}`} /> Checkpoints
            </button>
            <IconButton icon="plus" label="Save a Checkpoint Now" onClick={() => void act(async () => { await client.createCheckpoint(root, "Saved by you"); await loadCheckpoints(); }, "Checkpoint saved.")} />
          </div>
          {checkpoints && (
            <ul>
              {checkpoints.length === 0 && <li className="px-5 text-xs text-faint">None yet. DevSpace saves one before each agent request and before discards.</li>}
              {checkpoints.map((c) => (
                <li key={c.id} className="px-2">
                  <div className="group flex h-[22px] items-center gap-1 pl-3 hover:bg-surface">
                    <span className="min-w-0 flex-1 truncate" title={c.label}>{c.label}</span>
                    <span className="shrink-0 text-[11px] text-faint">{new Date(c.at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
                    <span className="flex opacity-0 group-hover:opacity-100">
                      <IconButton icon="diff" label="What changed since" onClick={() => void client.checkpointChanges(root, c.id).then((changes) => setCpChanges({ id: c.id, changes }), (e: Error) => onNote(e.message))} />
                      <IconButton icon="rewind" label="Restore" onClick={() => setConfirm({ text: `Put the folder back as it was at "${c.label}"?`, run: () => act(() => client.restoreCheckpoint(root, c.id).then((r) => onNote(`Restored ${r.restored.length} file${r.restored.length === 1 ? "" : "s"}${r.removed.length ? `; ${r.removed.length} newer file(s) moved to the trash` : ""}. The state before restoring was saved as a checkpoint.`))) })} />
                    </span>
                  </div>
                  {cpChanges?.id === c.id && (
                    <ul className="mb-1 ml-3 border-l border-line pl-2 text-xs">
                      {cpChanges.changes.length === 0 && <li className="text-faint">No differences.</li>}
                      {cpChanges.changes.map((x) => <li key={x.path} className="flex gap-1.5"><span className={decorationTone(x.change === "A" ? "U" : x.change)}>{x.change === "A" ? "new" : x.change === "D" ? "deleted" : "changed"}</span><button onClick={() => onOpen(x.path)} className="truncate hover:underline">{displayPath(x.path)}</button></li>)}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="mt-2 border-t border-line pt-1">
          <div className="flex h-[22px] items-center pl-1 pr-1 text-[11px] font-bold uppercase tracking-wide">
            <button onClick={() => (stashes ? setStashes(null) : void loadStashes())} className="flex flex-1 items-center gap-1 text-left">
              <Icon name="chevronRight" className={`size-3.5 transition-transform ${stashes ? "rotate-90" : ""}`} /> Stashes
            </button>
            <IconButton icon="plus" label="Stash All Changes" onClick={() => void act(async () => { await client.gitStashPush(root); await loadStashes(); }, "Changes stashed.")} />
          </div>
          {stashes && (
            <ul>
              {stashes.length === 0 && <li className="px-5 text-xs text-faint">No stashes.</li>}
              {stashes.map((s) => (
                <li key={s.ref} className="group flex h-[22px] items-center gap-1 pl-5 pr-1 hover:bg-surface">
                  <span className="min-w-0 flex-1 truncate text-xs" title={s.message}>{s.ref}: {s.message}</span>
                  <span className="flex opacity-0 group-hover:opacity-100">
                    <IconButton icon="rewind" label="Pop Stash" onClick={() => void act(async () => { await client.gitStashPop(root, s.ref); await loadStashes(); }, `Popped ${s.ref}.`)} />
                    <IconButton icon="trash" label="Drop Stash" onClick={() => void act(async () => { await client.gitStashDrop(root, s.ref); await loadStashes(); }, `Dropped ${s.ref}.`)} />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="mt-2 border-t border-line pt-1">
          <div className="flex h-[22px] items-center pl-1 pr-1 text-[11px] font-bold uppercase tracking-wide">
            <button onClick={() => (remotes ? setRemotes(null) : void loadRemotes())} className="flex flex-1 items-center gap-1 text-left">
              <Icon name="chevronRight" className={`size-3.5 transition-transform ${remotes ? "rotate-90" : ""}`} /> Remotes
            </button>
            <IconButton icon="plus" label="Add Remote" onClick={() => { if (!remotes) void loadRemotes(); setRemoteForm((v) => !v); }} />
          </div>
          {remoteForm && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!remoteName.trim() || !remoteUrl.trim()) return;
                void act(async () => { await client.gitRemoteAdd(root, remoteName.trim(), remoteUrl.trim()); setRemoteForm(false); setRemoteUrl(""); await loadRemotes(); }, "Remote added.");
              }}
              className="space-y-1 px-3 py-1"
            >
              <input value={remoteName} onChange={(e) => setRemoteName(e.target.value)} placeholder="Name (origin)" className="h-6 w-full rounded border border-line bg-bg px-2 text-xs outline-none" />
              <input value={remoteUrl} onChange={(e) => setRemoteUrl(e.target.value)} placeholder="https://github.com/..." className="h-6 w-full rounded border border-line bg-bg px-2 text-xs outline-none" />
              <button type="submit" className="rounded bg-nv px-2 py-0.5 text-xs text-black">Save Remote</button>
            </form>
          )}
          {remotes && (
            <ul>
              {remotes.length === 0 && <li className="px-5 text-xs text-faint">No remotes configured.</li>}
              {remotes.map((r) => (
                <li key={r.name} className="group flex h-[22px] items-center gap-1 pl-5 pr-1 hover:bg-surface">
                  <span className="shrink-0 font-mono text-xs text-nv-text">{r.name}</span>
                  <span className="min-w-0 flex-1 truncate text-xs text-faint" title={r.url}>{r.url}</span>
                  <IconButton icon="trash" label={`Remove ${r.name}`} onClick={() => void act(async () => { await client.gitRemoteRemove(root, r.name); await loadRemotes(); })} />
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="mt-2 border-t border-line pt-1">
          <div className="flex h-[22px] items-center pl-1 pr-1 text-[11px] font-bold uppercase tracking-wide">
            <button onClick={() => (commits ? setCommits(null) : void loadLog())} className="flex flex-1 items-center gap-1 text-left">
              <Icon name="chevronRight" className={`size-3.5 transition-transform ${commits ? "rotate-90" : ""}`} /> History Graph
            </button>
            {commits && <IconButton icon="retry" label="Refresh History" onClick={() => void loadLog()} />}
          </div>
          {commits && (
            <ul className="space-y-0.5 px-3 py-1">
              {commits.length === 0 && <li className="text-xs text-faint">No commits yet.</li>}
              {commits.map((c, idx) => (
                <li key={c.hash} className="flex items-start gap-2 text-xs">
                  <div className="flex flex-col items-center pt-1">
                    <span className={`size-2 rounded-full ${c.parents.length > 1 ? "bg-cyan-500" : "bg-nv"}`} />
                    {idx < commits.length - 1 && <span className="h-4 w-px bg-line" />}
                  </div>
                  <div className="min-w-0 flex-1 pb-1">
                    <div className="flex items-center gap-1">
                      <span className="font-mono text-[11px] text-faint">{c.short}</span>
                      {c.refs.map((ref) => <span key={ref} className="rounded bg-nv/20 px-1 text-[10px] text-nv-text">{ref}</span>)}
                    </div>
                    <p className="truncate text-fg" title={`${c.subject} — ${c.author}`}>{c.subject}</p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

function IconButton({ icon, label, onClick }: { icon: Parameters<typeof Icon>[0]["name"]; label: string; onClick: () => void }) {
  return (
    <button onClick={onClick} aria-label={label} title={label} className="grid size-5 place-items-center rounded text-muted hover:bg-surface-2 hover:text-fg">
      <Icon name={icon} className="size-3.5" />
    </button>
  );
}

function BranchMenu({ client, root, onClose, onDone }: { client: LocalClient; root: string; onClose: () => void; onDone: (note: string) => void }) {
  const [list, setList] = useState<{ name: string; current: boolean; remote: boolean }[] | null>(null);
  const [filter, setFilter] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    client.gitBranches(root).then((b) => { if (live) setList(b); }, (e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [client, root]);
  const go = async (name: string, create: boolean) => {
    try {
      await client.gitSwitch(root, name, create);
      onDone(create ? `Created and switched to ${name}.` : `Switched to ${name}.`);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const shown = (list ?? []).filter((b) => b.name.toLowerCase().includes(filter.toLowerCase()));
  const local = (name: string) => name.replace(/^[^/]+\//, "");
  return (
    <div className="absolute left-0 right-0 top-full z-20 mt-1 rounded border border-line bg-surface shadow-lg" onKeyDown={(e) => e.key === "Escape" && onClose()}>
      <input autoFocus value={filter} onChange={(e) => setFilter(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && filter.trim() && !shown.some((b) => b.name === filter.trim())) void go(filter.trim(), true); }} placeholder="Branch name: pick, or type a new one" aria-label="Branch" className="m-1 block h-7 w-[calc(100%-8px)] rounded border border-nv bg-bg px-2 outline-none" />
      {error && <p className="whitespace-pre-wrap px-2 pb-1 text-xs text-red-500">{error}</p>}
      <ul className="max-h-60 overflow-y-auto pb-1">
        {filter.trim() && !shown.some((b) => b.name === filter.trim()) && (
          <li><button onClick={() => void go(filter.trim(), true)} className="flex w-full items-center gap-1.5 px-2 py-1 text-left hover:bg-surface-2"><Icon name="plus" className="size-3.5" /> Create new branch “{filter.trim()}”</button></li>
        )}
        {list === null && !error && <li className="px-2 py-1 text-xs text-faint">Loading…</li>}
        {shown.map((b) => (
          <li key={(b.remote ? "r:" : "l:") + b.name}>
            <button disabled={b.current} onClick={() => void go(b.remote ? local(b.name) : b.name, false)} className="flex w-full items-center gap-1.5 px-2 py-1 text-left hover:bg-surface-2 disabled:text-faint">
              <Icon name="branch" className="size-3.5" /> <span className="truncate">{b.name}</span>
              <span className="ml-auto text-[11px] text-faint">{b.current ? "current" : b.remote ? "remote" : ""}</span>
            </button>
          </li>
        ))}
      </ul>
      <button onClick={onClose} className="w-full border-t border-line py-1 text-xs text-muted hover:text-fg">Close</button>
    </div>
  );
}

export type ScmFolder = { rootId: string; name: string; extraName: string | null };

/** Multi-folder wrapper around SourceControl: shows a folder picker when more than one folder is open. */
export function MultiSourceControl({ client, folders, primaryGit, onOpen, onDiff, onNote }: {
  client: LocalClient;
  folders: ScmFolder[];
  primaryGit: Git;
  onOpen: (path: string) => void;
  onDiff: (path: string, staged: boolean) => void;
  onNote: (note: string) => void;
}) {
  const [selected, setSelected] = useState(folders[0]?.rootId ?? "");
  const active = folders.find((f) => f.rootId === selected) ?? folders[0];
  const isPrimary = active?.rootId === folders[0]?.rootId;
  const extraGit = useGitStatus(client, isPrimary ? null : active?.rootId ?? null);
  const git = isPrimary ? primaryGit : extraGit;
  const keyOf = (p: string) => (active?.extraName ? extraKey(active.extraName, p) : p);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {folders.length > 1 && (
        <div className="px-3 pb-2">
          <select
            value={active?.rootId ?? ""}
            onChange={(e) => setSelected(e.target.value)}
            aria-label="Repository folder"
            className="h-7 w-full rounded border border-line bg-bg px-2 text-xs text-fg outline-none focus:border-nv"
          >
            {folders.map((f) => (
              <option key={f.rootId} value={f.rootId}>{f.name}</option>
            ))}
          </select>
        </div>
      )}
      {active && (
        <SourceControl
          client={client}
          root={active.rootId}
          git={git}
          onOpen={(p) => onOpen(keyOf(p))}
          onDiff={(p, staged) => onDiff(keyOf(p), staged)}
          onNote={onNote}
        />
      )}
    </div>
  );
}
