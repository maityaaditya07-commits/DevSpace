"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Icon } from "@/components/Icons";
import { displayPath, extraKey } from "@/lib/code/folders";
import { LocalError, type Checkpoint, type GitCommit, type GitRemote, type GitStash, type GitStatus, type GitTag, type LocalClient, type Operation } from "@/lib/local/client";
import { subscribeRoot } from "@/lib/local/watch";
import type { GitFile } from "@/local/git";
import type { Compare } from "./DiffPane";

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
const TONE: Record<string, string> = { M: "text-warn", A: "text-nv-text", U: "text-nv-text", D: "text-danger", R: "text-cyan-500", C: "text-cyan-500", "!": "text-danger" };

/** One letter per file, for the Explorer and tabs: M modified, U untracked, A added, D deleted, ! conflict. */
export function decorations(status: Git["status"]): Map<string, string> {
  const out = new Map<string, string>();
  if (!status?.repo) return out;
  for (const f of status.files) out.set(f.path, f.conflicted ? "!" : f.untracked ? "U" : LETTER[f.worktree !== "." ? f.worktree : f.index] ?? "M");
  return out;
}
const BINARY = "(binary file)";
/** Git keeps Unix line breaks for a file you edit with Windows ones: compared as Git would. */
export const sameBreaks = (text: string, like: string) => (like.includes("\r\n") ? text : text.replace(/\r\n/g, "\n"));

export const decorationTone = (letter: string) => TONE[letter] ?? "text-muted";

type Props = {
  client: LocalClient;
  root: string;
  git: Git;
  onOpen: (path: string) => void;
  onCompare: (c: Compare) => void;
  onNote: (note: string) => void;
};

