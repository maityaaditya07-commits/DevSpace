// Filesystem operations inside one approved root. Paths are checked by resolveIn; deletes go to a trash so they can be undone.
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { homeDir, type RootConfig } from "./config.ts";
import { FsError, isIgnored, isInside, isSensitive, resolveIn } from "./paths.ts";
import { MAX_MEDIA_BYTES, MAX_READ_BYTES, type Actor, type Encoding, type Entry, type FileData } from "./protocol.ts";

const MAX_LIST = 5000;
const MAX_SEARCH_FILE = 1_000_000;

const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const errno = (e: unknown) => (e as NodeJS.ErrnoException).code;

function guard(root: RootConfig, rel: string, actor: Actor) {
  if (actor === "agent" && rel && isSensitive(rel, root.deny)) {
    throw new FsError("sensitive", `${rel} looks like it holds credentials, so the agent may not access it. You can open it yourself.`, 403);
  }
}

// ---------------------------------------------------------------- encoding

export function decode(bytes: Uint8Array): { content: string | null; encoding: Encoding; bom: boolean; binary: boolean } {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return { content: new TextDecoder("utf-8").decode(bytes.subarray(3)), encoding: "utf8", bom: true, binary: false };
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { content: new TextDecoder("utf-16le").decode(bytes.subarray(2)), encoding: "utf16le", bom: true, binary: false };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { content: new TextDecoder("utf-16be").decode(bytes.subarray(2)), encoding: "utf16be", bom: true, binary: false };
  if (bytes.subarray(0, 8000).includes(0)) return { content: null, encoding: "utf8", bom: false, binary: true };
  try {
    return { content: new TextDecoder("utf-8", { fatal: true }).decode(bytes), encoding: "utf8", bom: false, binary: false };
  } catch {
    return { content: Buffer.from(bytes).toString("latin1"), encoding: "latin1", bom: false, binary: false }; // true ISO-8859-1, so it round-trips
  }
}

export function encode(content: string, encoding: Encoding, bom: boolean): Buffer {
  switch (encoding) {
    case "utf8":
      return Buffer.concat([bom ? Buffer.from([0xef, 0xbb, 0xbf]) : Buffer.alloc(0), Buffer.from(content, "utf8")]);
    case "utf16le":
      return Buffer.concat([bom ? Buffer.from([0xff, 0xfe]) : Buffer.alloc(0), Buffer.from(content, "utf16le")]);
    case "utf16be": {
      const le = Buffer.from(content, "utf16le");
      return Buffer.concat([bom ? Buffer.from([0xfe, 0xff]) : Buffer.alloc(0), le.swap16()]);
    }
    case "latin1":
      if (/[^\x00-\xff]/.test(content)) throw new FsError("encoding", "This file is Latin-1 and the new text has characters Latin-1 can't store. Save it as UTF-8 instead.");
      return Buffer.from(content, "latin1");
  }
}

// ---------------------------------------------------------------- reading

export async function list(root: RootConfig, dir: unknown, opts: { showIgnored?: boolean } = {}): Promise<Entry[]> {
  const r = await resolveIn(root.path, dir);
  if (!r.exists) throw new FsError("not_found", `${r.rel || "."} does not exist.`, 404);
  let names: string[];
  try {
    names = await fs.readdir(r.abs);
  } catch (e) {
    if (errno(e) === "ENOTDIR") throw new FsError("not_dir", `${r.rel} is a file.`);
    throw e;
  }
  const out: Entry[] = [];
  for (const name of names.sort((a, b) => a.localeCompare(b))) {
    if (out.length >= MAX_LIST) break;
    const rel = r.rel ? `${r.rel}/${name}` : name;
    if (!opts.showIgnored && isIgnored(name, root.ignore)) continue;
    const abs = path.join(r.abs, name);
    const st = await fs.lstat(abs).catch(() => null);
    if (!st) continue;
    if (st.isSymbolicLink()) {
      const target = await fs.realpath(abs).catch(() => null);
      const outside = !target || !isInside(root.path, target);
      const tst = !outside && target ? await fs.stat(target).catch(() => null) : null;
      out.push({ name, path: rel, kind: tst?.isDirectory() ? "dir" : "symlink", size: tst?.size ?? 0, mtime: st.mtimeMs, outside: outside || undefined });
    } else {
      out.push({ name, path: rel, kind: st.isDirectory() ? "dir" : "file", size: st.size, mtime: st.mtimeMs });
    }
  }
  return out.sort((a, b) => Number(b.kind === "dir") - Number(a.kind === "dir") || a.name.localeCompare(b.name));
}

