// Task persistence. The engine talks to the TaskStore interface only; reads are synchronous from memory,
// writes go to durable storage behind it (IndexedDB here, a SQLite-backed local service later).
import type { CoworkTask } from "../cowork";
import { parseCowork } from "../cowork";
import { idbDelete, idbEntries, idbPut } from "../idb";
import type { Task } from "./types";

export interface TaskStore {
  load(): Promise<void>;
  get(id: string): Task | undefined;
  /** Newest first. The same array is returned until something changes. */
  list(): Task[];
  put(task: Task): void;
  remove(id: string): void;
  subscribe(listener: () => void): () => void;
  /** The last save failure, or "". */
  error(): string;
}

function memoryCore(persist: (task: Task | null, id: string) => Promise<void>) {
  const tasks = new Map<string, Task>();
  const listeners = new Set<() => void>();
  let sorted: Task[] = [];
  let failure = "";
  const emit = () => {
    sorted = [...tasks.values()].sort((a, b) => b.updated - a.updated);
    listeners.forEach((l) => l());
  };
  const save = (task: Task | null, id: string) =>
    persist(task, id).then(
      () => {
        if (failure) {
          failure = "";
          emit();
        }
      },
      (e: unknown) => {
        failure = `Couldn't save Cowork tasks (${e instanceof Error ? e.message : String(e)}). Recent progress may be lost on reload.`;
        emit();
      },
    );
  const store: Omit<TaskStore, "load"> & { seed(list: Task[]): void } = {
    get: (id) => tasks.get(id),
    list: () => sorted,
    put(task) {
      tasks.set(task.id, task);
      emit();
      void save(task, task.id);
    },
    remove(id) {
      tasks.delete(id);
      emit();
      void save(null, id);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    error: () => failure,
    seed(list) {
      for (const t of list) tasks.set(t.id, t);
      emit();
    },
  };
  return store;
}

/** In-memory store (tests, or when nothing durable is available). */
export function createMemoryStore(initial: Task[] = []): TaskStore {
  const core = memoryCore(async () => {});
  core.seed(initial);
  return { ...core, load: async () => {} };
}

/** Durable store in IndexedDB under "<prefix><taskId>". Moves old localStorage tasks in on first load. */
export function createIdbStore(prefix: string, legacyKey: string): TaskStore {
  const core = memoryCore((task, id) => (task ? idbPut(prefix + id, task) : idbDelete(prefix + id)));
  return {
    ...core,
    async load() {
      const stored = await idbEntries<Task>(prefix);
      core.seed(stored.map(([, t]) => t));
      const raw = localStorage.getItem(legacyKey);
      if (!raw) return;
      let legacy: CoworkTask[] = [];
      try {
        legacy = JSON.parse(raw);
      } catch {
        return; // unreadable: leave it untouched
      }
      if (!Array.isArray(legacy)) return;
      const have = new Set(stored.map(([, t]) => t.id));
      const moved = legacy.filter((l) => l && typeof l.id === "string" && !have.has(l.id)).map(fromLegacy);
      for (const t of moved) await idbPut(prefix + t.id, t); // all written before the old copy is removed
      core.seed(moved);
      localStorage.removeItem(legacyKey);
    },
  };
}

/** An old single-reply Cowork task, kept readable. Its steps and deliverables are reconstructed from the replies. */
export function fromLegacy(old: CoworkTask): Task {
  const messages = Array.isArray(old.messages) ? old.messages : [];
  const deliverables = new Map<string, Task["deliverables"][number]>();
  let steps: Task["plan"] = [];
  for (const m of messages) {
    if (m.role !== "assistant") continue;
    const parsed = parseCowork(m.content);
    if (parsed.steps) steps = parsed.steps.map((s, i) => ({ id: `s${i + 1}`, description: s.text, status: s.status === "done" ? "done" : "pending", dependsOn: [], tools: [], retries: 0, transcript: [] }));
    for (const d of parsed.deliverables) {
      const type = (["markdown", "html", "csv", "json", "code", "text"] as const).find((t) => t === d.type) ?? "text";
      deliverables.set(d.name, { name: d.name, type, versions: [{ version: 1, content: d.content, stepId: "", at: old.updated ?? 0 }], complete: d.done, problems: d.done ? [] : ["Not finished: the file was cut off."], sources: [] });
    }
  }
  const updated = typeof old.updated === "number" ? old.updated : Date.now();
  return {
    id: old.id,
    title: old.title || "Task",
    mode: old.approval === "ask" ? "ask" : "auto",
    tools: [],
    status: "completed",
    messages: messages.filter((m) => m.role === "user").map((m) => ({ role: "user", content: m.content, at: updated, attachments: m.attachments })),
    plan: steps,
    planVersion: 1,
    replans: 0,
    calls: [],
    approvals: [],
    deliverables: [...deliverables.values()],
    history: [{ at: updated, type: "note", text: "Created by the earlier version of Cowork (one reply, no tools). Shown as it was." }],
    created: updated,
    updated,
    legacy: messages,
  };
}
