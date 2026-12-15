// What the Code agent's tools see as "the project": browser sessions keep files in memory; local sessions read the
// real folder through the local service. The engine and tools work the same over both.
import type { Change } from "../agent";
import type { Files } from "../files";
import { LocalError, type LocalClient } from "../local/client";
import { extraKey, splitKey, type Folder } from "./folders";

export type CodeFs = {
  kind: "browser" | "local";
  /** Files under a folder, bounded. */
  list: (dir: string) => Promise<{ paths: { path: string; size: number }[]; truncated: boolean }>;
  /** A text file, or undefined when it does not exist. Throws for files that can't be read as text. */
  read: (path: string) => Promise<string | undefined>;
  exists: (path: string) => Promise<boolean>;
  search: (pattern: string, dir: string) => Promise<{ hits: string[]; truncated: boolean }>;
};

const under = (dir: string, p: string) => !dir || p === dir || p.startsWith(dir.replace(/\/+$/, "") + "/");

export function memoryFs(files: () => Files): CodeFs {
  return {
    kind: "browser",
    list: async (dir) => ({ paths: Object.keys(files()).filter((p) => under(dir, p)).sort().map((path) => ({ path, size: files()[path].length })), truncated: false }),
    read: async (path) => files()[path],
    exists: async (path) => files()[path] !== undefined,
    async search(pattern, dir) {
      let re: RegExp;
      try {
        re = new RegExp(pattern, "i");
      } catch {
        re = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
      }
      const hits: string[] = [];
      for (const [path, content] of Object.entries(files())) {
        if (!under(dir, path)) continue;
        content.split("\n").forEach((line, i) => {
          if (hits.length < 200 && re.test(line)) hits.push(`${path}:${i + 1}: ${line.trim().slice(0, 200)}`);
        });
      }
      return { hits, truncated: hits.length >= 200 };
    },
  };
}

export function localFs(client: LocalClient, root: string): CodeFs {
  return {
    kind: "local",
    list: (dir) => client.files(root, dir, 2000),
    async read(path) {
      try {
        const f = await client.read(root, path);
        if (f.binary) throw new LocalError("binary", `${path} is a binary file.`);
        return f.content ?? "";
      } catch (e) {
        if (e instanceof LocalError && e.status === 404) return undefined;
        throw e;
      }
    },
    async exists(path) {
      try {
        await client.read(root, path);
        return true;
      } catch (e) {
        return !(e instanceof LocalError && e.status === 404); // binary, large or private files still exist
      }
    },
    search: (pattern, dir) => client.search(root, pattern, dir),
  };
}

/** Writes one change to the real folder, only if the file is still what the agent last saw. */
export async function applyLocal(client: LocalClient, root: string, change: Change, approval?: string): Promise<void> {
  let current: { content: string | null; hash: string; encoding: "utf8" | "utf16le" | "utf16be" | "latin1"; bom: boolean } | null = null;
  try {
    current = await client.read(root, change.path);
  } catch (e) {
    if (!(e instanceof LocalError && e.status === 404)) throw e;
  }
  if (change.before !== undefined && (current?.content ?? null) !== change.before) {
    throw new LocalError("conflict", `${change.path} changed on disk after the agent read it, so the change was not applied.`, 409);
  }
  if (change.content === null) {
    if (current) await client.remove(root, change.path, false, approval);
    return;
  }
  await client.write(root, { path: change.path, content: change.content, encoding: current?.encoding, bom: current?.bom, expectHash: current ? current.hash : null, approval });
}

function resolveMulti(primary: string, extras: Folder[], key: string): { rootId: string; rel: string } {
  const k = splitKey(key);
  if (k) {
    const f = extras.find((e) => e.name === k.name);
    if (!f) throw new LocalError("not_found", `The folder "${k.name}" is no longer in this workspace.`, 404);
    return { rootId: f.rootId, rel: k.rel };
  }
  for (const f of extras) {
    if (key === f.name) return { rootId: f.rootId, rel: "" };
    if (key.startsWith(`${f.name}/`)) return { rootId: f.rootId, rel: key.slice(f.name.length + 1) };
  }
  return { rootId: primary, rel: key };
}

