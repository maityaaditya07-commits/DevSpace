import { useEffect, useSyncExternalStore } from "react";
import type { Change } from "./agent";
import type { Execution } from "./code/engine";
import type { Files } from "./files";
import { NO_GIT, type Git } from "./git";
import { idbDelete, idbDeletePrefix, idbEntries, idbGet, idbPut } from "./idb";
import { readUser, sessionEmail, setUserString, useStored, useUserJson, useUserString, userKey, writeUser } from "./store";
import { uid } from "./ui";
import { dropSession, IDE_PREFIX } from "./code/session";
import type { ProjectSettings } from "./code/project";
import { normalizeWorkspace, type JournalEntry, type SnapshotStore } from "./code/history";

export type Verdict = "accepted" | "rejected";
export type CodeMsg = {
  role: "user" | "assistant";
  content: string;
  tool?: boolean; // results DevSpace sends back to the model (never typed by the user)
  checkpoint?: string;
  gitCheckpoint?: string; // real folders in a Git repository: a snapshot of the folder before this prompt
  calls?: Execution[]; // structured tool executions behind a tool message
  final?: boolean; // the closing verification of a turn
  changes?: Change[]; // file changes this reply made or proposed (with full contents)
  interrupted?: boolean; // the reply was cut off; its actions did not run
  partial?: boolean; // results saved while the reply's actions were still running (a run that stops leaves them)
  note?: string;
};
export type Workspace = {
  id: string;
  title: string;
  files: Files;
  msgs: CodeMsg[];
  decisions: Record<string, Verdict>;
  checkpoints: Record<string, Files>; // old format (full copies); moved into `snapshots` on load, then always {}
  /** Checkpoints before each prompt: each distinct file version stored once (lib/code/history.ts). */
  snapshots?: SnapshotStore;
  /** Who changed what and when: the readable audit trail. Rewinds use it to keep your own edits. */
  journal?: JournalEntry[];
  historyFrom?: number; // when the journal started (older checkpoints rewind the old way)
  /** Set while a turn runs, with a heartbeat; a stale one means the page closed mid-run. */
  run?: { startedAt: number; beat: number };
  git: Git;
  updated: number;
  /** Long sessions: the model sees this summary instead of msgs[0..upTo). The messages themselves are kept. */
  summary?: { upTo: number; text: string };
  /** Set when the session is a real folder (through the local service). Its files then live on disk, not here. */
  local?: { rootId: string; name: string; path: string };
  /** More approved folders shown in this session's explorer (multi-root). Search, Git, terminal and agent use `local`. */
  folders?: { rootId: string; name: string; path: string }[];
  /** The user's instructions for the agent and the paths it must not touch (optional; older sessions have none). */
  project?: ProjectSettings;
};
export type WsMeta = { id: string; title: string; updated: number };

const INDEX = "ws-index";
const NONE: WsMeta[] = [];
const key = (id: string) => `ws:${id}`;

export const useWorkspaces = () => useUserJson<WsMeta[]>(INDEX, NONE);
export const useActiveWorkspaceId = () => useUserString("code:active");
export const setActiveWorkspace = (id: string | null) => setUserString("code:active", id);

// Workspaces (files, history, checkpoints) can reach megabytes, past localStorage's ~5 MB limit, so they live in
// IndexedDB under the same per-user keys ("u:<email>:ws:<id>"). A memory copy keeps reads synchronous: every write
// lands in memory first, then in IndexedDB. The small index and the open/active keys stay in localStorage.
const cache = new Map<string, Workspace>();
const loads = new Map<string, Promise<void>>(); // per email
const ready = new Set<string>(); // emails whose workspaces are loaded
let saveError = "";
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((notify) => notify());
const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => void listeners.delete(notify);
};
const prefixFor = (email: string) => `u:${email}:ws:`;
const failMessage = (error: unknown) =>
  `Couldn't save your Code sessions in this browser (${error instanceof Error ? error.message : String(error)}). Recent changes may be lost on reload.`;

// Other tabs hear which key changed and re-read it, so two open tabs don't drift apart.
let channel: BroadcastChannel | null = null;
function tabs(): BroadcastChannel | null {
  if (!channel && typeof BroadcastChannel !== "undefined") {
    channel = new BroadcastChannel("devspace-workspaces");
    channel.onmessage = async (e: MessageEvent) => {
      if (typeof e.data !== "string") return;
      const ws = await idbGet<Workspace>(e.data).catch(() => undefined);
      if (ws) cache.set(e.data, normalizeWorkspace(ws));
      else cache.delete(e.data);
      emit();
    };
  }
  return channel;
}