export async function read(root: RootConfig, input: unknown, actor: Actor): Promise<FileData> {
  const r = await resolveIn(root.path, input);
  guard(root, r.rel, actor);
  if (!r.exists) throw new FsError("not_found", `${r.rel} does not exist.`, 404);
  const st = await fs.stat(r.abs);
  if (st.isDirectory()) throw new FsError("is_dir", `${r.rel} is a folder.`);
  if (st.size > MAX_READ_BYTES) throw new FsError("too_large", `${r.rel} is ${(st.size / 1e6).toFixed(1)} MB; files over ${MAX_READ_BYTES / 1e6} MB are not opened.`, 413);
  const bytes = await fs.readFile(r.abs);
  return { path: r.rel, ...decode(bytes), size: st.size, mtime: st.mtimeMs, hash: hash(bytes) };
}

/** The bytes of a picture, sound or video, for you to look at. Other files are refused, so this is no way around `read`. */
export async function media(root: RootConfig, input: unknown, types: Record<string, string>): Promise<{ bytes: Uint8Array<ArrayBuffer>; type: string }> {
  const r = await resolveIn(root.path, input);
  const type = types[path.extname(r.rel).slice(1).toLowerCase()];
  if (!type) throw new FsError("not_media", `${r.rel} is not a picture, sound or video.`, 415);
  if (!r.exists) throw new FsError("not_found", `${r.rel} does not exist.`, 404);
  const st = await fs.stat(r.abs);
  if (!st.isFile()) throw new FsError("is_dir", `${r.rel} is not a file.`);
  if (st.size > MAX_MEDIA_BYTES) throw new FsError("too_large", `${r.rel} is ${(st.size / 1e6).toFixed(0)} MB; files over ${MAX_MEDIA_BYTES / 1e6} MB are not previewed.`, 413);
  return { bytes: new Uint8Array(await fs.readFile(r.abs)), type };
}

async function* walk(root: RootConfig, start: string, budget: { files: number; until: number }): AsyncGenerator<{ rel: string; abs: string; size: number }> {
  const stack = [start];
  while (stack.length) {
    const rel = stack.pop()!;
    const abs = rel ? path.join(root.path, ...rel.split("/")) : root.path;
    const names = await fs.readdir(abs, { withFileTypes: true }).catch(() => []);
    for (const d of names.sort((a, b) => b.name.localeCompare(a.name))) {
      if (budget.files <= 0 || Date.now() > budget.until) return;
      if (isIgnored(d.name, root.ignore) || d.isSymbolicLink()) continue; // links are never walked: no loops, no escapes
      const child = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) stack.push(child);
      else if (d.isFile()) {
        budget.files--;
        const st = await fs.stat(path.join(abs, d.name)).catch(() => null);
        if (st) yield { rel: child, abs: path.join(abs, d.name), size: st.size };
      }
    }
  }
}

/** File paths under a folder, bounded, skipping ignored folders. For mentions and the agent's overview. */
export async function files(root: RootConfig, dir: unknown, max = MAX_LIST): Promise<{ paths: { path: string; size: number }[]; truncated: boolean }> {
  const r = await resolveIn(root.path, dir ?? "");
  const out: { path: string; size: number }[] = [];
  const budget = { files: Math.min(max, 50_000) + 1, until: Date.now() + 4000 };
  for await (const f of walk(root, r.rel, budget)) {
    if (out.length >= max) return { paths: out, truncated: true };
    out.push({ path: f.rel, size: f.size });
  }
  return { paths: out.sort((a, b) => a.path.localeCompare(b.path)), truncated: budget.files <= 0 || Date.now() > budget.until };
}

export async function search(root: RootConfig, pattern: string, dir: unknown, actor: Actor, max = 200, caseSensitive = false): Promise<{ hits: string[]; truncated: boolean }> {
  if (!pattern) throw new FsError("bad_request", "A search pattern is required.");
  const flags = caseSensitive ? "u" : "iu";
  let re: RegExp;
  try {
    re = new RegExp(pattern, flags);
  } catch {
    re = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags);
  }
  const r = await resolveIn(root.path, dir ?? "");
  const hits: string[] = [];
  const budget = { files: 20_000, until: Date.now() + 4000 };
  for await (const f of walk(root, r.rel, budget)) {
    if (f.size > MAX_SEARCH_FILE || (actor === "agent" && isSensitive(f.rel, root.deny))) continue;
    const { content } = decode(await fs.readFile(f.abs));
    if (content === null) continue;
    const lines = content.split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (re.test(lines[i])) {
        hits.push(`${f.rel}:${i + 1}: ${lines[i].trim().slice(0, 200)}`);
        if (hits.length >= max) return { hits, truncated: true };
      }
    }
  }
  return { hits, truncated: budget.files <= 0 || Date.now() > budget.until };
}

