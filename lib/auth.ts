import { useMemo } from "react";
import { dropEngine } from "./engine/browser";
import { idbDeletePrefix } from "./idb";
import { setStored, useStored } from "./store";
import { purgeUserWorkspaces } from "./workspace";
import { purgeUserChats } from "./chats";

// MOCK AUTH for the frontend phase: sessions and profiles live in localStorage.
// Later, replace these function bodies with Supabase Auth calls (same signatures);
// no component needs to change.
export type User = { email: string; name: string; avatar?: string };
export type OAuthProvider = "google" | "github";

const SESSION = "session";
const ACCOUNTS = "accounts";
type Accounts = Record<string, { name: string; avatar?: string }>;

const accounts = (): Accounts => {
  try {
    return JSON.parse(localStorage.getItem(ACCOUNTS) ?? "{}");
  } catch {
    return {};
  }
};

/** undefined = still loading, null = signed out. */
export function useUser(): User | null | undefined {
  const raw = useStored(SESSION);
  return useMemo(() => {
    if (raw == null) return raw;
    try {
      return JSON.parse(raw) as User;
    } catch {
      return null;
    }
  }, [raw]);
}

function start(email: string, fallbackName: string): User {
  const saved = accounts()[email];
  const user: User = { email, name: saved?.name ?? fallbackName, avatar: saved?.avatar };
  setStored(ACCOUNTS, JSON.stringify({ ...accounts(), [email]: { name: user.name, avatar: user.avatar } }));
  setStored(SESSION, JSON.stringify(user));
  return user;
}

function validate(email: string, password: string) {
  if (!/^\S+@\S+\.\S+$/.test(email)) throw new Error("Enter a valid email address.");
  if (password.length < 8) throw new Error("Password must be at least 8 characters.");
}

export async function signInEmail(email: string, password: string) {
  validate(email, password);
  return start(email, email.split("@")[0]);
}
export const signUpEmail = signInEmail;

export async function signInOAuth(provider: OAuthProvider) {
  return start(`${provider}@demo.local`, provider === "google" ? "Google user" : "GitHub user");
}

export function updateProfile(patch: Partial<Pick<User, "name" | "avatar">>) {
  const current: User | null = JSON.parse(localStorage.getItem(SESSION) ?? "null");
  if (!current) return;
  const user = { ...current, ...patch };
  setStored(ACCOUNTS, JSON.stringify({ ...accounts(), [user.email]: { name: user.name, avatar: user.avatar } }));
  setStored(SESSION, JSON.stringify(user));
}

export function signOut() {
  setStored(SESSION, null);
}

/** Removes the account and every piece of data stored for it. */
export function deleteAccount() {
  const current: User | null = JSON.parse(localStorage.getItem(SESSION) ?? "null");
  if (!current) return;
  const prefix = `u:${current.email}:`;
  Object.keys(localStorage)
    .filter((key) => key.startsWith(prefix))
    .forEach((key) => localStorage.removeItem(key));
  purgeUserWorkspaces(current.email); // Code sessions live in IndexedDB
  purgeUserChats(current.email); // and so do chats
  dropEngine(current.email); // stop its Cowork tasks first, then delete them
  void idbDeletePrefix(`u:${current.email}:cowork:`).catch(() => {});
  const rest = accounts();
  delete rest[current.email];
  setStored(ACCOUNTS, JSON.stringify(rest));
  signOut();
}

/** Downscales a picked image to a small square JPEG data URL so it fits comfortably in storage. */
export async function resizeAvatar(file: File, size = 128): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const side = Math.min(bitmap.width, bitmap.height);
  canvas.getContext("2d")!.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, size, size);
  return canvas.toDataURL("image/jpeg", 0.85);
}
