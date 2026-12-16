"use client";
// What the DevSpace server offers on its own: whether it has shared keys (never the keys) and NVIDIA's chat catalog.
import { useSyncExternalStore } from "react";

import type { Task } from "./models";

export type CloudInfo = { id: string; name: string; models: { id: string; contextTokens: number | null; tasks: Task[] }[] };
export type ServerInfo = { gemini: boolean; nvidia: boolean; nvidiaModels: string[]; cloud: CloudInfo[]; backedUp: string[] };
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const TASKS = new Set(["reasoning", "coding", "vision", "fast", "long"]);
function cloudOf(v: unknown): CloudInfo[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((c) => {
    if (!c || typeof c !== "object" || typeof c.id !== "string" || typeof c.name !== "string" || !Array.isArray(c.models)) return [];
    const models = (c.models as unknown[]).flatMap((m) => {
      if (!m || typeof m !== "object") return [];
      const o = m as Record<string, unknown>;
      if (typeof o.id !== "string") return [];
      return [{ id: o.id, contextTokens: typeof o.contextTokens === "number" && o.contextTokens > 0 ? o.contextTokens : null, tasks: strings(o.tasks).filter((t): t is Task => TASKS.has(t)) }];
    });
    return [{ id: c.id, name: c.name, models }];
  });
}

let info: ServerInfo | null = null;
let started = false;
const subs = new Set<() => void>();

function load() {
  if (started || typeof window === "undefined") return;
  started = true;
  fetch("/api/models", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null))
    .then((j: Record<string, unknown> | null) => {
      if (!j) return;
      info = { gemini: j.gemini === true, nvidia: j.nvidia === true, nvidiaModels: strings(j.nvidiaModels), cloud: cloudOf(j.cloud), backedUp: strings(j.backedUp) };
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
