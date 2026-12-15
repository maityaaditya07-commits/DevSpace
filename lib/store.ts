import { useMemo, useSyncExternalStore } from "react";

const listeners = new Set<() => void>();
const subscribe = (notify: () => void) => {
  listeners.add(notify);
  window.addEventListener("storage", notify);
  return () => {
    listeners.delete(notify);
    window.removeEventListener("storage", notify);
  };
};
const loading = () => undefined;

/** Reactive localStorage value: undefined while loading (server/hydration), then string or null. */
export function useStored(key: string): string | null | undefined {
  return useSyncExternalStore(subscribe, () => localStorage.getItem(key), loading);
}

export function setStored(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch (error) {
    console.warn("Storage write failed (quota?)", error);
  }
  listeners.forEach((notify) => notify());
}

function parse<T>(raw: string | null | undefined, fallback: T): T {
  if (raw == null) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

// Everything a signed-in user owns lives under "u:<email>:<name>", so accounts never see each other's data.
export function sessionEmail(): string {
  if (typeof localStorage === "undefined") return "anon";
  try {
    return JSON.parse(localStorage.getItem("session") ?? "null")?.email ?? "anon";
  } catch {
    return "anon";
  }
}
export const userKey = (name: string) => `u:${sessionEmail()}:${name}`;

/** Per-user JSON value. Pass a module-level constant as the fallback so it stays referentially stable. */
export function useUserJson<T>(name: string, fallback: T): T {
  const raw = useStored(userKey(name));
  return useMemo(() => parse(raw, fallback), [raw, fallback]);
}
export function useUserString(name: string) {
  return useStored(userKey(name));
}
export function readUser<T>(name: string, fallback: T): T {
  return parse(localStorage.getItem(userKey(name)), fallback);
}
export function writeUser(name: string, value: unknown) {
  setStored(userKey(name), JSON.stringify(value));
}
export function setUserString(name: string, value: string | null) {
  setStored(userKey(name), value);
}
