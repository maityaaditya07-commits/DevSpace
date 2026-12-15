// Chat history. Chats (with their image attachments) can outgrow localStorage's ~5 MB, and a failed write there
// would silently stop saving every chat, so they live in IndexedDB under "u:<email>:chats" (one record per account).
// A memory copy keeps reads synchronous: writes land in memory (and on screen) at once and are saved shortly after.
// Chats saved by older versions in localStorage are moved over on first load; the old copy is removed only after the
// new one is stored. The function signatures stay the same (Supabase can replace this module later).
import { useEffect, useSyncExternalStore } from "react";
import { idbDelete, idbGet, idbPut } from "./idb";
import type { ChatMsg } from "./stream";
import { sessionEmail, setUserString, useStored, useUserString } from "./store";

export type Chat = { id: string; title: string; messages: ChatMsg[]; updated: number; starred?: boolean; projectId?: string; memory?: boolean }; // memory: false = off for this chat
const NONE: Chat[] = [];

/** Where chats are kept. IndexedDB in the app; tests pass a memory backend. */
export type ChatBackend = { get: (key: string) => Promise<Chat[] | undefined>; put: (key: string, chats: Chat[]) => Promise<void>; remove: (key: string) => Promise<void> };
let backend: ChatBackend = { get: (k) => idbGet<Chat[]>(k), put: (k, v) => idbPut(k, v), remove: (k) => idbDelete(k) };
export const setChatBackend = (b: ChatBackend) => {
  backend = b;
};

const keyFor = (email: string) => `u:${email}:chats`;
const cache = new Map<string, Chat[]>(); // email -> chats, newest first
const loads = new Map<string, Promise<void>>();
const ready = new Set<string>();
let saveError = "";
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

const valid = (v: unknown): v is Chat => !!v && typeof v === "object" && typeof (v as Chat).id === "string" && Array.isArray((v as Chat).messages);
const parse = (raw: string | null): Chat[] => {
  try {
    const v: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(v) ? v.filter(valid) : [];
  } catch {
    return [];
  }
};

/** Merges two lists by id, keeping the newer copy of each chat; newest first. */
function merge(a: Chat[], b: Chat[]): Chat[] {
  const byId = new Map<string, Chat>();
  for (const c of [...a, ...b]) {
    const have = byId.get(c.id);
    if (!have || (c.updated ?? 0) > (have.updated ?? 0)) byId.set(c.id, c);
  }
  return [...byId.values()].sort((x, y) => (y.updated ?? 0) - (x.updated ?? 0));
}

// ---------------------------------------------------------------- saving (coalesced) and errors

const SAVE_MS = 250;
const dirty = new Set<string>();
let timer: ReturnType<typeof setTimeout> | null = null;

/** Writes every changed account's chats now (also when the page is hidden or closed). */
export async function flushChats() {
  if (timer) clearTimeout(timer);
  timer = null;
  const emails = [...dirty];
  dirty.clear();
  await Promise.all(emails.map((email) =>
    backend.put(keyFor(email), cache.get(email) ?? []).then(
      () => {
        channel()?.postMessage(email);
        if (saveError) { saveError = ""; emit(); }
      },
      (e: unknown) => {
        saveError = `Couldn't save your chats in this browser (${e instanceof Error ? e.message : String(e)}). Recent messages may be lost on reload.`;
        emit();
      },
    ),
  ));
}
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => void flushChats());
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") void flushChats(); });
}

function set(email: string, chats: Chat[]) {
  cache.set(email, chats);
  emit();
  dirty.add(email);
  timer ??= setTimeout(() => void flushChats(), SAVE_MS);
}

