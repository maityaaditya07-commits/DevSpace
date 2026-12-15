"use client";
// What the DevSpace server offers on its own: whether it has shared keys (never the keys) and NVIDIA's chat catalog.
import { useSyncExternalStore } from "react";

export type ServerInfo = { gemini: boolean; nvidia: boolean; nvidiaModels: string[] };

let info: ServerInfo | null = null;
let started = false;
const subs = new Set<() => void>();

function load() {
  if (started || typeof window === "undefined") return;
  started = true;
  fetch("/api/models", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null))
    .then((j: Partial<ServerInfo> | null) => {
      if (!j) return;
      info = { gemini: j.gemini === true, nvidia: j.nvidia === true, nvidiaModels: Array.isArray(j.nvidiaModels) ? j.nvidiaModels.filter((x): x is string => typeof x === "string") : [] };
      subs.forEach((f) => f());
    }, () => { started = false; }); // offline: try again next time something asks
}

/** Read synchronously (null until loaded). */
export const serverInfo = () => info;

export function useServerInfo(): ServerInfo | null {
  return useSyncExternalStore(
    (notify) => { load(); subs.add(notify); return () => { subs.delete(notify); }; },
    () => info,
    () => null,
  );
}