// ---------------------------------------------------------------- writing

export type WriteInput = { path: unknown; content: unknown; encoding?: Encoding; bom?: boolean; expectHash?: string | null; createDirs?: boolean };

/**
 * Writes a text file atomically (temp file + rename), keeping its encoding, BOM and permissions.
 * expectHash: the hash the client read; if the file changed on disk since, the write is refused (409).
 * expectHash null: the file must not exist yet.
 */
export async function write(root: RootConfig, input: WriteInput, actor: Actor): Promise<FileData> {
  const r = await resolveIn(root.path, input.path);
  if (!r.rel) throw new FsError("bad_path", "A file path is required.");
  guard(root, r.rel, actor);
  if (typeof input.content !== "string") throw new FsError("bad_request", "content must be text.");
  let target = r.abs;
  let mode: number | undefined;
  if (r.exists) {
    const lst = await fs.lstat(r.abs);
    if (lst.isSymbolicLink()) target = await fs.realpath(r.abs); // already checked to be inside the root
    const st = await fs.stat(target);
    if (st.isDirectory()) throw new FsError("is_dir", `${r.rel} is a folder.`);
    mode = st.mode & 0o777;
    if (input.expectHash === null) throw new FsError("exists", `${r.rel} already exists.`, 409);
    if (typeof input.expectHash === "string" && hash(await fs.readFile(target)) !== input.expectHash) {
      throw new FsError("conflict", `${r.rel} changed on disk since it was opened.`, 409);
    }
  } else {
    if (typeof input.expectHash === "string") throw new FsError("conflict", `${r.rel} was deleted on disk since it was opened.`, 409);
    const parent = path.dirname(r.abs);
    if (input.createDirs !== false) await fs.mkdir(parent, { recursive: true });
    else if (!(await fs.stat(parent).catch(() => null))?.isDirectory()) throw new FsError("not_found", `The folder for ${r.rel} does not exist.`, 404);
    await resolveIn(root.path, r.rel); // the folders just created must not have gone through a link
  }
  const bytes = encode(input.content, input.encoding ?? "utf8", input.bom ?? false);
  const tmp = path.join(path.dirname(target), `.${path.basename(target)}.devspace-${randomUUID().slice(0, 8)}.tmp`);
  try {
    await fs.writeFile(tmp, bytes, { mode: mode ?? 0o644 });
    await fs.rename(tmp, target);
  } catch (e) {
    await fs.rm(tmp, { force: true });
    throw e;
  }
  const st = await fs.stat(target);
  return { path: r.rel, content: input.content, binary: false, encoding: input.encoding ?? "utf8", bom: input.bom ?? false, size: st.size, mtime: st.mtimeMs, hash: hash(bytes) };
}

export async function mkdir(root: RootConfig, input: unknown) {
  const r = await resolveIn(root.path, input);
  if (!r.rel) throw new FsError("bad_path", "A folder path is required.");
  if (r.exists) throw new FsError("exists", `${r.rel} already exists.`, 409);
  await fs.mkdir(r.abs, { recursive: true });
  await resolveIn(root.path, r.rel);
  return { path: r.rel };
}

export async function rename(root: RootConfig, from: unknown, to: unknown, actor: Actor, overwrite = false) {
  const a = await resolveIn(root.path, from);
  const b = await resolveIn(root.path, to);
  if (!a.rel || !b.rel) throw new FsError("bad_path", "The workspace folder itself can't be renamed here.");
  guard(root, a.rel, actor);
  guard(root, b.rel, actor);
  if (!a.exists) throw new FsError("not_found", `${a.rel} does not exist.`, 404);
  if (b.exists && !overwrite) throw new FsError("exists", `${b.rel} already exists.`, 409);
  if (isInside(a.abs, b.abs) && a.abs !== b.abs) throw new FsError("bad_path", "A folder can't be moved into itself.");
  await fs.mkdir(path.dirname(b.abs), { recursive: true });
  await resolveIn(root.path, b.rel);
  await fs.rename(a.abs, b.abs);
  return { from: a.rel, to: b.rel };
}

// ---------------------------------------------------------------- copying (duplicate, copy and paste)

const COPY_MAX_ENTRIES = 20_000;
const COPY_MAX_BYTES = 500_000_000;

