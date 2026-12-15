// Folders for Code sessions: recent projects, and extra folders in one session (multi-root).
// Extra folders' files are keyed "⧉name/rel" in the editor, so they never collide with the first folder's paths; a
// routing file layer sends each read, write and change event to the right folder.
import { readUser, useUserJson, writeUser } from "../store";
import type { FileBackend } from "./editors";

export type Folder = { rootId: string; name: string; path: string };

// ---------------------------------------------------------------- recent projects

export type Recent = Folder & { at: number };
const RECENT = "code:recent";
const MAX_RECENT = 10;
const NONE: Recent[] = [];

export const useRecent = () => useUserJson<Recent[]>(RECENT, NONE);

/** Most recent first; one entry per folder path. */
export function addRecent(list: Recent[], f: Folder, at: number): Recent[] {
  return [{ ...f, at }, ...list.filter((r) => r.path !== f.path)].slice(0, MAX_RECENT);
}
export const recordRecent = (f: Folder) => writeUser(RECENT, addRecent(readUser<Recent[]>(RECENT, []), f, Date.now()));
export const forgetRecent = (path: string) => writeUser(RECENT, readUser<Recent[]>(RECENT, []).filter((r) => r.path !== path));

// ---------------------------------------------------------------- extra folders in a session

export const EXTRA = "⧉";

/** A unique section name for an extra folder ("docs", "docs 2"...), never the first folder's own name. */
export function extraName(name: string, taken: string[]): string {
  const clean = name.replace(/[/⧉]/g, "-") || "folder";
  if (!taken.includes(clean)) return clean;
  for (let n = 2; ; n++) if (!taken.includes(`${clean} ${n}`)) return `${clean} ${n}`;
}

export const extraKey = (name: string, rel: string) => `${EXTRA}${name}/${rel}`;

/** How a key is shown to the user: "docs/guide/intro.md" (the marker is internal). */
export const displayPath = (key: string) => (key.startsWith(EXTRA) ? key.slice(EXTRA.length) : key);

/** The extra folder and its relative path for an editor key, or null for the first folder's files. */
export function splitKey(key: string): { name: string; rel: string } | null {
  if (!key.startsWith(EXTRA)) return null;
  const slash = key.indexOf("/");
  return slash > 0 ? { name: key.slice(EXTRA.length, slash), rel: key.slice(slash + 1) } : null;
}

/**
 * One file layer over the first folder and the extra ones: each call goes to the folder its key names. The extra
 * folders can change without replacing the layer (so open tabs stay open): setExtras re-subscribes the watchers.
 */
export function multiBackend(first: FileBackend, initial: Map<string, FileBackend> = new Map()) {
  let extras = initial;
  type Listener = (path: string, type: "change" | "delete") => void;
  const watching = new Map<Listener, (() => void)[]>();
  const watchExtras = (fn: Listener) => [...extras].map(([name, b]) => b.subscribe((rel, type) => fn(extraKey(name, rel), type)));
  const route = (key: string): [FileBackend, string] => {
    const k = splitKey(key);
    if (!k) return [first, key];
    const b = extras.get(k.name);
    if (!b) throw new Error(`The folder "${k.name}" is no longer in this workspace.`);
    return [b, k.rel];
  };
  const backend: FileBackend = {
    kind: first.kind,
    read: async (key) => { const [b, rel] = route(key); return b.read(rel); },
    write: async (key, content, base) => { const [b, rel] = route(key); return b.write(rel, content, base); },
    subscribe(fn) {
      const offFirst = first.subscribe(fn);
      watching.set(fn, watchExtras(fn));
      return () => {
        offFirst();
        watching.get(fn)?.forEach((off) => off());
        watching.delete(fn);
      };
    },
  };
  return {
    backend,
    setExtras(next: Map<string, FileBackend>) {
      extras = next;
      for (const [fn, offs] of watching) {
        offs.forEach((off) => off());
        watching.set(fn, watchExtras(fn));
      }
    },
  };
}
