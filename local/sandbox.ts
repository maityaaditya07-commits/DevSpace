// Sandboxes: a disposable copy of an approved folder where the agent may experiment freely. Changes stay in the
// copy until the user applies them; applying never overwrites a file that changed in the original since the copy.
// On macOS, processes in a sandbox are also confined by the system sandbox (sandbox-exec): they can only write
// inside the copy and temporary folders. Where that is not available, the sandbox is a copy only, and says so.
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { homeDir, newRoot, type RootConfig } from "./config.ts";
import { FsError, isIgnored, isInside } from "./paths.ts";

type Manifest = { source: string; created: number; files: Record<string, string> }; // path -> sha256 at copy time

const MAX_FILES = 50_000;
const MAX_BYTES = 2_000_000_000;
const sandboxesDir = () => path.join(homeDir(), "sandboxes");
const manifestFile = (sandbox: RootConfig) => path.join(sandboxesDir(), `${path.basename(sandbox.path)}.json`);
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

async function* walk(root: string, ignore: string[], rel = ""): AsyncGenerator<string> {
  const entries = await fs.readdir(path.join(root, rel), { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    const child = rel ? `${rel}/${e.name}` : e.name;
    if (isIgnored(e.name, ignore) || e.isSymbolicLink()) continue;
    if (e.isDirectory()) yield* walk(root, ignore, child);
    else if (e.isFile()) yield child;
  }
}

/** Copies the folder (without ignored folders such as node_modules and .git) and records what each file was. */
export async function createSandbox(source: RootConfig): Promise<RootConfig> {
  if (source.sandboxOf) throw new FsError("bad_request", "This is already a sandbox.");
  const dir = path.join(sandboxesDir(), `${source.id.slice(0, 8)}-${randomUUID().slice(0, 8)}`);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const files: Record<string, string> = {};
  let count = 0;
  let bytes = 0;
  for await (const rel of walk(source.path, source.ignore)) {
    if (++count > MAX_FILES) throw new FsError("too_large", `The folder has more than ${MAX_FILES} files (outside ignored folders); too big for a sandbox copy.`, 413);
    const from = path.join(source.path, ...rel.split("/"));
    const data = await fs.readFile(from);
    bytes += data.length;
    if (bytes > MAX_BYTES) throw new FsError("too_large", "The folder is larger than 2 GB; too big for a sandbox copy.", 413);
    const to = path.join(dir, ...rel.split("/"));
    await fs.mkdir(path.dirname(to), { recursive: true });
    await fs.writeFile(to, data, { mode: (await fs.stat(from)).mode & 0o777 });
    files[rel] = sha(data);
  }
  const root: RootConfig = { ...newRoot(await fs.realpath(dir)), name: `${source.name} (sandbox)`, ignore: [...source.ignore], deny: [...source.deny], profile: "sandboxed", sandboxOf: source.id };
  const manifest: Manifest = { source: source.id, created: Date.now(), files };
  await fs.writeFile(manifestFile(root), JSON.stringify(manifest), { mode: 0o600 });
  return root;
}

export type SandboxChange = { path: string; change: "added" | "changed" | "deleted" };

/** What the sandbox changed compared with the moment it was copied. */
export async function sandboxChanges(sandbox: RootConfig): Promise<SandboxChange[]> {
  const m = await readManifest(sandbox);
  const out: SandboxChange[] = [];
  const seen = new Set<string>();
  for await (const rel of walk(sandbox.path, sandbox.ignore)) {
    seen.add(rel);
    const now = sha(await fs.readFile(path.join(sandbox.path, ...rel.split("/"))));
    if (!(rel in m.files)) out.push({ path: rel, change: "added" });
    else if (m.files[rel] !== now) out.push({ path: rel, change: "changed" });
  }
  for (const rel of Object.keys(m.files)) if (!seen.has(rel)) out.push({ path: rel, change: "deleted" });
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Copies the sandbox's changes into the original folder. A file is skipped (a conflict) when the original changed
 * since the copy was made. `remove` moves files to the trash; `before` runs first (a checkpoint).
 */
export async function applySandbox(sandbox: RootConfig, original: RootConfig, remove: (rel: string) => Promise<void>) {
  if (sandbox.sandboxOf !== original.id) throw new FsError("bad_request", "That sandbox belongs to another folder.");
  const m = await readManifest(sandbox);
  const changes = await sandboxChanges(sandbox);
  const applied: SandboxChange[] = [];
  const conflicts: string[] = [];
  for (const c of changes) {
    const target = path.join(original.path, ...c.path.split("/"));
    if (!isInside(original.path, target)) continue;
    const current = await fs.readFile(target).then(sha, () => null);
    const base = m.files[c.path] ?? null;
    if (current !== base) {
      // changed in the original too, unless it already matches the sandbox
      const mine = c.change === "deleted" ? null : sha(await fs.readFile(path.join(sandbox.path, ...c.path.split("/"))));
      if (current !== mine) conflicts.push(c.path);
      continue;
    }
    if (c.change === "deleted") await remove(c.path);
    else {
      await fs.mkdir(path.dirname(target), { recursive: true });
      const real = await fs.realpath(path.dirname(target));
      if (!isInside(original.path, real)) throw new FsError("forbidden", `${c.path} leads outside the folder.`, 403);
      await fs.copyFile(path.join(sandbox.path, ...c.path.split("/")), target);
    }
    applied.push(c);
  }
  return { applied, conflicts };
}

export async function discardSandbox(sandbox: RootConfig) {
  if (!sandbox.sandboxOf || !isInside(sandboxesDir(), sandbox.path)) throw new FsError("forbidden", "Only sandboxes can be discarded.", 403);
  await fs.rm(sandbox.path, { recursive: true, force: true });
  await fs.rm(manifestFile(sandbox), { force: true });
}

async function readManifest(sandbox: RootConfig): Promise<Manifest> {
  if (!sandbox.sandboxOf) throw new FsError("bad_request", "That folder is not a sandbox.");
  try {
    return JSON.parse(await fs.readFile(manifestFile(sandbox), "utf8")) as Manifest;
  } catch {
    throw new FsError("not_found", "The sandbox's record is missing; discard it and make a new one.", 404);
  }
}

// ---------------------------------------------------------------- OS isolation (macOS)

/** A sandbox-exec profile: everything allowed except writing outside the sandbox and temporary/cache folders. */
export function seatbeltProfile(dir: string, home = os.homedir()): string {
  const q = (p: string) => JSON.stringify(p);
  const writable = [dir, "/private/tmp", "/private/var/folders", path.join(home, ".npm"), path.join(home, ".cache"), path.join(home, "Library/Caches"), path.join(home, ".pnpm-store"), path.join(home, ".yarn"), path.join(home, ".bun")];
  return [
    "(version 1)",
    "(allow default)",
    `(deny file-write* (require-not (require-any ${writable.map((w) => `(subpath ${q(w)})`).join(" ")} (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper") (regex #"^/dev/(fd|ttys)"))))`,
  ].join("\n");
}

/** Whether this computer can confine processes (macOS sandbox-exec). Probed once at startup. */
export function probeIsolation(): Promise<boolean> {
  if (process.platform !== "darwin") return Promise.resolve(false);
  return new Promise((resolve) => {
    const child = spawn("/usr/bin/sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"], { stdio: "ignore" });
    const t = setTimeout(() => { child.kill("SIGKILL"); resolve(false); }, 3000);
    child.on("close", (code) => { clearTimeout(t); resolve(code === 0); });
    child.on("error", () => { clearTimeout(t); resolve(false); });
  });
}