// Writes reach memory (and the screen) at once; IndexedDB gets the latest copy of each session at most every
// SAVE_MS, so a running agent or a stream of edits doesn't clone a whole session (with its checkpoints) per change.
const SAVE_MS = 250;
const dirty = new Map<string, Workspace | null>();
let saveTimer: ReturnType<typeof setTimeout> | null = null;

/** Saves every pending session now (also run when the page is hidden or closed). */
export function flushWorkspaces() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  const batch = [...dirty];
  dirty.clear();
  for (const [fullKey, ws] of batch) write(fullKey, ws);
}
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flushWorkspaces);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flushWorkspaces(); });
}

function persist(fullKey: string, ws: Workspace | null) {
  if (ws) cache.set(fullKey, ws);
  else cache.delete(fullKey);
  emit();
  dirty.set(fullKey, ws);
  if (!ws) return flushWorkspaces(); // deletions are never delayed
  saveTimer ??= setTimeout(flushWorkspaces, SAVE_MS);
}

function write(fullKey: string, ws: Workspace | null) {
  (ws ? idbPut(fullKey, ws) : idbDelete(fullKey)).then(
    () => {
      tabs()?.postMessage(fullKey);
      if (saveError) {
        saveError = "";
        emit();
      }
    },
    (error: unknown) => {
      saveError = failMessage(error);
      emit();
    },
  );
}

function parseWorkspace(raw: string | null): Workspace | null {
  try {
    const ws = JSON.parse(raw ?? "null");
    return ws && typeof ws === "object" && typeof ws.id === "string" && ws.files && Array.isArray(ws.msgs) ? (ws as Workspace) : null;
  } catch {
    return null;
  }
}

/**
 * Loads one user's workspaces into memory and moves any left in localStorage (the old format) into IndexedDB.
 * A localStorage copy is removed only after IndexedDB has stored it; unreadable entries are left untouched.
 */
async function hydrate(email: string) {
  const prefix = prefixFor(email);
  const legacy = Object.keys(localStorage).filter((k) => k.startsWith(prefix));
  for (const k of legacy) {
    const ws = parseWorkspace(localStorage.getItem(k));
    if (ws) cache.set(k, normalizeWorkspace(ws)); // visible even if IndexedDB fails below
  }
  try {
    for (const [k, ws] of await idbEntries<Workspace>(prefix)) {
      const mine = cache.get(k);
      if (!mine || (ws.updated ?? 0) >= (mine.updated ?? 0)) {
        const next = normalizeWorkspace(ws); // older formats are converted once, then saved in the new one
        cache.set(k, next);
        if (next !== ws) await idbPut(k, next);
      }
    }
    for (const k of legacy) {
      const ws = cache.get(k);
      if (!ws) continue;
      await idbPut(k, ws);
      localStorage.removeItem(k);
    }
    tabs();
  } catch (error) {
    saveError = failMessage(error);
  }
}

/** Loads (once) the workspaces of the given or signed-in user. Safe to call repeatedly. */
export function loadWorkspaces(email = sessionEmail()) {
  return load(email);
}

function load(email: string) {
  if (!loads.has(email)) {
    loads.set(email, hydrate(email).finally(() => {
      ready.add(email);
      emit();
    }));
  }
  return loads.get(email)!;
}

/** False until the signed-in user's workspaces are loaded. Render nothing that reads or writes them before then. */
export function useWorkspacesReady(): boolean {
  const session = useStored("session");
  useEffect(() => {
    if (session) void load(sessionEmail());
  }, [session]);
  return useSyncExternalStore(subscribe, () => ready.has(sessionEmail()), () => false);
}

/** The last storage failure, or "" when saving works. */
export const useWorkspaceSaveError = () => useSyncExternalStore(subscribe, () => saveError, () => "");

export function useWorkspace(id: string | null | undefined): Workspace | null {
  return useSyncExternalStore(subscribe, () => (id ? (cache.get(userKey(key(id))) ?? null) : null), () => null);
}

/** Called after any workspace changes (in this tab or another). */
export const subscribeWorkspaces = (notify: () => void) => subscribe(notify);
export const readWorkspace = (id: string): Workspace | null => cache.get(userKey(key(id))) ?? null;

