import { useCallback, useEffect, useMemo } from "react";
import { migrateConnections, needsMigration, type Connections } from "./connections";
import { tasksOf } from "./tasks";
import { LocalClient } from "./local/client";
import { BUILTIN_MODELS, findModel, GEMMA_MODELS, type Model, type Power } from "./models";
import { useServerInfo } from "./server-info";
import { readUser, setUserString, useUserJson, useUserString, writeUser } from "./store";

export type { Connections, Endpoint } from "./connections";

/** Your connections, in the current format. Settings saved in an older format are rewritten once (see migrateConnections). */
export function useConnections() {
  const saved = useUserJson<unknown>("connections", NO_SAVED);
  const conn = useMemo(() => migrateConnections(saved), [saved]);
  useEffect(() => {
    // An old personal NVIDIA key or single custom endpoint: store the new format so the old fields (and the key) go.
    if (needsMigration(saved)) writeUser("connections", migrateConnections(saved));
  }, [saved]);
  const update = useCallback((patch: Partial<Connections>) => {
    writeUser("connections", { ...migrateConnections(readUser<unknown>("connections", null)), ...patch });
  }, []);
  return [conn, update] as const;
}
const NO_SAVED: unknown = null;
const NO_MODELS: string[] = [];

// Models known to see images. Catalog models carry no such flag, so this goes by name; tested 2026-12-15
// with an image for nemotron-3.5-super-vl and nemotron-3-nano-omni.
const SEES_IMAGES = /-vl-|omni|vision/i;

export function useModels() {
  const [conn] = useConnections();
  const detected = useUserJson<string[]>("ollama-models", NO_MODELS);
  const server = useServerInfo();
  return useMemo(() => {
    // NVIDIA runs on the server's key. Its models come first when the server has one, so new users start on NVIDIA.
    const liveCatalog = server?.nvidiaModels ?? [];
    const nvidiaFirst = !!server?.nvidia || liveCatalog.length > 0;
    const builtinNvidia = liveCatalog.length
      ? BUILTIN_MODELS.filter((m) => m.provider === "nvidia" && liveCatalog.includes(m.id))
      : BUILTIN_MODELS.filter((m) => m.provider === "nvidia");
    const builtinOther = [...BUILTIN_MODELS.filter((m) => m.provider !== "nvidia"), ...GEMMA_MODELS];
    const models: Model[] = nvidiaFirst ? [...builtinNvidia, ...builtinOther] : [...builtinOther, ...builtinNvidia];
    for (const id of liveCatalog) {
      if (!models.some((m) => m.id === id)) models.push({ id, label: id.split("/")[1], provider: "nvidia", note: `NVIDIA catalog · ${id.split("/")[0]}`, vision: SEES_IMAGES.test(id) || undefined });
    }
    // What each NVIDIA/Gemini model is suited to, and which have a backup host for when NVIDIA is busy.
    const backed = new Set(server?.backedUp ?? []);
    for (const m of models) {
      m.tasks ??= tasksOf(m.id);
      if (backed.has(m.id) && !m.note.includes("backup")) m.note = `${m.note} · OpenRouter backup`;
    }
    // Cloud providers on the server's keys: ready for everyone, nothing to set up.
    for (const c of server?.cloud ?? []) {
      for (const cm of c.models) {
        const label = cm.id.includes("/") ? cm.id.slice(cm.id.lastIndexOf("/") + 1) : cm.id;
        models.push({ id: cm.id, label, provider: "cloud", endpoint: c.id, note: c.name, tasks: cm.tasks, contextTokens: cm.contextTokens, vision: cm.tasks.includes("vision") || undefined });
      }
    }
    // Your own endpoints, each model labelled with where it runs.
    for (const e of conn.endpoints) {
      if (!e.url) continue;
      for (const id of e.models) {
        if (models.some((m) => m.provider === "custom" && m.id === id && m.endpoint === e.id)) continue;
        models.push({ id, label: id.includes("/") ? id.slice(id.lastIndexOf("/") + 1) : id, provider: "custom", endpoint: e.id, note: `${e.name} · your connection`, vision: SEES_IMAGES.test(id) || undefined });
      }
    }
    for (const id of detected) models.push({ id, label: id, provider: "ollama", note: "Ollama · on this computer", vision: SEES_IMAGES.test(id) || /llava|gemma3|qwen2\.5vl|minicpm-v/i.test(id) || undefined });
    return models;
  }, [conn.endpoints, detected, server]);
}

/** Selected model and power level for the signed-in user. */
/**
 * The model picked for a mode (each mode can have its own; otherwise the global one) and the power level.
 * auto: DevSpace chooses per job (see lib/routing.ts); `model` is then only a placeholder for display.
 */
export function useModelChoice(mode?: "chat" | "cowork" | "code") {
  const models = useModels();
  const global = useUserString("model");
  const routing = useUserJson<Record<string, unknown>>("routing", NO_ROUTING);
  const own = mode && typeof routing[mode] === "string" ? (routing[mode] as string) : null;
  const power = (useUserString("power") ?? "medium") as Power;
  const id = own && own !== "auto" ? own : global;
  const model = findModel(models, id) ?? models[0];
  return {
    models,
    model,
    auto: own === "auto",
    power,
    setModel: (value: string) => (mode ? writeUser("routing", { ...readUser<Record<string, unknown>>("routing", {}), [mode]: value }) : setUserString("model", value)),
    setPower: (value: Power) => setUserString("power", value),
  };
}
const NO_ROUTING: Record<string, unknown> = {};

/** Whether the model can be used right now, and what is missing if not. */
export function missingConnection(model: Model, conn: Connections): string | null {
  if (model.provider === "custom" && !conn.endpoints.some((e) => e.id === model.endpoint && e.url && e.models.includes(model.id))) return "This model's connection was removed or changed. Check Settings › Connections.";
  return null;
}

/** Asks a local Ollama server which models it has. Throws when it can't be reached. */
export async function detectOllamaModels(url: string): Promise<string[]> {
  const res = await fetch(`${url.replace(/\/$/, "")}/api/tags`, { signal: AbortSignal.timeout(4000) });
  if (!res.ok) throw new Error(`Ollama answered ${res.status}`);
  const data = await res.json();
  return (data.models ?? []).map((m: { name: string }) => m.name);
}

/** A client for the local service, or null until its token is set. */
export function useLocalClient(): LocalClient | null {
  const [conn] = useConnections();
  const { serviceUrl, serviceToken } = conn;
  return useMemo(() => (serviceToken ? new LocalClient(serviceUrl, serviceToken) : null), [serviceUrl, serviceToken]);
}
