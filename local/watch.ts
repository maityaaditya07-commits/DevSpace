// Watches approved roots for changes made outside DevSpace and fans them out to subscribers.
// If the OS refuses (too many files, unsupported), the root is marked not watching and clients re-check instead.
import fs from "node:fs";
import path from "node:path";
import type { RootConfig } from "./config.ts";
import { isIgnored } from "./paths.ts";
import type { FsEvent } from "./protocol.ts";

type Closer = { close: () => void };
export type WatchFn = (dir: string, onChange: (filename: string | null) => void, onError: (e: Error) => void) => Closer;

export const nodeWatch: WatchFn = (dir, onChange, onError) => {
  const w = fs.watch(dir, { recursive: true }, (_type, filename) => onChange(filename ? String(filename) : null));
  w.on("error", onError);
  return w;
};

const DEBOUNCE = 80;
const KEEP = 1000;

export class Watchers {
  private active = new Map<string, { root: RootConfig; closer: Closer | null; error?: string; timers: Map<string, ReturnType<typeof setTimeout>> }>();
  private listeners = new Map<string, Set<(e: FsEvent) => void>>();
  private recent: FsEvent[] = [];
  private seq = 0;
  private watchFn: WatchFn;

  constructor(watchFn: WatchFn = nodeWatch) {
    this.watchFn = watchFn;
  }

  start(root: RootConfig) {
    if (this.active.has(root.id)) return;
    const state: { root: RootConfig; closer: Closer | null; error?: string; timers: Map<string, ReturnType<typeof setTimeout>> } = { root, closer: null, timers: new Map() };
    this.active.set(root.id, state);
    const fail = (e: Error) => {
      state.error = (e as NodeJS.ErrnoException).code === "EMFILE" || (e as NodeJS.ErrnoException).code === "ENOSPC"
        ? "The system's file-watch limit was reached, so changes are found by re-checking instead."
        : `Watching stopped: ${e.message}`;
      state.closer?.close();
      state.closer = null;
    };
    try {
      state.closer = this.watchFn(root.path, (filename) => this.changed(root, filename), fail);
    } catch (e) {
      fail(e as Error);
    }
  }

  stop(rootId: string) {
    const s = this.active.get(rootId);
    if (!s) return;
    s.closer?.close();
    s.timers.forEach(clearTimeout);
    this.active.delete(rootId);
  }

  stopAll() {
    for (const id of [...this.active.keys()]) this.stop(id);
  }

  status(rootId: string) {
    const s = this.active.get(rootId);
    return { watching: !!s?.closer, watchError: s?.error };
  }

  subscribe(rootId: string, fn: (e: FsEvent) => void) {
    let set = this.listeners.get(rootId);
    if (!set) this.listeners.set(rootId, (set = new Set()));
    set.add(fn);
    return () => void set.delete(fn);
  }

  /** Events after `seq` (for a client that reconnects). */
  since(rootId: string, seq: number) {
    return this.recent.filter((e) => e.root === rootId && e.seq > seq);
  }

  private changed(root: RootConfig, filename: string | null) {
    const rel = (filename ?? "").split(path.sep).join("/");
    if (!rel || isIgnored(rel, root.ignore) || /\.devspace-[a-f0-9]{8}\.tmp$/.test(rel)) return;
    const s = this.active.get(root.id);
    if (!s) return;
    clearTimeout(s.timers.get(rel));
    s.timers.set(rel, setTimeout(() => {
      s.timers.delete(rel);
      fs.lstat(path.join(root.path, ...rel.split("/")), (err, st) => {
        const event: FsEvent = { seq: ++this.seq, root: root.id, path: rel, type: err ? "delete" : "change", kind: err ? "unknown" : st.isDirectory() ? "dir" : "file", at: Date.now() };
        this.recent.push(event);
        if (this.recent.length > KEEP) this.recent.splice(0, this.recent.length - KEEP);
        this.listeners.get(root.id)?.forEach((fn) => fn(event));
      });
    }, DEBOUNCE));
  }
}