// Other tabs hear which account changed and re-read it.
let bc: BroadcastChannel | null | undefined;
function channel(): BroadcastChannel | null {
  if (bc === undefined) {
    bc = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("devspace-chats") : null;
    (bc as { unref?: () => void } | null)?.unref?.(); // Node (tests): never keep the process alive
    if (bc) bc.onmessage = async (e: MessageEvent) => {
      if (typeof e.data !== "string" || dirty.has(e.data)) return;
      const fresh = await backend.get(keyFor(e.data)).catch(() => undefined);
      if (fresh) { cache.set(e.data, fresh.filter(valid)); emit(); }
    };
  }
  return bc;
}

// ---------------------------------------------------------------- loading and migration

async function hydrate(email: string) {
  const legacyKey = keyFor(email); // older versions kept the same key in localStorage
  const legacy = typeof localStorage === "undefined" ? [] : parse(localStorage.getItem(legacyKey));
  if (legacy.length) cache.set(email, merge(cache.get(email) ?? [], legacy)); // visible even if IndexedDB fails
  try {
    const stored = ((await backend.get(legacyKey)) ?? []).filter(valid);
    const merged = merge(cache.get(email) ?? [], stored);
    cache.set(email, merged);
    if (legacy.length) {
      await backend.put(legacyKey, merged);
      localStorage.removeItem(legacyKey); // only once IndexedDB holds them
    }
    channel();
  } catch (e) {
    saveError = `Couldn't open your saved chats (${e instanceof Error ? e.message : String(e)}).`;
  }
}

/** Loads (once) a user's chats. Safe to call repeatedly. */
export function loadChats(email = sessionEmail()) {
  if (!loads.has(email)) loads.set(email, hydrate(email).finally(() => { ready.add(email); emit(); }));
  return loads.get(email)!;
}

/** False until the signed-in user's chats are loaded: render the chat screen only after. */
export function useChatsReady(): boolean {
  const session = useStored("session");
  useEffect(() => {
    if (session) void loadChats(sessionEmail());
  }, [session]);
  return useSyncExternalStore(subscribe, () => ready.has(sessionEmail()), () => false);
}

export const chatsSaveError = () => saveError;
export const useChatsSaveError = () => useSyncExternalStore(subscribe, chatsSaveError, () => "");

/** Forgets every chat of an account, in memory and in storage (account deletion). */
export function purgeUserChats(email: string) {
  cache.delete(email);
  dirty.delete(email);
  loads.delete(email);
  ready.delete(email);
  emit();
  void backend.remove(keyFor(email)).catch(() => {});
}

// ---------------------------------------------------------------- the API (unchanged)

const all = (): Chat[] => cache.get(sessionEmail()) ?? NONE;

export function useChats(): Chat[] {
  const session = useStored("session");
  useEffect(() => {
    if (session) void loadChats(sessionEmail());
  }, [session]);
  return useSyncExternalStore(subscribe, all, () => NONE);
}

export function saveChat(chat: Chat) {
  set(sessionEmail(), [chat, ...all().filter((c) => c.id !== chat.id)]);
}
export function deleteChat(id: string) {
  set(sessionEmail(), all().filter((c) => c.id !== id));
}
export function toggleStar(id: string) {
  set(sessionEmail(), all().map((c) => (c.id === id ? { ...c, starred: !c.starred } : c)));
}
export function titleFrom(text: string) {
  return text.replace(/\s+/g, " ").trim().slice(0, 48) || "New chat";
}

export const getChat = (id: string) => all().find((c) => c.id === id);

// The sidebar and the chat screen talk through two stored keys, so they never need to share React state.
// "chat:open" changes only when the user opens or starts a chat (it re-keys the chat screen);
// "chat:active" is what the sidebar highlights.
export const useChatOpen = () => useUserString("chat:open");
export const useChatActive = () => useUserString("chat:active");
export function openChat(id: string) {
  setUserString("chat:active", id);
  setUserString("chat:open", id);
}
export function newChat(projectId = "") {
  setUserString("chat:project", projectId);
  setUserString("chat:active", "");
  setUserString("chat:open", `new:${Date.now()}`);
}
