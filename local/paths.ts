// Path safety. Every path from a client is relative to an approved root, and must stay inside it on disk:
// no absolute paths, no "..", and no symlink that leads out of the root.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export class FsError extends Error {
  code: string;
  status: number;
  extra?: Record<string, unknown>; // sent with the error, e.g. the approval record for "needs_approval"
  constructor(code: string, message: string, status = 400, extra?: Record<string, unknown>) {
    super(message);
    this.code = code;
    this.status = status;
    this.extra = extra;
  }
}

/** Normalizes a client path to "a/b/c" ("" is the root). Refuses anything that could point elsewhere. */
export function cleanRel(input: unknown): string {
  if (typeof input !== "string") throw new FsError("bad_path", "A path is required.");
  if (input.includes("\0")) throw new FsError("bad_path", "Invalid path.");
  if (path.isAbsolute(input) || /^[a-zA-Z]:/.test(input) || input.startsWith("\\") || input.startsWith("~")) {
    throw new FsError("bad_path", `Use a path relative to the workspace, not "${input}".`);
  }
  const parts = input.split(/[\\/]+/).filter((p) => p && p !== ".");
  if (parts.some((p) => p === "..")) throw new FsError("forbidden", `"${input}" leads outside the workspace.`, 403);
  return parts.join("/");
}

export const isInside = (root: string, target: string) => {
  const rel = path.relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

export type Resolved = { rel: string; abs: string; exists: boolean };

/**
 * Resolves `rel` under `root` (a real path). The deepest part of the path that exists is resolved through any
 * symlinks and must still be inside the root, so links cannot be used to escape it.
 */
export async function resolveIn(root: string, input: unknown): Promise<Resolved> {
  const rel = cleanRel(input);
  const abs = rel ? path.join(root, ...rel.split("/")) : root;
  let probe = abs;
  let exists = true;
  for (;;) {
    try {
      await fs.lstat(probe);
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT" && (e as NodeJS.ErrnoException).code !== "ENOTDIR") throw e;
      exists = false;
      if (probe === root) throw new FsError("not_found", "The workspace folder no longer exists.", 404);
      probe = path.dirname(probe);
    }
  }
  const real = await fs.realpath(probe);
  if (!isInside(root, real)) throw new FsError("forbidden", `${rel || "."} is a link that leads outside the workspace.`, 403);
  return { rel, abs, exists };
}

export { isSensitive, matchesName } from "./secrets.ts";
import { matchesName } from "./secrets.ts";


export const isIgnored = (rel: string, ignore: string[]) => rel.split("/").some((p) => matchesName(p, ignore));

// Folders that are never approved as a workspace root: system locations, the home folder itself, and
// credential stores. A root must be a project folder, not a gateway to the whole account.
const SYSTEM = ["/etc", "/private/etc", "/System", "/usr", "/bin", "/sbin", "/Library", "/Applications", "/dev", "/proc", "/boot", "/root", "C:\\Windows", "C:\\Program Files", "C:\\Program Files (x86)"];
const HOME_SECRETS = [".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker", ".config", "Library", ".devspace", "AppData"];

export async function checkRoot(input: string, home = os.homedir()): Promise<string> {
  if (!path.isAbsolute(input)) throw new FsError("bad_path", "Give the folder's full path, for example /Users/you/projects/app.");
  let real: string;
  try {
    real = await fs.realpath(input);
  } catch {
    throw new FsError("not_found", `${input} does not exist.`, 404);
  }
  if (!(await fs.stat(real)).isDirectory()) throw new FsError("not_dir", `${input} is not a folder.`);
  const homeReal = await fs.realpath(home).catch(() => home);
  if (path.parse(real).root === real) throw new FsError("forbidden", "The whole disk can't be a workspace. Choose a project folder.", 403);
  if (isInside(real, homeReal)) throw new FsError("forbidden", "Your home folder (or a folder containing it) can't be a workspace. Choose a project folder inside it.", 403);
  for (const s of SYSTEM) if (isInside(s, real)) throw new FsError("forbidden", `System folders (${s}) can't be workspaces.`, 403);
  for (const s of HOME_SECRETS) {
    const secret = path.join(homeReal, s);
    if (isInside(secret, real) || isInside(real, secret)) throw new FsError("forbidden", `${s} holds settings or credentials and can't be a workspace.`, 403);
  }
  return real;
}