export function createWorkspace(title: string, files: Files = {}): string {
  const ws: Workspace = { id: uid(), title, files, msgs: [], decisions: {}, checkpoints: {}, git: NO_GIT, updated: Date.now(), historyFrom: Date.now() };
  persist(userKey(key(ws.id)), ws);
  writeUser(INDEX, [{ id: ws.id, title, updated: ws.updated }, ...readUser<WsMeta[]>(INDEX, NONE)]);
  setActiveWorkspace(ws.id);
  return ws.id;
}

/** Read-modify-write against the freshest copy, so streaming and edits never clobber each other. */
export function updateWorkspace(id: string, change: (ws: Workspace) => Workspace) {
  const ws = readWorkspace(id);
  if (!ws) return;
  const next = { ...change(ws), updated: Date.now() };
  persist(userKey(key(id)), next);
  // The sidebar index changes only when the order or a title does, or every half minute for the "updated" time.
  const index = readUser<WsMeta[]>(INDEX, NONE);
  const top = index[0];
  if (top?.id === id && top.title === next.title && next.updated - top.updated < 30_000) return;
  writeUser(INDEX, [{ id, title: next.title, updated: next.updated }, ...index.filter((m) => m.id !== id)]);
}

export function deleteWorkspace(id: string) {
  localStorage.removeItem(userKey(key(id))); // an old-format copy, if it was never migrated
  persist(userKey(key(id)), null);
  void dropSession(id).catch(() => {}); // its open tabs and unsaved text
  writeUser(INDEX, readUser<WsMeta[]>(INDEX, NONE).filter((m) => m.id !== id));
  if (localStorage.getItem(userKey("code:active")) === id) setActiveWorkspace(null);
}

/** Forgets every workspace of an account, in memory and in IndexedDB (used when the account is deleted). */
export function purgeUserWorkspaces(email: string) {
  const prefix = prefixFor(email);
  for (const k of [...dirty.keys()]) if (k.startsWith(prefix)) dirty.delete(k); // a queued save must not bring them back
  for (const k of [...cache.keys()]) if (k.startsWith(prefix)) cache.delete(k);
  loads.delete(email);
  ready.delete(email);
  emit();
  void idbDeletePrefix(prefix).catch(() => {});
  void idbDeletePrefix(`u:${email}:${IDE_PREFIX}`).catch(() => {});
}