/** Multi-root CodeFs: routes reads, listings and searches across the primary folder and any extra folders. */
export function multiCodeFs(client: LocalClient, primary: string, extras: Folder[]): CodeFs {
  if (!extras.length) return localFs(client, primary);
  return {
    kind: "local",
    async list(dir) {
      if (dir) {
        const { rootId, rel } = resolveMulti(primary, extras, dir);
        const r = await client.files(rootId, rel, 2000);
        const f = extras.find((e) => e.rootId === rootId);
        return f ? { paths: r.paths.map((p) => ({ ...p, path: extraKey(f.name, p.path) })), truncated: r.truncated } : r;
      }
      const all = await Promise.all([
        client.files(primary, "", 2000).then((r) => ({ name: null as string | null, ...r })),
        ...extras.map((f) => client.files(f.rootId, "", 2000).then((r) => ({ name: f.name, ...r }))),
      ]);
      const paths = all.flatMap((r) => r.paths.map((p) => ({ ...p, path: r.name ? extraKey(r.name, p.path) : p.path })));
      return { paths: paths.slice(0, 2000), truncated: paths.length > 2000 || all.some((r) => r.truncated) };
    },
    async read(path) {
      const { rootId, rel } = resolveMulti(primary, extras, path);
      return localFs(client, rootId).read(rel);
    },
    async exists(path) {
      const { rootId, rel } = resolveMulti(primary, extras, path);
      return localFs(client, rootId).exists(rel);
    },
    async search(pattern, dir) {
      if (dir) {
        const { rootId, rel } = resolveMulti(primary, extras, dir);
        const r = await client.search(rootId, pattern, rel);
        const f = extras.find((e) => e.rootId === rootId);
        return f ? { hits: r.hits.map((h) => extraKey(f.name, h)), truncated: r.truncated } : r;
      }
      const all = await Promise.all([
        client.search(primary, pattern, "").then((r) => ({ name: null as string | null, ...r })),
        ...extras.map((f) => client.search(f.rootId, pattern, "").then((r) => ({ name: f.name, ...r }))),
      ]);
      const hits = all.flatMap((r) => (r.name ? r.hits.map((h) => extraKey(r.name!, h)) : r.hits));
      return { hits: hits.slice(0, 200), truncated: hits.length > 200 || all.some((r) => r.truncated) };
    },
  };
}

/** Multi-root applyLocal: writes a change to the primary or matching extra folder. */
export async function applyMultiLocal(client: LocalClient, primary: string, extras: Folder[], change: Change, approval?: string): Promise<void> {
  const { rootId, rel } = resolveMulti(primary, extras, change.path);
  return applyLocal(client, rootId, { ...change, path: rel }, approval);
}

/** The project as one reply sees it: the folder plus changes proposed earlier in the same reply. */
export function overlayFs(base: CodeFs, changes: Map<string, Change>): CodeFs {
  return {
    kind: base.kind,
    async list(dir) {
      const r = await base.list(dir);
      const paths = new Map(r.paths.map((p) => [p.path, p]));
      for (const c of changes.values()) {
        if (!under(dir, c.path)) continue;
        if (c.content === null) paths.delete(c.path);
        else paths.set(c.path, { path: c.path, size: c.content.length });
      }
      return { paths: [...paths.values()].sort((a, b) => a.path.localeCompare(b.path)), truncated: r.truncated };
    },
    read: async (path) => (changes.has(path) ? (changes.get(path)!.content ?? undefined) : base.read(path)),
    exists: async (path) => (changes.has(path) ? changes.get(path)!.content !== null : base.exists(path)),
    search: (pattern, dir) => base.search(pattern, dir),
  };
}

const INSTRUCTION_FILES = ["DEV.md", "AGENTS.md", "CLAUDE.md"];

/** A bounded overview of a real folder for the model: its file list and instruction file, never the whole tree. */
export async function projectOverview(fs: CodeFs): Promise<{ context: string; instructions?: string }> {
  const { paths, truncated } = await fs.list("");
  const shown = paths.slice(0, 300).map((p) => p.path);
  let instructions: string | undefined;
  for (const name of INSTRUCTION_FILES) {
    const text = await fs.read(name).catch(() => undefined);
    if (text) {
      instructions = text.slice(0, 8000);
      break;
    }
  }
  const more = truncated || paths.length > shown.length ? `\n(${paths.length > shown.length ? paths.length - shown.length : "more"} more files not listed; use list_files with dir, or search)` : "";
  return {
    context: `Project files (contents not included; read what you need with read_file and search):\n${shown.join("\n") || "(empty)"}${more}`,
    instructions,
  };
}