export default function SourceControl({ client, root, git, onOpen, onCompare, onNote }: Props) {
  const [opened, setOpened] = useState<{ hash: string; files: { path: string; change: "A" | "D" | "M" }[] } | null>(null); // the commit whose files are listed
  const { status, refresh } = git;
  const working = async (path: string) => {
    try {
      const f = await client.read(root, path);
      return f.binary ? BINARY : (f.content ?? "");
    } catch (e) {
      if ((e as LocalError).status === 404) return "";
      throw e;
    }
  };
  const onDiff = (path: string, staged: boolean) => onCompare({
    path,
    note: staged ? "last commit and staged" : "staged and now",
    load: async () => {
      const [commit, index] = await Promise.all([client.gitShow(root, path, "HEAD"), client.gitShow(root, path, "index")]);
      return staged ? { before: commit ?? "", after: index ?? "" } : { before: index ?? commit ?? "", after: sameBreaks(await working(path), index ?? "") };
    },
    stage: { label: staged ? "Unstage" : "Stage", run: async (text, sides) => { if (sides.after === BINARY) throw new Error("This file is not text, so it can only be staged as a whole."); await client.gitStageText(root, path, text, staged ? sides.after : sides.before); refresh(); } },
  });
  const inCommit = (path: string, hash: string) => onCompare({
    path,
    note: `in ${hash.slice(0, 7)}`,
    load: async () => ({ before: (await client.gitShow(root, path, `${hash}^`)) ?? "", after: (await client.gitShow(root, path, hash)) ?? "" }),
  });
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [branchMenu, setBranchMenu] = useState(false);
  const [confirm, setConfirm] = useState<{ text: string; yes?: string; note?: string; run: () => Promise<void> } | null>(null);
  const [checkpoints, setCheckpoints] = useState<Checkpoint[] | null>(null);
  const [cpChanges, setCpChanges] = useState<{ id: string; changes: { path: string; change: string }[] } | null>(null);
  const [tags, setTags] = useState<GitTag[] | null>(null);
  const [tagFor, setTagFor] = useState<string | null>(null); // the commit a new tag is being typed for
  const [stashes, setStashes] = useState<GitStash[] | null>(null);
  const [remotes, setRemotes] = useState<GitRemote[] | null>(null);
  const [commits, setCommits] = useState<GitCommit[] | null>(null);
  const [remoteForm, setRemoteForm] = useState(false);
  const [remoteName, setRemoteName] = useState("origin");
  const [remoteUrl, setRemoteUrl] = useState("");
  const [cloneUrl, setCloneUrl] = useState<string | null>(null);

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
          text: `Run ${app.summary}? It ${app.reason}.`,
          yes: "Run",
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
  const loadTags = useCallback(() => client.gitTags(root).then(setTags, () => setTags([])), [client, root]);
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

  if (git.error && !status) return <p className="px-3 text-xs text-danger">{git.error}</p>;
  if (!status) return <p className="px-3 text-xs text-muted">Reading the repository…</p>;
  if (!status.repo) {
    return (
      <div className="space-y-3 px-3 text-xs text-muted">
        <p>This folder is not a Git repository.</p>
        <button disabled={busy} onClick={() => void act(() => client.gitInit(root), "Initialized a Git repository.")} className="w-full rounded bg-nv py-1.5 text-[13px] font-medium text-on-nv disabled:opacity-50">Initialize Repository</button>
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

  /** Merge, rebase, cherry-pick or revert: started, or carried on after conflicts. */
  const operate = (op: Operation, action: "start" | "continue" | "skip" | "abort", ref = "", said = "") => act(async () => {
    const r = await client.gitOperation(root, op, action, ref);
    onNote(r.conflicts ? `Some files have conflicts. Resolve them, mark them as resolved, then press Continue.` : said || `${action === "abort" ? `The ${op} was stopped; everything is as before.` : `The ${op} is done.`}`);
    if (commits) void loadLog();
  });
  const startOperation = (op: Operation, ref: string, text: string) => setConfirm({ yes: op === "cherry-pick" ? "Cherry-pick" : op[0].toUpperCase() + op.slice(1), text, note: "You can stop it if there are conflicts.", run: () => operate(op, "start", ref) });

  const discard = (files: GitFile[]) =>
    setConfirm({
      yes: "Discard",
      note: "A checkpoint is saved first, so you can restore them.",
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
        <div className="group flex h-[22px] items-center pl-1 pr-1 text-[11px] font-semibold">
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
          {branchMenu && <BranchMenu client={client} root={root} onClose={() => setBranchMenu(false)} onDone={(text) => { setBranchMenu(false); onNote(text); refresh(); }} onStart={(op, name) => { setBranchMenu(false); startOperation(op, name, op === "merge" ? `Merge ${name} into ${status.branch ?? "this commit"}?` : `Move the commits of ${status.branch ?? "this branch"} on top of ${name}? They get new ids, so don't do this to commits you already pushed.`); }} />}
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
            <button type="submit" className="rounded bg-nv px-2 text-xs text-on-nv">Clone</button>
          </form>
        )}
        {status.operation && (
          <div className="space-y-1.5 rounded border border-warn/50 px-2 py-1.5 text-xs text-warn">
            <p>A {status.operation} is in progress{groups.conflicts.length ? ` with ${groups.conflicts.length} conflict${groups.conflicts.length === 1 ? "" : "s"}. Resolve and mark each one, then continue.` : ". Everything is resolved: press Continue to finish."}</p>
            <div className="flex gap-1">
              <button disabled={busy || groups.conflicts.length > 0} onClick={() => void operate(status.operation!, "continue")} className="rounded bg-nv px-2 py-0.5 text-on-nv disabled:opacity-40">Continue</button>
              {status.operation !== "merge" && <button disabled={busy} onClick={() => setConfirm({ yes: "Skip", text: "Leave this commit out and go on?", run: () => operate(status.operation!, "skip") })} className="rounded border border-line px-2 py-0.5 text-fg hover:border-faint">Skip</button>}
              <button disabled={busy} onClick={() => setConfirm({ yes: "Stop", text: `Stop the ${status.operation}? What you resolved so far is lost, and the branch goes back to how it was.`, run: () => operate(status.operation!, "abort") })} className="rounded border border-line px-2 py-0.5 text-fg hover:border-faint">Stop</button>
            </div>
          </div>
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
        <button onClick={commit} disabled={busy || !message.trim() || !groups.staged.length || groups.conflicts.length > 0} title={!groups.staged.length ? "Stage changes first" : undefined} className="flex w-full items-center justify-center gap-1.5 rounded bg-nv py-1 font-medium text-on-nv disabled:opacity-40">
          <Icon name="check" className="size-3.5" /> Commit{groups.staged.length ? ` ${groups.staged.length} file${groups.staged.length === 1 ? "" : "s"}` : ""}
        </button>
      </div>

      {confirm && (
        <div role="alertdialog" className="mx-3 mb-2 rounded border border-line bg-surface p-2 text-xs">
          <p>{confirm.text}</p>
          {confirm.note && <p className="mt-1 text-faint">{confirm.note}</p>}
          <div className="mt-2 flex gap-2">
            <button autoFocus onClick={() => { const c = confirm; setConfirm(null); void c.run(); }} className="rounded bg-nv px-2 py-0.5 text-on-nv">{confirm.yes ?? "Yes"}</button>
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
          <div className="flex h-[22px] items-center pl-1 pr-1 text-[11px] font-semibold">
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
                      <IconButton icon="rewind" label="Restore" onClick={() => setConfirm({ yes: "Restore", note: "A checkpoint of the folder as it is now is saved first.", text: `Put the folder back as it was at "${c.label}"?`, run: () => act(() => client.restoreCheckpoint(root, c.id).then((r) => onNote(`Restored ${r.restored.length} file${r.restored.length === 1 ? "" : "s"}${r.removed.length ? `; ${r.removed.length} newer file(s) moved to the trash` : ""}. The state before restoring was saved as a checkpoint.`))) })} />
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
          <div className="flex h-[22px] items-center pl-1 pr-1 text-[11px] font-semibold">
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
                    <IconButton icon="trash" label="Delete Stash" onClick={() => setConfirm({ yes: "Delete", text: `Delete the stash "${s.message}"? This can't be undone.`, run: () => act(async () => { await client.gitStashDrop(root, s.ref); await loadStashes(); }, `Deleted ${s.ref}.`) })} />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="mt-2 border-t border-line pt-1">
          <div className="flex h-[22px] items-center pl-1 pr-1 text-[11px] font-semibold">
            <button onClick={() => (tags ? setTags(null) : void loadTags())} className="flex flex-1 items-center gap-1 text-left">
              <Icon name="chevronRight" className={`size-3.5 transition-transform ${tags ? "rotate-90" : ""}`} /> Tags
            </button>
            <IconButton icon="plus" label="Tag the Last Commit" onClick={() => { if (!tags) void loadTags(); setTagFor(tagFor === "HEAD" ? null : "HEAD"); }} />
          </div>
          {tagFor === "HEAD" && <div className="px-3"><TagForm onSave={(name, text) => void act(async () => { await client.gitTagCreate(root, name, "HEAD", text); setTagFor(null); await loadTags(); }, `Tagged as ${name}.`)} /></div>}
          {tags && (
            <ul>
              {tags.length === 0 && <li className="px-5 text-xs text-faint">No tags.</li>}
              {tags.map((t) => (
                <li key={t.name} className="group flex h-[22px] items-center gap-2 pl-5 pr-1 text-xs hover:bg-surface">
                  <span className="shrink-0 text-fg">{t.name}</span>
                  <span className="min-w-0 flex-1 truncate text-faint" title={t.message}>{t.message || t.commit}</span>
                  <span className="flex opacity-0 focus-within:opacity-100 group-hover:opacity-100">
                    <IconButton icon="arrowUp" label={`Push ${t.name} to origin`} onClick={() => setConfirm({ yes: "Push", text: `Push the tag ${t.name} to origin?`, run: () => actWithApproval((x) => client.gitPush(root, "origin", `refs/tags/${t.name}`, false, x).then((r) => onNote(r.output))) })} />
                    <IconButton icon="trash" label={`Delete ${t.name}`} onClick={() => setConfirm({ yes: "Delete", text: `Delete the tag ${t.name}? The commit stays, and so does the tag on the remote if you pushed it.`, run: () => act(async () => { await client.gitTagDelete(root, t.name); await loadTags(); }, `Deleted ${t.name}.`) })} />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="mt-2 border-t border-line pt-1">
          <div className="flex h-[22px] items-center pl-1 pr-1 text-[11px] font-semibold">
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
              <button type="submit" className="rounded bg-nv px-2 py-0.5 text-xs text-on-nv">Save Remote</button>
            </form>
          )}
          {remotes && (
            <ul>
              {remotes.length === 0 && <li className="px-5 text-xs text-faint">No remotes configured.</li>}
              {remotes.map((r) => (
                <li key={r.name} className="group flex h-[22px] items-center gap-1 pl-5 pr-1 hover:bg-surface">
                  <span className="shrink-0 font-mono text-xs text-nv-text">{r.name}</span>
                  <span className="min-w-0 flex-1 truncate text-xs text-faint" title={r.url}>{r.url}</span>
                  <IconButton icon="trash" label={`Remove ${r.name}`} onClick={() => setConfirm({ yes: "Remove", text: `Remove the remote ${r.name}? The project online stays as it is.`, run: () => act(async () => { await client.gitRemoteRemove(root, r.name); await loadRemotes(); }) })} />
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="mt-2 border-t border-line pt-1">
          <div className="flex h-[22px] items-center pl-1 pr-1 text-[11px] font-semibold">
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
                    <button onClick={() => (opened?.hash === c.hash ? setOpened(null) : void client.gitCommitFiles(root, c.hash).then((files) => setOpened({ hash: c.hash, files }), (e: Error) => onNote(e.message)))} aria-expanded={opened?.hash === c.hash} className="block w-full truncate text-left text-fg hover:underline" title={`${c.subject} (${c.author}, ${new Date(c.at).toLocaleString()})`}>{c.subject}</button>
                    {opened?.hash === c.hash && (
                      <div className="flex flex-wrap gap-x-3 pt-0.5 text-[11px] text-nv-text">
                        <button onClick={() => startOperation("cherry-pick", c.hash, `Copy "${c.subject}" onto ${status.branch ?? "this commit"}?`)} className="hover:underline">Cherry-pick</button>
                        <button onClick={() => startOperation("revert", c.hash, `Add a commit that undoes "${c.subject}"?`)} className="hover:underline">Revert</button>
                        <button onClick={() => setTagFor(tagFor === c.hash ? null : c.hash)} className="hover:underline">Tag</button>
                      </div>
                    )}
                    {opened?.hash === c.hash && tagFor === c.hash && <TagForm onSave={(name, text) => void act(async () => { await client.gitTagCreate(root, name, c.hash, text); setTagFor(null); await Promise.all([loadTags(), loadLog()]); }, `Tagged as ${name}.`)} />}
                    {opened?.hash === c.hash && (
                      <ul className="mt-0.5">
                        {opened.files.length === 0 && <li className="text-faint">No files here.</li>}
                        {opened.files.map((f) => <li key={f.path}><button onClick={() => inCommit(f.path, c.hash)} className="flex w-full items-center gap-1.5 truncate rounded px-1 text-left text-muted hover:bg-surface hover:text-fg"><span className={`w-3 shrink-0 ${decorationTone(f.change)}`}>{f.change}</span><span className="truncate">{f.path}</span></button></li>)}
                      </ul>
                    )}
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

function TagForm({ onSave }: { onSave: (name: string, message: string) => void }) {
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const box = "h-6 min-w-0 rounded border border-line bg-bg px-2 text-xs outline-none focus:border-nv";
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (name.trim()) onSave(name.trim(), text); }} className="flex flex-wrap gap-1 py-1">
      <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="v1.0.0" aria-label="Tag name" className={`${box} w-24`} />
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Message (optional)" aria-label="Tag message" className={`${box} flex-1`} />
      <button disabled={!name.trim()} className="rounded bg-nv px-2 text-xs text-on-nv disabled:opacity-40">Tag</button>
    </form>
  );
}

function IconButton({ icon, label, onClick }: { icon: Parameters<typeof Icon>[0]["name"]; label: string; onClick: () => void }) {
  return (
    <button onClick={onClick} aria-label={label} title={label} className="grid size-5 place-items-center rounded text-muted hover:bg-surface-2 hover:text-fg">
      <Icon name={icon} className="size-3.5" />
    </button>
  );
}

function BranchMenu({ client, root, onClose, onDone, onStart }: { onStart: (op: "merge" | "rebase", branch: string) => void;  client: LocalClient; root: string; onClose: () => void; onDone: (note: string) => void }) {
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
      {error && <p className="whitespace-pre-wrap px-2 pb-1 text-xs text-danger">{error}</p>}
      <ul className="max-h-60 overflow-y-auto pb-1">
        {filter.trim() && !shown.some((b) => b.name === filter.trim()) && (
          <li><button onClick={() => void go(filter.trim(), true)} className="flex w-full items-center gap-1.5 px-2 py-1 text-left hover:bg-surface-2"><Icon name="plus" className="size-3.5" /> Create new branch “{filter.trim()}”</button></li>
        )}
        {list === null && !error && <li className="px-2 py-1 text-xs text-faint">Loading…</li>}
        {shown.map((b) => (
          <li key={(b.remote ? "r:" : "l:") + b.name} className="group flex items-center hover:bg-surface-2">
            <button disabled={b.current} onClick={() => void go(b.remote ? local(b.name) : b.name, false)} className="flex min-w-0 flex-1 items-center gap-1.5 px-2 py-1 text-left disabled:text-faint">
              <Icon name="branch" className="size-3.5" /> <span className="truncate">{b.name}</span>
              <span className="ml-auto text-[11px] text-faint">{b.current ? "current" : b.remote ? "remote" : ""}</span>
            </button>
            {!b.current && (
              <span className="flex shrink-0 gap-2 pr-2 text-[11px] text-muted opacity-0 focus-within:opacity-100 group-hover:opacity-100">
                <button onClick={() => onStart("merge", b.name)} title={`Bring the commits of ${b.name} into this branch`} className="hover:text-fg">Merge</button>
                <button onClick={() => onStart("rebase", b.name)} title={`Move this branch's commits on top of ${b.name}`} className="hover:text-fg">Rebase</button>
              </span>
            )}
          </li>
        ))}
      </ul>
      <button onClick={onClose} className="w-full border-t border-line py-1 text-xs text-muted hover:text-fg">Close</button>
    </div>
  );
}

export type ScmFolder = { rootId: string; name: string; extraName: string | null };

/** Multi-folder wrapper around SourceControl: shows a folder picker when more than one folder is open. */
export function MultiSourceControl({ client, folders, primaryGit, onOpen, onCompare, onNote }: {
  client: LocalClient;
  folders: ScmFolder[];
  primaryGit: Git;
  onOpen: (path: string) => void;
  onCompare: (c: Compare) => void;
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
          onCompare={(c) => onCompare({ ...c, path: keyOf(c.path) })}
          onNote={onNote}
        />
      )}
    </div>
  );
}
