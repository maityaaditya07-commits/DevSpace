import { useEffect, useMemo } from "react";
import { dropEngine } from "./engine/browser";
import { idbDeletePrefix } from "./idb";
import { setStored, useStored } from "./store";
import { supabase, supabaseConfigured } from "./supabase";
import { purgeUserWorkspaces } from "./workspace";
import { purgeUserChats } from "./chats";

// Accounts. With Supabase configured (NEXT_PUBLIC_SUPABASE_*), sign-in is real and the session lives in cookies the
// server checks before it spends any key. Without it, DevSpace falls back to browser-only accounts (local use).
// The signed-in user is mirrored in localStorage so useUser() stays synchronous; data stays namespaced by email
// (lib/store.ts), so a user signing in with the email they used before keeps their chats and sessions.
export type User = { email: string; name: string; avatar?: string };
export type OAuthProvider = "google" | "github";

const SESSION = "session";
const ACCOUNTS = "accounts"; // per-email profile extras kept on this device (the avatar, and the name for local accounts)
type Accounts = Record<string, { name: string; avatar?: string }>;

const accounts = (): Accounts => {
  try {
    return JSON.parse(localStorage.getItem(ACCOUNTS) ?? "{}");
  } catch {
    return {};
  }
};
const current = (): User | null => {
  try {
    return JSON.parse(localStorage.getItem(SESSION) ?? "null");
  } catch {
    return null;
  }
};

function start(email: string, name: string): User {
  const saved = accounts()[email];
  const user: User = { email, name: name || saved?.name || email.split("@")[0], avatar: saved?.avatar };
  setStored(ACCOUNTS, JSON.stringify({ ...accounts(), [email]: { name: user.name, avatar: user.avatar } }));
  setStored(SESSION, JSON.stringify(user));
  return user;
}

let syncing = false;
/** Follows Supabase's session (sign-in in another tab, expiry, sign-out) into the local mirror. Runs once. */
function syncSession() {
  if (syncing || typeof window === "undefined" || !supabaseConfigured()) return;
  syncing = true;
  supabase().auth.onAuthStateChange((_event, session) => {
    const u = session?.user;
    if (!u?.email) {
      if (current()) setStored(SESSION, null); // includes an old browser-only session: real sign-in is required now
      return;
    }
    const name = typeof u.user_metadata?.name === "string" ? u.user_metadata.name : "";
    const was = current();
    if (was?.email !== u.email || (name && was.name !== name)) start(u.email, name);
  });
}

/** undefined = still loading, null = signed out. */
export function useUser(): User | null | undefined {
  const raw = useStored(SESSION);
  useEffect(() => {
    syncSession();
  }, []);
  return useMemo(() => {
    if (raw == null) return raw;
    try {
      return JSON.parse(raw) as User;
    } catch {
      return null;
    }
  }, [raw]);
}

function validate(email: string, password: string) {
  if (!/^\S+@\S+\.\S+$/.test(email)) throw new Error("Enter a valid email address.");
  if (password.length < 8) throw new Error("Password must be at least 8 characters.");
}

export async function signInEmail(email: string, password: string) {
  validate(email, password);
  if (!supabaseConfigured()) return start(email, "");
  const { data, error } = await supabase().auth.signInWithPassword({ email, password });
  if (error || !data.user?.email) throw new Error(error?.message === "Invalid login credentials" ? "Wrong email or password." : (error?.message ?? "Couldn't sign in."));
  syncSession();
  return start(data.user.email, typeof data.user.user_metadata?.name === "string" ? data.user.user_metadata.name : "");
}

export async function signUpEmail(email: string, password: string) {
  validate(email, password);
  if (!supabaseConfigured()) return start(email, "");
  const name = email.split("@")[0];
  const { data, error } = await supabase().auth.signUp({ email, password, options: { data: { name } } });
  if (error) throw new Error(/registered|exists/i.test(error.message) ? "An account with this email already exists. Log in instead." : error.message);
  // With email confirmation on, there is no session until the link is clicked.
  if (!data.session || !data.user?.email) throw new Error("Check your inbox and confirm your email, then log in.");
  syncSession();
  return start(data.user.email, name);
}

export async function signInOAuth(provider: OAuthProvider) {
  if (!supabaseConfigured()) return start(`${provider}@demo.local`, provider === "google" ? "Google user" : "GitHub user");
  const { error } = await supabase().auth.signInWithOAuth({ provider, options: { redirectTo: `${location.origin}/chat` } });
  if (error) throw new Error(error.message);
  return new Promise<never>(() => {}); // the browser is leaving for the provider's page
}

export function updateProfile(patch: Partial<Pick<User, "name" | "avatar">>) {
  const was = current();
  if (!was) return;
  const user = { ...was, ...patch };
  setStored(ACCOUNTS, JSON.stringify({ ...accounts(), [user.email]: { name: user.name, avatar: user.avatar } }));
  setStored(SESSION, JSON.stringify(user));
  // The name follows the account to other devices; the avatar stays on this one (it would bloat every request's cookie).
  if (patch.name !== undefined && supabaseConfigured()) void supabase().auth.updateUser({ data: { name: user.name } }).catch(() => {});
}

export function signOut() {
  setStored(SESSION, null);
  if (supabaseConfigured()) void supabase().auth.signOut().catch(() => {});
}

/** Removes the account and every piece of data stored for it. */
export function deleteAccount() {
  const was = current();
  if (!was) return;
  const prefix = `u:${was.email}:`;
  Object.keys(localStorage)
    .filter((key) => key.startsWith(prefix))
    .forEach((key) => localStorage.removeItem(key));
  purgeUserWorkspaces(was.email); // Code sessions live in IndexedDB
  purgeUserChats(was.email); // and so do chats
  dropEngine(was.email); // stop its Cowork tasks first, then delete them
  void idbDeletePrefix(`u:${was.email}:cowork:`).catch(() => {});
  const rest = accounts();
  delete rest[was.email];
  setStored(ACCOUNTS, JSON.stringify(rest));
  if (!supabaseConfigured()) return signOut();
  // The account itself is removed by the server (it needs Supabase's secret key); sign out once it has answered.
  setStored(SESSION, null);
  void fetch("/api/account", { method: "DELETE", keepalive: true })
    .catch(() => {})
    .finally(() => void supabase().auth.signOut().catch(() => {}));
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