/** Counts what a copy would create, refusing very large trees before anything is written. */
async function measure(abs: string): Promise<{ entries: number; bytes: number }> {
  let entries = 0;
  let bytes = 0;
  const walk = async (p: string) => {
    const st = await fs.lstat(p);
    entries++;
    bytes += st.isFile() ? st.size : 0;
    if (entries > COPY_MAX_ENTRIES || bytes > COPY_MAX_BYTES) throw new FsError("too_large", "That is too much to copy here (over 20,000 items or 500 MB). Use the terminal.", 413);
    if (st.isDirectory()) for (const name of await fs.readdir(p)) await walk(path.join(p, name));
  };
  await walk(abs);
  return { entries, bytes };
}

/**
 * Copies a file or folder inside the workspace. Never overwrites; a folder can't be copied into itself. A path that is
 * (or passes through) a link to outside the folder is refused by resolveIn; links inside a copied folder are copied as
 * links (never followed), so a copy can't pull in anything from outside.
 */
export async function copy(root: RootConfig, from: unknown, to: unknown, actor: Actor) {
  const a = await resolveIn(root.path, from);
  const b = await resolveIn(root.path, to);
  if (!a.rel || !b.rel) throw new FsError("bad_path", "The workspace folder itself can't be copied here.");
  guard(root, a.rel, actor);
  guard(root, b.rel, actor);
  if (!a.exists) throw new FsError("not_found", `${a.rel} does not exist.`, 404);
  if (b.exists) throw new FsError("exists", `${b.rel} already exists.`, 409);
  if (isInside(a.abs, b.abs)) throw new FsError("bad_path", "A folder can't be copied into itself.");
  const size = await measure(a.abs);
  await fs.mkdir(path.dirname(b.abs), { recursive: true });
  await resolveIn(root.path, b.rel);
  await fs.cp(a.abs, b.abs, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true, preserveTimestamps: false });
  return { from: a.rel, to: b.rel, ...size };
}

// ---------------------------------------------------------------- deleting (to a recoverable trash)

const trashDir = () => path.join(homeDir(), "trash");
type TrashMeta = { id: string; rootId: string; rootPath: string; path: string; kind: "file" | "dir"; at: number };

export async function remove(root: RootConfig, input: unknown, actor: Actor, recursive = false): Promise<TrashMeta> {
  const r = await resolveIn(root.path, input);
  if (!r.rel) throw new FsError("forbidden", "The workspace folder itself can't be deleted here.", 403);
  guard(root, r.rel, actor);
  if (!r.exists) throw new FsError("not_found", `${r.rel} does not exist.`, 404);
  const st = await fs.lstat(r.abs);
  if (st.isDirectory() && !recursive && (await fs.readdir(r.abs)).length) throw new FsError("not_empty", `${r.rel} is a folder with files in it.`, 409);
  const id = `${Date.now()}-${randomUUID().slice(0, 8)}`;
  const dir = path.join(trashDir(), id);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const meta: TrashMeta = { id, rootId: root.id, rootPath: root.path, path: r.rel, kind: st.isDirectory() ? "dir" : "file", at: Date.now() };
  await move(r.abs, path.join(dir, "item"));
  await fs.writeFile(path.join(dir, "meta.json"), JSON.stringify(meta), { mode: 0o600 });
  return meta;
}

export async function restore(root: RootConfig, id: unknown): Promise<TrashMeta> {
  if (typeof id !== "string" || !/^\d+-[a-f0-9]{8}$/.test(id)) throw new FsError("bad_request", "Unknown trash item.");
  const dir = path.join(trashDir(), id);
  const meta = JSON.parse(await fs.readFile(path.join(dir, "meta.json"), "utf8").catch(() => { throw new FsError("not_found", "That item is no longer in the trash.", 404); })) as TrashMeta;
  if (meta.rootId !== root.id) throw new FsError("forbidden", "That item belongs to another workspace.", 403);
  const r = await resolveIn(root.path, meta.path);
  if (r.exists) throw new FsError("exists", `${meta.path} exists again; move it away before restoring.`, 409);
  await fs.mkdir(path.dirname(r.abs), { recursive: true });
  await move(path.join(dir, "item"), r.abs);
  await fs.rm(dir, { recursive: true, force: true });
  return meta;
}

async function move(from: string, to: string) {
  try {
    await fs.rename(from, to);
  } catch (e) {
    if (errno(e) !== "EXDEV") throw e; // trash on another disk: copy, then remove
    await fs.cp(from, to, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
    await fs.rm(from, { recursive: true, force: true });
  }
}
