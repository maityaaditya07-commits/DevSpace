// Code session history: checkpoints that store each distinct file version once, a journal of who changed what
// (the readable audit trail), comparison between states, and rewinds that never overwrite your own later edits.
import { diffLines } from "../diff";
import type { Files } from "../files";
import type { Workspace } from "../workspace";

/** A checkpoint maps each path to a blob id; the blob (the file's text) is stored once however many checkpoints use it. */
export type Snapshot = { at: number; files: Record<string, string> };
export type SnapshotStore = { blobs: Record<string, string>; snaps: Record<string, Snapshot> };
export const EMPTY_STORE: SnapshotStore = { blobs: {}, snaps: {} };

export type JournalKind = "prompt" | "agent" | "user" | "rewind" | "interrupted" | "recovered" | "migrated";
/** hash: the blob id the agent left (null when it deleted the file). Used to tell its writes from yours. */
export type JournalEntry = { at: number; kind: JournalKind; text: string; path?: string; hash?: string | null };

const MAX_JOURNAL = 500;
const MAX_SNAPSHOTS = 30;
const MAX_BYTES = 8_000_000; // browser sessions are saved whole; keep their checkpoints modest

/** A content id: two 53-bit hashes and the length (collisions are not a practical concern for text files). */
export function blobId(text: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(36)}${(h1 >>> 0).toString(36)}-${text.length.toString(36)}`;
}
const idOf = (text: string | undefined | null) => (text === undefined || text === null ? null : blobId(text));

/** Adds a checkpoint of the files; only versions not already stored take space. */
export function snapshot(store: SnapshotStore, id: string, files: Files, at: number): SnapshotStore {
  const blobs = { ...store.blobs };
  const map: Record<string, string> = {};
  for (const [path, text] of Object.entries(files)) {
    const b = blobId(text);
    blobs[b] ??= text;
    map[path] = b;
  }
  return limit({ blobs, snaps: { ...store.snaps, [id]: { at, files: map } } });
}

export function readSnapshot(store: SnapshotStore | undefined, id: string): Files | null {
  const s = store?.snaps[id];
  if (!s) return null;
  const out: Files = {};
  for (const [path, b] of Object.entries(s.files)) {
    const text = store!.blobs[b];
    if (text === undefined) return null; // damaged: never restore half a project
    out[path] = text;
  }
  return out;
}

/** Keeps only the named checkpoints and the blobs they use. */
export function keepSnapshots(store: SnapshotStore, keep: Iterable<string>): SnapshotStore {
  const ids = new Set(keep);
  const snaps = Object.fromEntries(Object.entries(store.snaps).filter(([id]) => ids.has(id)));
  return { snaps, blobs: usedBlobs(store.blobs, snaps) };
}

function usedBlobs(blobs: Record<string, string>, snaps: Record<string, Snapshot>) {
  const used = new Set(Object.values(snaps).flatMap((s) => Object.values(s.files)));
  return Object.fromEntries(Object.entries(blobs).filter(([b]) => used.has(b)));
}

/** At most MAX_SNAPSHOTS checkpoints and MAX_BYTES of stored text: the oldest go first (the newest is always kept). */
function limit(store: SnapshotStore): SnapshotStore {
  let snaps = store.snaps;
  let blobs = store.blobs;
  const ordered = () => Object.entries(snaps).sort((a, b) => a[1].at - b[1].at);
  while (Object.keys(snaps).length > MAX_SNAPSHOTS || (Object.keys(snaps).length > 1 && bytes(blobs) > MAX_BYTES)) {
    const [oldest] = ordered()[0];
    snaps = Object.fromEntries(Object.entries(snaps).filter(([id]) => id !== oldest));
    blobs = usedBlobs(blobs, snaps);
  }
  return snaps === store.snaps ? store : { snaps, blobs };
}

export const bytes = (blobs: Record<string, string>) => Object.values(blobs).reduce((n, t) => n + t.length, 0);

// ---------------------------------------------------------------- the journal

export function journal(w: Workspace, ...entries: JournalEntry[]): Workspace {
  if (!entries.length) return w;
  return { ...w, journal: [...(w.journal ?? []), ...entries].slice(-MAX_JOURNAL) };
}

/** Records files the agent wrote (or deleted), so a rewind can tell its changes from yours. */
export function agentWrote(w: Workspace, changes: { path: string; content: string | null }[], at: number): Workspace {
  return journal(w, ...changes.map((c): JournalEntry => ({ at, kind: "agent", path: c.path, hash: idOf(c.content), text: `${c.content === null ? "Deleted" : "Wrote"} ${c.path}` })));
}

// ---------------------------------------------------------------- comparing states

export type FileDiff = { path: string; status: "added" | "removed" | "modified"; added: number; removed: number; by?: "agent" | "you" };

/** What changed from one state to another, file by file. */
export function compareFiles(before: Files, after: Files): FileDiff[] {
  const out: FileDiff[] = [];
  for (const path of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
    const a = before[path], b = after[path];
    if (a === b) continue;
    if (a === undefined) out.push({ path, status: "added", added: b.split("\n").length, removed: 0 });
    else if (b === undefined) out.push({ path, status: "removed", added: 0, removed: a.split("\n").length });
    else {
      const d = diffLines(a, b);
      out.push({ path, status: "modified", added: d.filter((l) => l.t === "+").length, removed: d.filter((l) => l.t === "-").length });
    }
  }
  return out;
}

/** The last version the agent left of each path since a moment (null: it deleted the file). */
function agentSince(w: Workspace, at: number): Map<string, string | null> {
  const last = new Map<string, string | null>();
  for (const e of w.journal ?? []) if (e.kind === "agent" && e.at >= at && e.path) last.set(e.path, e.hash ?? null);
  return last;
}

/** Browser sessions: what changed since a checkpoint, and whether the agent or you made each change. */
export function changesSince(w: Workspace, checkpoint: string): FileDiff[] | null {
  const snap = w.snapshots?.snaps[checkpoint];
  const before = readSnapshot(w.snapshots, checkpoint);
  if (!snap || !before) return null;
  const agent = agentSince(w, snap.at);
  return compareFiles(before, w.files).map((d) => ({ ...d, by: agent.has(d.path) && agent.get(d.path) === idOf(w.files[d.path]) ? "agent" : "you" }));
}

export type RewindPlan = { files: Files; restored: string[]; kept: { path: string; why: string }[] };

/**
 * Browser sessions: the files after rewinding to a checkpoint. A file goes back only when it still holds what the
 * agent left; a file you changed yourself after the checkpoint (editor, terminal, file tree) keeps your version.
 * Checkpoints from before the journal existed restore everything, as rewinds always did.
 */
export function planRewind(w: Workspace, checkpoint: string): RewindPlan | null {
  const snap = w.snapshots?.snaps[checkpoint];
  const before = readSnapshot(w.snapshots, checkpoint);
  if (!snap || !before) return null;
  const legacy = snap.at < (w.historyFrom ?? Infinity);
  const agent = agentSince(w, snap.at);
  const files: Files = { ...w.files };
  const restored: string[] = [];
  const kept: RewindPlan["kept"] = [];
  for (const path of [...new Set([...Object.keys(before), ...Object.keys(w.files)])].sort()) {
    const old = before[path], cur = w.files[path];
    if (old === cur) continue;
    const agentLeft = agent.get(path);
    if (legacy || (agent.has(path) && agentLeft === idOf(cur))) {
      if (old === undefined) delete files[path];
      else files[path] = old;
      restored.push(path);
    } else kept.push({ path, why: agent.has(path) ? "you edited it after the agent" : "you changed it, not the agent" });
  }
  return { files, restored, kept };
}

// ---------------------------------------------------------------- migration and interrupted runs

/**
 * Brings an older workspace up to date without losing anything: full-copy checkpoints (the old format) become
 * deduplicated snapshots, and the journal starts. Idempotent.
 */
export function normalizeWorkspace(w: Workspace, now = Date.now()): Workspace {
  const legacy = Object.entries(w.checkpoints ?? {}).filter(([, files]) => files && Object.keys(files).length);
  if (w.historyFrom !== undefined && !legacy.length) return w;
  let store = w.snapshots ?? EMPTY_STORE;
  // Old checkpoints carry no time; their order in the conversation is kept (at = position), all before historyFrom.
  legacy.forEach(([id, files], i) => {
    if (!store.snaps[id]) store = snapshot(store, id, files, i + 1);
  });
  const next: Workspace = { ...w, checkpoints: {}, snapshots: store, historyFrom: w.historyFrom ?? now };
  return legacy.length ? journal(next, { at: now, kind: "migrated", text: `Moved ${legacy.length} checkpoint${legacy.length === 1 ? "" : "s"} to deduplicated storage.` }) : next;
}

export const HEARTBEAT_MS = 5000;
const STALE_MS = 20_000;

/**
 * True when the workspace says a turn is running but nothing has kept it alive (the page closed or crashed).
 * `beat`: a newer heartbeat kept outside the workspace record (so beats don't rewrite the whole session).
 */
export const runIsStale = (w: Workspace, now = Date.now(), beat = 0) => !!w.run && now - Math.max(w.run.beat, beat) > STALE_MS;

/**
 * After an interruption: results that were saved while actions ran are marked as interrupted (so nothing that already
 * ran is repeated), the run marker is cleared and the journal says what happened.
 */
export function settleInterrupted(w: Workspace, now = Date.now()): Workspace {
  const last = w.msgs[w.msgs.length - 1];
  const msgs = last?.partial
    ? [...w.msgs.slice(0, -1), { ...last, partial: undefined, content: `${last.content.replace(/\n*\(Still running: more results may follow\.\)\s*$/, "")}\n\n(Interrupted: the actions above ran; anything after them in that reply did not.)` }]
    : w.msgs;
  const was = w.run;
  return journal({ ...w, msgs, run: undefined }, ...(was ? [{ at: now, kind: "interrupted" as const, text: `A run started at ${new Date(was.startedAt).toLocaleTimeString()} stopped unexpectedly${last?.partial ? `; ${last.calls?.length ?? 0} action(s) had already run and are kept` : ""}.` }] : []));
}

/** Records your own edits for the audit trail. Repeated saves of the same file within a minute make one entry. */
export function userEdited(w: Workspace, paths: string[], at: number, how = "edited"): Workspace {
  let next = w;
  for (const path of paths) {
    const list = next.journal ?? [];
    const last = list[list.length - 1];
    if (last?.kind === "user" && last.path === path && at - last.at < 60_000) next = { ...next, journal: [...list.slice(0, -1), { ...last, at }] };
    else next = journal(next, { at, kind: "user", path, text: `You ${how} ${path}` });
  }
  return next;
}
