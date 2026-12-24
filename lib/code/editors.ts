// Open editors: tabs, saved baselines, dirty state, saving and external changes. No React and no DOM: the editor
// state type is generic (CodeMirror's EditorState in the app, plain text in tests).
// The rule: a save never overwrites a change made elsewhere (the agent, another editor), and an external change never
// overwrites unsaved edits. Either case becomes a visible conflict the user resolves.
import { userEdited } from "./history";
import type { Encoding } from "@/local/protocol";
import { LocalError, type LocalClient } from "../local/client";
import { subscribeRoot } from "../local/watch";
import { readWorkspace, subscribeWorkspaces, updateWorkspace } from "../workspace";
import type { EditorsSession, SavedTab } from "./session";
import { isSensitive } from "@/local/secrets";
import { detectLanguage, textHash, type LanguageId } from "./text";

export type Loaded = { content: string | null; version: string; binary?: boolean; encoding?: Encoding; bom?: boolean };
export class Conflict extends Error {}
export class NotFound extends Error {}

export type FileBackend = {
  kind: "browser" | "local";
  read: (path: string) => Promise<Loaded>;
  /** base null: the file must not exist yet. Throws Conflict when the file changed since `base` was read. */
  write: (path: string, content: string, base: Loaded | null) => Promise<Loaded>;
  subscribe: (fn: (path: string, type: "change" | "delete") => void) => () => void;
};

export type StateAdapter<S> = {
  create: (path: string, content: string) => S;
  text: (s: S) => string;
  /** Same text as `content`, cheaply. */
  equals: (s: S, content: string) => boolean;
  /** New content, keeping undo history where possible. */
  replace: (s: S, content: string) => S;
};

export type TabInfo = {
  path: string;
  language: LanguageId;
  dirty: boolean;
  conflict: boolean; // changed on disk while there were unsaved edits (or a save was refused)
  deleted: boolean; // deleted on disk; saving recreates it
  binary: boolean;
  loading: boolean;
  saving: boolean;
  pinned?: boolean; // kept at the front, and left open by "close others", "close saved" and "close all"
  error?: string;
};

export type Snapshot = { tabs: TabInfo[]; active: string | null; version: number };

export class Editors<S> {
  private backend: FileBackend;
  private adapter: StateAdapter<S>;
  private tabs: TabInfo[] = [];
  private active: string | null = null;
  private states = new Map<string, S>();
  private saved = new Map<string, Loaded>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private listeners = new Set<() => void>();
  private snap: Snapshot = { tabs: [], active: null, version: 0 };
  private off: () => void = () => {};
  readonly scroll = new Map<string, { top: number; left: number }>();
  private closed: string[] = []; // recently closed files, latest last
  private held = new Map<string, NonNullable<SavedTab["draft"]>>(); // restored unsaved text whose file can't be read yet
  /** Called after anything worth remembering changed: tabs, pins or text. */
  onChange: () => void = () => {};
  private autoSaveMs = 0; // 0: off (as in VS Code); otherwise save this long after typing stops
  reveal: { path: string; line: number; column?: number; seq: number } | null = null;

  constructor(backend: FileBackend, adapter: StateAdapter<S>) {
    this.backend = backend;
    this.adapter = adapter;
  }

  setAutoSave(ms: number) {
    this.autoSaveMs = ms;
  }

  /** Starts following outside changes. Returns the stop function (for a React effect). */
  start() {
    this.off();
    this.off = this.backend.subscribe((path, type) => void this.external(path, type));
    return () => this.dispose();
  }

  dispose() {
    this.off();
    this.off = () => {};
    this.timers.forEach(clearTimeout);
  }

  // ------------------------------------------------------------ React binding

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  snapshot = () => this.snap;
  private emit() {
    this.snap = { tabs: this.tabs.map((t) => ({ ...t })), active: this.active, version: this.snap.version + 1 };
    this.listeners.forEach((fn) => fn());
    this.onChange();
  }
  private patch(path: string, change: Partial<TabInfo>) {
    this.tabs = this.tabs.map((t) => (t.path === path ? { ...t, ...change } : t));
    this.emit();
  }

  // ------------------------------------------------------------ reading

  get kind() {
    return this.backend.kind;
  }
  state = (path: string) => this.states.get(path);
  /** The open file's text exactly as it would be saved (its line endings included). */
  text = (path: string) => {
    const s = this.states.get(path);
    return s === undefined ? null : this.adapter.text(s);
  };
  tab = (path: string) => this.tabs.find((t) => t.path === path);
  activePath = () => this.active;
  dirtyPaths = () => this.tabs.filter((t) => t.dirty).map((t) => t.path);
  savedText = (path: string) => this.saved.get(path)?.content ?? null;
  encodingOf = (path: string) => this.saved.get(path);

