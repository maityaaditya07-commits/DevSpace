// One change stream per approved folder, shared by everything that shows it (Explorer, editor, agent).
import type { FsEvent } from "@/local/protocol";
import type { LocalClient } from "./client";

export type WatchStatus = { watching: boolean; watchError?: string; connected: boolean };
type Entry = { listeners: Set<(e: FsEvent) => void>; statusListeners: Set<(s: WatchStatus) => void>; status: WatchStatus; ctrl: AbortController };

const streams = new Map<string, Entry>();

export function subscribeRoot(client: LocalClient, root: string, onEvent: (e: FsEvent) => void, onStatus?: (s: WatchStatus) => void): () => void {
  const key = `${client.url}|${root}`;
  let entry = streams.get(key);
  if (!entry) {
    const created: Entry = { listeners: new Set(), statusListeners: new Set(), status: { watching: false, connected: false }, ctrl: new AbortController() };
    streams.set(key, created);
    void client.watch(
      root,
      (e) => created.listeners.forEach((l) => l(e)),
      (s) => {
        created.status = s;
        created.statusListeners.forEach((l) => l(s));
      },
      created.ctrl.signal,
    );
    entry = created;
  }
  const e = entry;
  e.listeners.add(onEvent);
  if (onStatus) {
    e.statusListeners.add(onStatus);
    onStatus(e.status);
  }
  return () => {
    e.listeners.delete(onEvent);
    if (onStatus) e.statusListeners.delete(onStatus);
    if (!e.listeners.size) {
      e.ctrl.abort();
      streams.delete(key);
    }
  };
}
