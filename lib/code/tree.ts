// The Explorer's view of a project: lazy folder listing and file operations, for browser sessions and real folders.
import type { Entry } from "@/local/protocol";
import type { LocalClient } from "../local/client";
import { subscribeRoot } from "../local/watch";
import { inScope } from "./text";
import { readWorkspace, subscribeWorkspaces, updateWorkspace } from "../workspace";

export type TreeBackend = {
  list: (dir: string) => Promise<Entry[]>;
  createFile: (path: string) => Promise<void>;
  uploadFile: (path: string, content: string) => Promise<void>;
  mkdir: (path: string) => Promise<void>;
  rename: (from: string, to: string) => Promise<void>;
  /** Copies a file or folder; never overwrites. */
  copy: (from: string, to: string) => Promise<void>;
  /** Returns a token for undo, or null when it can't be undone. */
  remove: (path: string, isDir: boolean) => Promise<string | null>;
  restore: (token: string) => Promise<void>;
  /** onChange("") means "anything may have changed". */
  watch: (onChange: (path: string) => void, onStatus: (watching: boolean, note?: string) => void) => () => void;
};

export function localTree(client: LocalClient, root: string): TreeBackend {
  return {
    list: (dir) => client.list(root, dir),
    createFile: async (path) => void (await client.write(root, { path, content: "", expectHash: null })),
    uploadFile: async (path, content) => void (await client.write(root, { path, content, expectHash: null })),
    mkdir: async (path) => void (await client.mkdir(root, path)),
    rename: async (from, to) => void (await client.rename(root, from, to)),
    copy: async (from, to) => void (await client.copy(root, from, to)),
    remove: async (path, isDir) => (await client.remove(root, path, isDir)).trashId,
    restore: async (token) => void (await client.restore(root, token)),
    watch: (onChange, onStatus) =>
      subscribeRoot(client, root, (e) => onChange(e.path), (s) => onStatus(s.connected && s.watching, !s.connected ? "Not receiving live changes." : s.watching ? undefined : "Re-checking for changes every few seconds.")),
  };
}

/** The same tree without the files the project hides (files.exclude). */
export function withoutHidden(tree: TreeBackend, globs: string[]): TreeBackend {
  if (!globs.length) return tree;
  const all = globs.join(",");
  return { ...tree, list: async (dir) => (await tree.list(dir)).filter((e) => inScope(e.path, "", all)) };
}

const trash = new Map<string, Record<string, string>>();

export function memoryTree(id: string): TreeBackend {
  const files = () => readWorkspace(id)?.files ?? {};
  const under = (p: string, dir: string) => p === dir || p.startsWith(dir + "/");
  return {
    async list(dir) {
      const prefix = dir ? dir + "/" : "";
      const seen = new Map<string, Entry>();
      for (const [p, content] of Object.entries(files())) {
        if (!p.startsWith(prefix)) continue;
        const [name, ...rest] = p.slice(prefix.length).split("/");
        const path = prefix + name;
        if (rest.length) seen.set(path, { name, path, kind: "dir", size: 0, mtime: 0 });
        else if (!seen.has(path)) seen.set(path, { name, path, kind: "file", size: content.length, mtime: 0 });
      }
      return [...seen.values()].sort((a, b) => Number(b.kind === "dir") - Number(a.kind === "dir") || a.name.localeCompare(b.name));
    },
    async createFile(path) {
      if (files()[path] !== undefined) throw new Error(`${path} already exists.`);
      updateWorkspace(id, (w) => ({ ...w, files: { ...w.files, [path]: "" } }));
    },
    async uploadFile(path, content) {
      if (files()[path] !== undefined) throw new Error(`${path} already exists.`);
      updateWorkspace(id, (w) => ({ ...w, files: { ...w.files, [path]: content } }));
    },
    async mkdir(path) {
      if (Object.keys(files()).some((p) => under(p, path))) throw new Error(`${path} already exists.`);
      updateWorkspace(id, (w) => ({ ...w, files: { ...w.files, [`${path}/.gitkeep`]: "" } })); // browser sessions only store files
    },
    async rename(from, to) {
      const all = files();
      if (Object.keys(all).some((p) => under(p, to))) throw new Error(`${to} already exists.`);
      if (under(to, from)) throw new Error("A folder can't be moved into itself.");
      updateWorkspace(id, (w) => ({ ...w, files: Object.fromEntries(Object.entries(w.files).map(([p, c]) => [under(p, from) ? to + p.slice(from.length) : p, c])) }));
    },
    async copy(from, to) {
      const all = files();
      if (Object.keys(all).some((p) => under(p, to))) throw new Error(`${to} already exists.`);
      if (under(to, from)) throw new Error("A folder can't be copied into itself.");
      const copied = Object.entries(all).filter(([p]) => under(p, from)).map(([p, c]) => [to + p.slice(from.length), c] as const);
      if (!copied.length) throw new Error(`${from} does not exist.`);
      updateWorkspace(id, (w) => ({ ...w, files: { ...w.files, ...Object.fromEntries(copied) } }));
    },
    async remove(path) {
      const removed = Object.fromEntries(Object.entries(files()).filter(([p]) => under(p, path)));
      updateWorkspace(id, (w) => ({ ...w, files: Object.fromEntries(Object.entries(w.files).filter(([p]) => !under(p, path))) }));
      const token = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      trash.set(token, removed);
      return token;
    },
    async restore(token) {
      const removed = trash.get(token);
      if (!removed) throw new Error("Nothing to restore.");
      updateWorkspace(id, (w) => ({ ...w, files: { ...removed, ...w.files } }));
      trash.delete(token);
    },
    watch(onChange, onStatus) {
      onStatus(true);
      let last = files();
      return subscribeWorkspaces(() => {
        const next = files();
        if (next !== last) {
          last = next;
          onChange("");
        }
      });
    },
  };
}

// ---------------------------------------------------------------- naming and moving (pure, tested)

const dirOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
const baseOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);

/** A free name for a copy in a folder: "a.js" -> "a copy.js", then "a copy 2.js" (VS Code's style). Folders: "src copy". */
export function copyName(name: string, taken: Set<string>, isDir = false): string {
  if (!taken.has(name)) return name;
  const dot = isDir ? -1 : name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  const base = stem.replace(/ copy( \d+)?$/, "");
  for (let n = 1; n < 1000; n++) {
    const candidate = `${base} copy${n === 1 ? "" : ` ${n}`}${ext}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base} copy ${Date.now()}${ext}`;
}

/** Where moving `from` into folder `dir` ends up, or why it can't: into itself, or where it already is. */
export function moveTarget(from: string, dir: string): { to: string } | { error: string } | { same: true } {
  if (dir === from || dir.startsWith(`${from}/`)) return { error: "A folder can't be moved into itself." };
  if (dirOf(from) === dir) return { same: true };
  return { to: join(dir, baseOf(from)) };
}

/** Where a copy of `from` pasted into `dir` goes, given the names already in that folder. */
export function pasteTarget(from: string, dir: string, namesInDir: string[], isDir: boolean): string {
  return join(dir, copyName(baseOf(from), new Set(namesInDir), isDir));
}