export const TEMPLATES: { id: string; name: string; files: Files }[] = [
  { id: "blank", name: "Blank", files: {} },
  {
    id: "landing",
    name: "Landing page",
    files: {
      "index.html": `<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="utf-8">\n  <meta name="viewport" content="width=device-width, initial-scale=1">\n  <title>Launch</title>\n  <link rel="stylesheet" href="style.css">\n</head>\n<body>\n  <main>\n    <h1>Build something people want.</h1>\n    <p>A tiny starter page. Ask the agent to make it yours.</p>\n    <button id="cta">Get started</button>\n  </main>\n  <script src="script.js"></script>\n</body>\n</html>`,
      "style.css": `body { margin: 0; min-height: 100vh; display: grid; place-items: center; font-family: system-ui, sans-serif; background: #0b0b0b; color: #fff; }\nmain { text-align: center; padding: 2rem; }\nh1 { font-size: clamp(2rem, 6vw, 4rem); margin: 0 0 1rem; }\np { color: #aaa; }\nbutton { margin-top: 1.5rem; padding: .8rem 1.4rem; border: 0; border-radius: .6rem; background: #76b900; font-weight: 600; cursor: pointer; }`,
      "script.js": `document.getElementById("cta").addEventListener("click", () => {\n  alert("Welcome aboard!");\n});`,
    },
  },
  {
    id: "todo",
    name: "To-do app",
    files: {
      "index.html": `<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="utf-8">\n  <title>To-do</title>\n  <link rel="stylesheet" href="style.css">\n</head>\n<body>\n  <div class="app">\n    <h1>To-do</h1>\n    <form id="form"><input id="text" placeholder="Add a task" autocomplete="off"><button>Add</button></form>\n    <ul id="list"></ul>\n  </div>\n  <script src="script.js"></script>\n</body>\n</html>`,
      "style.css": `body { font-family: system-ui, sans-serif; background: #111; color: #eee; display: grid; place-items: start center; padding-top: 4rem; }\n.app { width: min(420px, 92vw); }\nform { display: flex; gap: .5rem; }\ninput { flex: 1; padding: .6rem; border-radius: .5rem; border: 1px solid #333; background: #1a1a1a; color: inherit; }\nbutton { padding: .6rem 1rem; border: 0; border-radius: .5rem; background: #76b900; font-weight: 600; }\nli { padding: .6rem 0; border-bottom: 1px solid #222; cursor: pointer; }\nli.done { text-decoration: line-through; color: #777; }\nul { list-style: none; padding: 0; }`,
      "script.js": `const list = document.getElementById("list");\ndocument.getElementById("form").addEventListener("submit", (e) => {\n  e.preventDefault();\n  const input = document.getElementById("text");\n  if (!input.value.trim()) return;\n  const li = document.createElement("li");\n  li.textContent = input.value;\n  li.onclick = () => li.classList.toggle("done");\n  list.appendChild(li);\n  input.value = "";\n});`,
    },
  },
  {
    id: "snake",
    name: "Snake game",
    files: {
      "index.html": `<!doctype html>\n<html>\n<head><meta charset="utf-8"><title>Snake</title><style>body{margin:0;display:grid;place-items:center;min-height:100vh;background:#000;color:#76b900;font-family:monospace}canvas{border:2px solid #76b900}</style></head>\n<body>\n  <div><p id="score">Score: 0 (arrow keys)</p><canvas id="c" width="320" height="320"></canvas></div>\n  <script src="game.js"></script>\n</body>\n</html>`,
      "game.js": `const c = document.getElementById("c"), x = c.getContext("2d"), S = 16;\nlet snake = [{ x: 10, y: 10 }], dir = { x: 1, y: 0 }, food = { x: 5, y: 5 }, score = 0;\naddEventListener("keydown", (e) => {\n  const d = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[e.key];\n  if (d && (d[0] !== -dir.x || d[1] !== -dir.y)) dir = { x: d[0], y: d[1] };\n});\nsetInterval(() => {\n  const h = { x: (snake[0].x + dir.x + 20) % 20, y: (snake[0].y + dir.y + 20) % 20 };\n  if (snake.some((s) => s.x === h.x && s.y === h.y)) { snake = [h]; score = 0; }\n  else snake.unshift(h);\n  if (h.x === food.x && h.y === food.y) { score++; food = { x: Math.random() * 20 | 0, y: Math.random() * 20 | 0 }; }\n  else snake.pop();\n  document.getElementById("score").textContent = "Score: " + score;\n  x.fillStyle = "#000"; x.fillRect(0, 0, 320, 320);\n  x.fillStyle = "#f55"; x.fillRect(food.x * S, food.y * S, S - 1, S - 1);\n  x.fillStyle = "#76b900"; snake.forEach((s) => x.fillRect(s.x * S, s.y * S, S - 1, S - 1));\n}, 110);`,
    },
  },
];

const TEXT_EXT = /\.(js|jsx|ts|tsx|mjs|json|md|txt|html|htm|css|scss|py|java|c|h|cpp|go|rs|sh|yml|yaml|xml|toml|sql|svg|csv)$/i;
const SKIP = /(^|\/)(node_modules|\.git|\.next|dist|build|__pycache__|\.venv|coverage)\//;

/** Reads a picked folder (text files only, with sensible limits) into a project. */
export async function importFolder(list: FileList | File[]): Promise<{ title: string; files: Files; skipped: number }> {
  const files: Files = {};
  let skipped = 0;
  let total = 0;
  let title = "Imported folder";
  for (const file of Array.from(list)) {
    const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
    const parts = rel.split("/");
    if (parts.length > 1) title = parts[0];
    const path = parts.length > 1 ? parts.slice(1).join("/") : rel;
    if (SKIP.test(path + "/") || SKIP.test(path) || !TEXT_EXT.test(path) || file.size > 300_000 || Object.keys(files).length >= 300 || total + file.size > 2_000_000) {
      skipped++;
      continue;
    }
    files[path] = await file.text();
    total += file.size;
  }
  return { title, files, skipped };
}

// The sidebar and the code screen talk through "code:open" (re-keys the screen when a session is opened or started)
// and "code:active" (which session is current, also set when a first prompt creates one).
export const useCodeOpen = () => useUserString("code:open");
export function openWorkspace(id: string | null) {
  setActiveWorkspace(id);
  setUserString("code:open", id ?? `new:${Date.now()}`);
}
