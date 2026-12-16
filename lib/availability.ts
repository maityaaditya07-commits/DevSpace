"use client";
// Whether each model can run right now: "ok" (shown bold), "down" (dimmed, with the reason) or "unknown" (not
// checked yet, shown normally). The server checks its own models (NVIDIA, Gemini); your endpoints and Ollama are
// checked from this browser, the same way they are called. A real request that succeeds or fails updates it too.
import { useEffect, useSyncExternalStore } from "react";
import type { Connections, Endpoint } from "./connections";
import { listedModels } from "./connections";
import type { Model } from "./models";

export type Availability = { state: "ok" | "down" | "unknown"; reason?: string };
const UNKNOWN: Availability = { state: "unknown" };

let server: Record<string, Availability> = {};
const endpoints: Record<string, Availability & { models?: string[]; at: number }> = {};
// What real requests showed. A "down" mark lasts 3 minutes: long enough to steer Auto away from a paused model,
// short enough that a model that recovers (or a connection you fix) is tried again.
const runtime: Record<string, Availability & { at: number }> = {};
const RUNTIME_DOWN_MS = 3 * 60_000;
const liveRuntime = (k: string): Availability | undefined => {
  const r = runtime[k];
  if (!r) return undefined;
  if (r.state === "down" && Date.now() - r.at > RUNTIME_DOWN_MS) {
    delete runtime[k];
    return undefined;
  }
  return { state: r.state, reason: r.reason };
};
let version = 0;
const subs = new Set<() => void>();
const notify = () => { version++; subs.forEach((f) => f()); };

