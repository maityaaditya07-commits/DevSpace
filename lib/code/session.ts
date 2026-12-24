// What the IDE had open in each Code session: tabs, pins, split groups and unsaved text. Kept in IndexedDB beside the
// session itself, so leaving the IDE, a reload or a crash never loses work. Nothing here is written to your files:
// unsaved text comes back as unsaved text.
import { idbDelete, idbGet, idbPut } from "../idb";
import { userKey } from "../store";
import type { Groups } from "./groups";

export type SavedTab = {
  path: string;
  pinned?: boolean;
  /** Unsaved text, and the version of the file it was based on (to notice a change made elsewhere meanwhile). */
  draft?: { text: string; base: string | null };
};
export type EditorsSession = { tabs: SavedTab[]; active: string | null };
export type IdeSession = EditorsSession & { groups?: Groups };

export type SessionBackend = { get: (key: string) => Promise<IdeSession | undefined>; put: (key: string, s: IdeSession) => Promise<void>; remove: (key: string) => Promise<void> };
let backend: SessionBackend = { get: (k) => idbGet<IdeSession>(k), put: async (k, s) => void (await idbPut(k, s)), remove: async (k) => void (await idbDelete(k)) };
/** Tests pass a memory backend. */
export const setSessionBackend = (b: SessionBackend) => {
  backend = b;
};

export const IDE_PREFIX = "ide:";
const key = (id: string) => userKey(`${IDE_PREFIX}${id}`);

export async function loadSession(id: string): Promise<IdeSession | null> {
  const s = await backend.get(key(id));
  return s && Array.isArray(s.tabs) ? s : null;
}
export const saveSession = (id: string, s: IdeSession) => backend.put(key(id), s);
export const dropSession = (id: string) => backend.remove(key(id));