  // ------------------------------------------------------------ tabs

  /** `quiet`: another group shows it, so the first group keeps its own active tab. */
  async open(path: string, at?: { line: number; column?: number }, quiet = false) {
    if (at) this.reveal = { path, ...at, seq: (this.reveal?.seq ?? 0) + 1 };
    if (this.tabs.some((t) => t.path === path)) {
      if (!quiet) this.active = path;
      this.emit();
      return;
    }
    this.tabs = [...this.tabs, this.blank(path)];
    if (!quiet || !this.active) this.active = path;
    this.emit();
    await this.load(path);
  }

  private blank = (path: string): TabInfo => ({ path, language: detectLanguage(path), dirty: false, conflict: false, deleted: false, binary: false, loading: true, saving: false });

  private async load(path: string) {
    try {
      const f = await this.backend.read(path);
      if (!this.tab(path)) return; // closed while loading
      this.saved.set(path, f);
      if (f.content !== null) this.states.set(path, this.adapter.create(path, f.content));
      this.patch(path, { loading: false, binary: !!f.binary, language: detectLanguage(path, f.content?.slice(0, 200).split("\n")[0]) });
    } catch (e) {
      this.patch(path, { loading: false, error: e instanceof NotFound ? `${path} does not exist.` : (e as Error).message });
      return e instanceof NotFound ? "missing" : "error";
    }
    this.applyDraft(path);
  }

  // ------------------------------------------------------------ remembering what was open

  /** The open tabs, pins and unsaved text, to bring back later. Credential files keep their tab but never their text. */
  session(): EditorsSession {
    return {
      active: this.active,
      tabs: this.tabs.map((t): SavedTab => {
        const state = this.states.get(t.path);
        const draft = t.dirty && state && !isSensitive(t.path) ? { text: this.adapter.text(state), base: t.deleted ? null : (this.saved.get(t.path)?.version ?? null) } : this.held.get(t.path);
        return { path: t.path, ...(t.pinned ? { pinned: true } : {}), ...(draft ? { draft } : {}) };
      }),
    };
  }

  /** Reopens a remembered session. Files opened meanwhile stay open and active. */
  async restore(s: EditorsSession) {
    const before = this.active;
    const back = s.tabs.filter((t) => !this.tab(t.path));
    if (!back.length) return;
    for (const t of back) if (t.draft) this.held.set(t.path, t.draft);
    this.tabs = [...back.map((t) => ({ ...this.blank(t.path), pinned: t.pinned })), ...this.tabs].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
    this.active = before ?? (s.active && this.tab(s.active) ? s.active : this.tabs[0].path);
    this.emit();
    await Promise.all(back.map(async ({ path }) => {
      if ((await this.load(path)) !== "missing") return;
      const draft = this.held.get(path);
      if (!draft) return this.close(path, true); // deleted meanwhile, nothing to lose
      this.held.delete(path);
      this.states.set(path, this.adapter.create(path, draft.text));
      this.saved.set(path, { content: null, version: "" });
      this.patch(path, { error: undefined, deleted: true, dirty: true });
    }));
  }

  /** Puts restored unsaved text into a file that has just been read; if the file changed meanwhile, that is a conflict. */
  private applyDraft(path: string) {
    const draft = this.held.get(path);
    const state = this.states.get(path);
    const saved = this.saved.get(path);
    if (!draft || !state || !saved) return;
    this.held.delete(path);
    if (this.adapter.equals(state, draft.text)) return;
    this.states.set(path, this.adapter.replace(state, draft.text));
    this.patch(path, { dirty: true, conflict: draft.base !== saved.version });
  }

  /** Pinned tabs sit at the front. */
  pin(path: string, on: boolean) {
    this.tabs = this.tabs.map((t) => (t.path === path ? { ...t, pinned: on } : t)).sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
    this.emit();
  }

  /** Opens the file closed last again. */
  async reopen() {
    const path = this.closed.pop();
    if (path) await this.open(path);
  }

  activate(path: string) {
    if (!this.tab(path)) return;
    this.active = path;
    this.emit();
  }

  /** Next or previous tab, wrapping around. */
  cycle(step: 1 | -1) {
    if (!this.tabs.length) return;
    const i = this.tabs.findIndex((t) => t.path === this.active);
    this.activate(this.tabs[(i + step + this.tabs.length) % this.tabs.length].path);
  }

