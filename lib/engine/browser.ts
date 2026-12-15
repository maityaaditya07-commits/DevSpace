// Browser wiring of the engine: one task store and runner per signed-in user, alive for the whole page,
// so tasks keep running when the Cowork screen unmounts. They stop when the tab closes (no background service yet).
import { useEffect, useSyncExternalStore } from "react";
import type { Power } from "../models";
import { keysOf } from "../secrets";
import { readUser, sessionEmail, useStored } from "../store";
import { Runner } from "./runner";
import { createIdbStore, type TaskStore } from "./store";
import { coworkToolBox } from "../tools/cowork";
import type { ToolRegistry } from "./tools";

export type Engine = { store: TaskStore; runner: Runner; tools: ToolRegistry; ready: boolean; loadError: string };

const engines = new Map<string, Engine>();
const readyListeners = new Set<() => void>();
let power: Power = "medium";
export const setEnginePower = (p: Power) => {
  power = p;
};
// How many read-only steps (specialists) may run at once: set by Cowork from the device's memory and the model.
let parallel = 2;
export const setEngineParallel = (n: number) => {
  parallel = Math.max(1, Math.min(3, Math.floor(n)));
};

function engineFor(email: string): Engine {
  let engine = engines.get(email);
  if (engine) return engine;
  const store = createIdbStore(`u:${email}:cowork:`, `u:${email}:cowork-tasks`);
  // Cowork's tools come from the shared registry: only what Cowork is given (Settings › Tools).
  const tools = coworkToolBox(store).registry();
  const runner = new Runner({ store, tools, power: () => power, maxParallelSteps: () => parallel, knownKeys: () => keysOf(readUser("connections", {})) });
  const created: Engine = { store, runner, tools, ready: false, loadError: "" };
  engines.set(email, created);
  store
    .load()
    .catch((e: unknown) => {
      created.loadError = `Couldn't open saved Cowork tasks (${e instanceof Error ? e.message : String(e)}). New tasks will not be saved.`;
    })
    .finally(() => {
      runner.recover();
      created.ready = true;
      readyListeners.forEach((l) => l());
    });
  engine = created;
  return engine;
}

/** Stops and forgets a user's engine (account deletion). Their stored tasks are deleted separately. */
export function dropEngine(email: string) {
  engines.get(email)?.runner.shutdown();
  engines.delete(email);
  readyListeners.forEach((l) => l());
}

const subscribeReady = (l: () => void) => {
  readyListeners.add(l);
  return () => void readyListeners.delete(l);
};

/** The signed-in user's engine once its tasks are loaded, else null. */
export function useEngine(): Engine | null {
  const session = useStored("session");
  useEffect(() => {
    if (session) engineFor(sessionEmail());
  }, [session]);
  return useSyncExternalStore(
    subscribeReady,
    () => {
      const e = session ? engines.get(sessionEmail()) : undefined;
      return e?.ready ? e : null;
    },
    () => null,
  );
}

const NONE = () => () => {};
export const useTaskList = (e: Engine | null) => useSyncExternalStore(e?.store.subscribe ?? NONE, () => e?.store.list() ?? EMPTY, () => EMPTY);
export const useTask = (e: Engine | null, id: string | null) => useSyncExternalStore(e?.store.subscribe ?? NONE, () => (id ? e?.store.get(id) : undefined), () => undefined);
export const useLive = (e: Engine | null, id: string | null) => useSyncExternalStore(e?.runner.subscribeLive ?? NONE, () => (id ? e?.runner.liveText(id) : undefined), () => undefined);
export const useStoreError = (e: Engine | null) => useSyncExternalStore(e?.store.subscribe ?? NONE, () => e?.loadError || e?.store.error() || "", () => "");
const EMPTY: ReturnType<TaskStore["list"]> = [];