let serverStarted = false;
let retryMs = 30_000;
function loadServer() {
  if (serverStarted || typeof window === "undefined") return;
  serverStarted = true;
  const again = () => { setTimeout(() => { serverStarted = false; loadServer(); }, retryMs); retryMs = Math.min(retryMs * 2, 10 * 60_000); };
  fetch("/api/models/health", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
    .then((j: { status?: Record<string, { state?: unknown; reason?: unknown }> } | null) => {
      retryMs = 30_000;
      const next: Record<string, Availability> = {};
      for (const [id, h] of Object.entries(j?.status ?? {})) {
        const state = h.state === "ok" || h.state === "down" ? h.state : "unknown";
        next[id] = { state, reason: typeof h.reason === "string" ? h.reason : undefined };
      }
      server = next;
      notify();
      // Unclear answers (rate limits, not checked yet) are asked again in a few minutes; the server caches the rest.
      if (Object.values(next).some((a) => a.state === "unknown")) setTimeout(() => { serverStarted = false; loadServer(); }, 3 * 60_000 + 5_000);
    }, again);
}
const subscribe = (f: () => void) => {
  loadServer();
  subs.add(f);
  return () => { subs.delete(f); };
};
const getVersion = () => version;
const getServerVersion = () => 0;

const ENDPOINT_TTL = 5 * 60_000;
const probing = new Set<string>();
const sig = (url: string, key: string) => `${url}|${key.length}:${key.slice(-4)}`;

/** Asks an endpoint for its model list: reachable from this browser means its models can run. */
async function probeEndpoint(cacheKey: string, url: string, headers: Record<string, string>, ollama: boolean) {
  if (probing.has(cacheKey) || (endpoints[cacheKey] && Date.now() - endpoints[cacheKey].at < ENDPOINT_TTL)) return;
  probing.add(cacheKey);
  try {
    const res = await fetch(ollama ? `${url}/api/tags` : `${url}/models`, { headers, signal: AbortSignal.timeout(6000) });
    if (res.status === 401 || res.status === 403) endpoints[cacheKey] = { state: "down", reason: "Key refused by the endpoint", at: Date.now() };
    else if (!res.ok) endpoints[cacheKey] = { state: "unknown", reason: `Model list answered ${res.status}`, at: Date.now() };
    else {
      const body = await res.json().catch(() => null);
      const models = ollama ? ((body?.models ?? []) as { name?: unknown }[]).map((m) => m.name).filter((n): n is string => typeof n === "string") : listedModels(body);
      endpoints[cacheKey] = { state: "ok", models, at: Date.now() };
    }
  } catch {
    endpoints[cacheKey] = { state: "down", reason: ollama ? "Ollama isn't running (or blocks this site)" : "Can't reach it from the browser (offline, or it blocks browser requests)", at: Date.now() };
  } finally {
    probing.delete(cacheKey);
    notify();
  }
}

/** Records what a real request showed, so the menu reflects it at once. */
export function reportModel(model: Pick<Model, "id" | "provider" | "endpoint">, a: Availability) {
  runtime[modelKey(model)] = { ...a, at: Date.now() };
  notify();
}

/** A connection was changed in Settings: what its models' requests showed before no longer applies. */
export function forgetEndpoint(endpointId: string) {
  for (const k of Object.keys(runtime)) if (k.startsWith(`custom:${endpointId}:`)) delete runtime[k];
  notify();
}

export const modelKey = (m: Pick<Model, "id" | "provider" | "endpoint">) => `${m.provider}:${m.endpoint ?? ""}:${m.id}`;

/** The availability of one model, given what is known now. Pure, so it can be tested. */
export function availabilityOf(
  m: Model,
  o: { server: Record<string, Availability>; endpoint?: Availability & { models?: string[] }; runtime?: Availability; serverHasNvidia?: boolean | null; serverHasGemini?: boolean | null; hasOwnGeminiKey?: boolean },
): Availability {
  if (o.runtime) return o.runtime;
  if (m.provider === "nvidia") {
    if (o.serverHasNvidia === false) return { state: "down", reason: "NVIDIA isn't set up on this DevSpace server" };
    return o.server[m.id] ?? UNKNOWN;
  }
  if (m.provider === "gemini") {
    if (o.serverHasGemini === false && !o.hasOwnGeminiKey) return { state: "down", reason: "Add your Gemini key in Settings" };
    return o.hasOwnGeminiKey ? UNKNOWN : (o.server[m.id] ?? UNKNOWN);
  }
  // The server's other clouds aren't probed (their free tiers have tight limits); real requests mark them.
  if (m.provider === "cloud") return o.server[`${m.provider}:${m.endpoint ?? ""}:${m.id}`] ?? UNKNOWN;
  const e = o.endpoint;
  if (!e) return UNKNOWN;
  if (e.state !== "ok") return { state: e.state, reason: e.reason };
  // Reachable. If it lists its models and this one isn't among them, it can't be served.
  if (e.models?.length && !e.models.includes(m.id)) return { state: "down", reason: "The endpoint doesn't list this model" };
  return { state: "ok" };
}

/** Starts the checks (once per page, and per endpoint every few minutes) and re-renders when results arrive. */
export function useAvailability(conn: Connections, info: { nvidia: boolean; gemini: boolean } | null, hasOllama = false) {
  useSyncExternalStore(subscribe, getVersion, getServerVersion);
  const endpointList = conn.endpoints;
  const localUrl = conn.localUrl;
  useEffect(() => {
    for (const e of endpointList) {
      if (!e.url) continue;
      void probeEndpoint(sig(e.url, e.key), e.url.replace(/\/+$/, ""), e.key ? { Authorization: `Bearer ${e.key}` } : {}, false);
    }
    // Only when you use Ollama: otherwise a page asking for localhost can make the browser ask you for permission.
    if (localUrl && hasOllama) void probeEndpoint(sig(localUrl, ""), localUrl.replace(/\/+$/, ""), {}, true);
  }, [endpointList, localUrl, hasOllama]);
  return (m: Model): Availability => {
    const ep: Endpoint | undefined = m.provider === "custom" ? endpointList.find((e) => e.id === m.endpoint) : undefined;
    const endpoint = m.provider === "ollama" ? endpoints[sig(localUrl, "")] : ep ? endpoints[sig(ep.url, ep.key)] : undefined;
    return availabilityOf(m, { server, endpoint, runtime: liveRuntime(modelKey(m)), serverHasNvidia: info?.nvidia ?? null, serverHasGemini: info?.gemini ?? null, hasOwnGeminiKey: !!conn.geminiKey });
  };
}

/** For code outside React (the router): the latest known state, without starting checks. */
export function knownAvailability(m: Model): Availability {
  return liveRuntime(modelKey(m)) ?? (m.provider === "nvidia" || m.provider === "gemini" ? server[m.id] ?? UNKNOWN : m.provider === "cloud" ? server[`cloud:${m.endpoint ?? ""}:${m.id}`] ?? UNKNOWN : UNKNOWN);
}