  /** "dirty" when it has unsaved changes and force is off: the caller asks the user first. */
  close(path: string, force = false): "closed" | "dirty" {
    const tab = this.tab(path);
    if (!tab) return "closed";
    if (tab.dirty && !force) return "dirty";
    const i = this.tabs.indexOf(tab);
    this.tabs = this.tabs.filter((t) => t !== tab);
    this.states.delete(path);
    this.saved.delete(path);
    this.scroll.delete(path);
    this.held.delete(path);
    if (!tab.deleted && !tab.error) this.closed = [...this.closed.filter((p) => p !== path), path].slice(-20);
    clearTimeout(this.timers.get(path));
    if (this.active === path) this.active = this.tabs[Math.min(i, this.tabs.length - 1)]?.path ?? null;
    this.emit();
    return "closed";
  }

  closeSaved() {
    for (const t of [...this.tabs]) if (!t.dirty && !t.pinned) this.close(t.path);
  }

  // ------------------------------------------------------------ editing and saving

  /** Cursor or scroll moved without an edit: keep the state (selection survives tab switches), no dirty check. */
  remember(path: string, state: S) {
    if (this.states.has(path)) this.states.set(path, state);
  }

  /** The editor reports every document change here. */
  update(path: string, state: S) {
    const saved = this.saved.get(path);
    this.states.set(path, state);
    const tab = this.tab(path);
    if (!tab || !saved) return;
    const dirty = tab.deleted || saved.content === null || !this.adapter.equals(state, saved.content);
    if (dirty !== tab.dirty) this.patch(path, { dirty });
    else this.onChange();
    clearTimeout(this.timers.get(path));
    if (dirty && this.autoSaveMs && !tab.conflict) this.timers.set(path, setTimeout(() => void this.save(path), this.autoSaveMs));
  }

  async save(path: string): Promise<"saved" | "conflict" | "error" | "skipped"> {
    const tab = this.tab(path);
    const state = this.states.get(path);
    if (!tab || !state || tab.saving || tab.binary) return "skipped";
    if (!tab.dirty && !tab.deleted) return "saved";
    const text = this.adapter.text(state);
    this.patch(path, { saving: true, error: undefined });
    try {
      const f = await this.backend.write(path, text, tab.deleted ? null : this.saved.get(path)!);
      this.saved.set(path, { ...this.saved.get(path), ...f, content: text });
      const now = this.states.get(path);
      this.patch(path, { saving: false, conflict: false, deleted: false, dirty: now ? !this.adapter.equals(now, text) : false });
      return "saved";
    } catch (e) {
      if (e instanceof Conflict) {
        this.patch(path, { saving: false, conflict: true });
        return "conflict";
      }
      this.patch(path, { saving: false, error: (e as Error).message });
      return "error";
    }
  }

  async saveAll(): Promise<string[]> {
    const failed: string[] = [];
    for (const t of this.tabs.filter((x) => x.dirty || x.deleted)) if ((await this.save(t.path)) !== "saved") failed.push(t.path);
    return failed;
  }

  /** Conflict resolution: take the version on disk (your edits stay in undo history). */
  async reload(path: string) {
    try {
      const f = await this.backend.read(path);
      this.saved.set(path, f);
      const s = this.states.get(path);
      if (f.content !== null) this.states.set(path, s ? this.adapter.replace(s, f.content) : this.adapter.create(path, f.content));
      this.patch(path, { dirty: false, conflict: false, deleted: false, binary: !!f.binary, error: undefined });
      this.bump();
    } catch (e) {
      if (e instanceof NotFound) this.patch(path, { deleted: true, conflict: false, dirty: true });
      else this.patch(path, { error: (e as Error).message });
    }
  }

  /** Conflict resolution: keep your version, replacing what is on disk now. */
  async overwrite(path: string) {
    try {
      const f = await this.backend.read(path);
      this.saved.set(path, { ...f });
      this.patch(path, { conflict: false, deleted: false, dirty: true });
    } catch (e) {
      if (!(e instanceof NotFound)) return this.patch(path, { error: (e as Error).message });
      this.patch(path, { conflict: false, deleted: true, dirty: true });
    }
    await this.save(path);
  }

  /** Replace the whole document (formatting). Undoable. */
  setText(path: string, content: string) {
    const s = this.states.get(path);
    if (!s) return;
    this.update(path, this.adapter.replace(s, content));
    this.bump();
  }

  // ------------------------------------------------------------ outside changes

  /** A file changed or disappeared outside this editor: by the agent, a tool, another program. */
  async external(path: string, type: "change" | "delete") {
    const affected = this.tabs.filter((t) => t.path === path || t.path.startsWith(path + "/"));
    for (const tab of affected) {
      if (tab.saving || tab.loading) continue;
      let disk: Loaded | null = null;
      try {
        disk = type === "delete" && tab.path !== path ? null : await this.backend.read(tab.path);
      } catch (e) {
        if (!(e instanceof NotFound)) continue;
      }
      const saved = this.saved.get(tab.path);
      const current = this.tab(tab.path);
      if (!current || !saved) continue;
      if (!disk) {
        if (!current.deleted) this.patch(tab.path, { deleted: true, dirty: true });
        continue;
      }
      if (disk.version === saved.version && !current.deleted) continue; // our own save, or no real change
      const state = this.states.get(tab.path);
      if (state && disk.content !== null && this.adapter.equals(state, disk.content)) {
        this.saved.set(tab.path, disk); // disk now matches the editor
        this.patch(tab.path, { dirty: false, conflict: false, deleted: false });
      } else if (!current.dirty) await this.reload(tab.path); // nothing unsaved: follow the disk
      else this.patch(tab.path, { conflict: true, deleted: false }); // unsaved edits and a different disk version: ask
    }
  }

  /** Checks open files against the disk (when change events are not available). */
  async recheck() {
    for (const t of this.tabs) {
      if (t.error && !this.saved.has(t.path)) { // couldn't be read before (the service was off): try again
        const f = await this.backend.read(t.path).catch(() => null);
        if (f) {
          this.patch(t.path, { error: undefined });
          await this.load(t.path);
        }
      } else await this.external(t.path, "change");
    }
  }

  /** The Explorer renamed a file or folder. */
  renamed(from: string, to: string) {
    const move = (p: string) => (p === from ? to : p.startsWith(from + "/") ? to + p.slice(from.length) : p);
    for (const map of [this.states, this.saved, this.scroll, this.held] as Map<string, unknown>[]) {
      for (const [k, v] of [...map]) {
        if (move(k) !== k) {
          map.delete(k);
          map.set(move(k), v);
        }
      }
    }
    this.tabs = this.tabs.map((t) => (move(t.path) === t.path ? t : { ...t, path: move(t.path), language: detectLanguage(move(t.path)) }));
    if (this.active) this.active = move(this.active);
    this.emit();
  }

  /** The Explorer deleted a file or folder: saved tabs close, tabs with unsaved edits stay (marked deleted). */
  removed(path: string) {
    for (const t of this.tabs.filter((x) => x.path === path || x.path.startsWith(path + "/"))) {
      if (t.dirty) this.patch(t.path, { deleted: true });
      else this.close(t.path, true);
    }
  }

  /** Tells the view a state was replaced from outside (reload, format): it shows model.state(path) when it differs. */
  private bump() {
    this.emit();
  }
}

// ---------------------------------------------------------------- backends

/** Browser sessions: files live in the workspace record. */
export function memoryBackend(id: string): FileBackend {
  const files = () => readWorkspace(id)?.files ?? {};
  return {
    kind: "browser",
    async read(path) {
      const content = files()[path];
      if (content === undefined) throw new NotFound(path);
      return { content, version: textHash(content) };
    },
    async write(path, content, base) {
      const current = files()[path];
      if (base === null ? current !== undefined : current !== undefined && textHash(current) !== base.version) throw new Conflict(path);
      updateWorkspace(id, (w) => userEdited({ ...w, files: { ...w.files, [path]: content } }, [path], Date.now(), "saved"));
      return { content, version: textHash(content) };
    },
    subscribe(fn) {
      let last = files();
      return subscribeWorkspaces(() => {
        const next = files();
        if (next === last) return;
        for (const p of new Set([...Object.keys(last), ...Object.keys(next)])) {
          if (last[p] !== next[p]) fn(p, next[p] === undefined ? "delete" : "change");
        }
        last = next;
      });
    },
  };
}

/** Real folders, through the local service: conflicts are detected there by content hash. */
export function localBackend(client: LocalClient, root: string): FileBackend {
  const toLoaded = (f: { content: string | null; hash: string; binary: boolean; encoding: Encoding; bom: boolean }): Loaded => ({ content: f.content, version: f.hash, binary: f.binary, encoding: f.encoding, bom: f.bom });
  return {
    kind: "local",
    async read(path) {
      try {
        return toLoaded(await client.read(root, path));
      } catch (e) {
        if (e instanceof LocalError && e.status === 404) throw new NotFound(path);
        throw e;
      }
    },
    async write(path, content, base) {
      try {
        const f = await client.write(root, { path, content, encoding: base?.encoding, bom: base?.bom, expectHash: base ? base.version : null });
        return { ...toLoaded(f), content };
      } catch (e) {
        if (e instanceof LocalError && (e.code === "conflict" || e.code === "exists")) throw new Conflict(path);
        throw e;
      }
    },
    subscribe: (fn) => subscribeRoot(client, root, (e) => fn(e.path, e.type)),
  };
}
