// Real Git for an approved folder. git runs as a process with an argument list (never through a shell), with
// literal pathspecs, no prompts and a time limit. Paths in and out are relative to the approved folder.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { FsError } from "./paths.ts";

export type GitFile = {
  path: string;
  origPath?: string; // renames
  index: string; // X: staged status (M A D R C U . ?)
  worktree: string; // Y: unstaged status
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  conflicted: boolean;
};
export type GitStatus = {
  repo: true;
  branch: string | null; // null when detached
  head: string | null; // null before the first commit
  upstream: string | null;
  ahead: number;
  behind: number;
  operation: "merge" | "rebase" | "cherry-pick" | "revert" | null;
  files: GitFile[];
  outsideRoot: boolean; // the repository's top folder is above the approved folder
};
export type Checkpoint = { id: string; commit: string; at: number; label: string };

const TIMEOUT = 30_000;
const KEEP_CHECKPOINTS = 50;
const REF = "refs/devspace/checkpoints";
const BOT = { GIT_AUTHOR_NAME: "DevSpace", GIT_AUTHOR_EMAIL: "checkpoints@devspace.local", GIT_COMMITTER_NAME: "DevSpace", GIT_COMMITTER_EMAIL: "checkpoints@devspace.local" };

export type GitRun = { code: number; stdout: string; stderr: string };

export function git(cwd: string, args: string[], opts: { env?: Record<string, string>; input?: string; timeout?: number; allowFail?: boolean } = {}): Promise<GitRun> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      "git",
      ["-c", "core.quotepath=false", "-c", "color.ui=false", "--literal-pathspecs", ...args],
      { cwd, timeout: opts.timeout ?? TIMEOUT, maxBuffer: 50 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C", ...opts.env } as NodeJS.ProcessEnv },
      (err, stdout, stderr) => {
        if (err && (err as NodeJS.ErrnoException).code === "ENOENT") return reject(new FsError("no_git", "Git is not installed on this computer.", 503));
        const code = err ? (typeof (err as { code?: unknown }).code === "number" ? ((err as { code: number }).code) : 1) : 0;
        if (code && !opts.allowFail) return reject(new FsError("git", cleanError(stderr || stdout || (err as Error).message), 409));
        resolve({ code, stdout, stderr });
      },
    );
    if (opts.input !== undefined) child.stdin?.end(opts.input);
  });
}

const cleanError = (text: string) => text.replace(/^(error|fatal|hint): /gm, "").replace(/\n{2,}/g, "\n").trim().slice(0, 1500);

/** Repository facts for the folder, or null when it is not inside a Git repository. */
export async function repoInfo(root: string): Promise<{ top: string; prefix: string; gitDir: string } | null> {
  const r = await git(root, ["rev-parse", "--show-toplevel", "--show-prefix", "--absolute-git-dir"], { allowFail: true });
  if (r.code) return null;
  const [top, prefix, gitDir] = r.stdout.split("\n");
  return { top, prefix: prefix ?? "", gitDir };
}

async function need(root: string) {
  const info = await repoInfo(root);
  if (!info) throw new FsError("not_repo", "This folder is not a Git repository.", 409);
  return info;
}

const exists = (p: string) => fs.stat(p).then(() => true, () => false);

export async function status(root: string): Promise<GitStatus | { repo: false }> {
  const info = await repoInfo(root);
  if (!info) return { repo: false };
  const r = await git(root, ["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all", "--", "."]);
  const fields = r.stdout.split("\0");
  const out: GitStatus = { repo: true, branch: null, head: null, upstream: null, ahead: 0, behind: 0, operation: null, files: [], outsideRoot: !!info.prefix };
  const rel = (p: string) => (info.prefix && p.startsWith(info.prefix) ? p.slice(info.prefix.length) : p);
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i];
    if (!f) continue;
    if (f.startsWith("# branch.oid ")) out.head = f.slice(13) === "(initial)" ? null : f.slice(13);
    else if (f.startsWith("# branch.head ")) out.branch = f.slice(14) === "(detached)" ? null : f.slice(14);
    else if (f.startsWith("# branch.upstream ")) out.upstream = f.slice(18);
    else if (f.startsWith("# branch.ab ")) {
      const [a, b] = f.slice(12).split(" ");
      out.ahead = Math.abs(Number(a));
      out.behind = Math.abs(Number(b));
    } else if (f[0] === "1" || f[0] === "2" || f[0] === "u") {
      const parts = f.split(" ");
      const xy = parts[1];
      const p = parts.slice(f[0] === "1" ? 8 : f[0] === "2" ? 9 : 10).join(" ");
      const origPath = f[0] === "2" ? rel(fields[++i]) : undefined;
      const conflicted = f[0] === "u";
      out.files.push({ path: rel(p), origPath, index: xy[0], worktree: xy[1], staged: !conflicted && xy[0] !== ".", unstaged: !conflicted && xy[1] !== ".", untracked: false, conflicted });
    } else if (f[0] === "?") {
      out.files.push({ path: rel(f.slice(2)), index: "?", worktree: "?", staged: false, unstaged: true, untracked: true, conflicted: false });
    }
  }
  for (const [file, op] of [["MERGE_HEAD", "merge"], ["rebase-merge", "rebase"], ["rebase-apply", "rebase"], ["CHERRY_PICK_HEAD", "cherry-pick"], ["REVERT_HEAD", "revert"]] as const) {
    if (await exists(path.join(info.gitDir, file))) {
      out.operation = op;
      break;
    }
  }
  return out;
}

export async function init(root: string) {
  if (await repoInfo(root)) throw new FsError("exists", "This folder is already in a Git repository.", 409);
  await git(root, ["init", "-q"]);
}

export async function stage(root: string, paths: string[]) {
  await need(root);
  if (!paths.length) return;
  await git(root, ["add", "-A", "--", ...paths]);
}

export async function unstage(root: string, paths: string[]) {
  await need(root);
  if (!paths.length) return;
  const hasHead = (await git(root, ["rev-parse", "--verify", "-q", "HEAD"], { allowFail: true })).code === 0;
  if (hasHead) await git(root, ["restore", "--staged", "--", ...paths]);
  else await git(root, ["rm", "--cached", "-r", "-q", "--", ...paths]); // before the first commit
}

/** Conflict markers left in a file: a conflict can't be marked resolved while they remain. */
export const hasMarkers = (text: string) => /^(<{7}|>{7}) /m.test(text) || /^={7}$/m.test(text);

export async function commit(root: string, message: string, opts: { amend?: boolean } = {}) {
  await need(root);
  const msg = message.trim();
  if (!msg) throw new FsError("bad_request", "Write a commit message.");
  const st = await status(root);
  if (st.repo && st.files.some((f) => f.conflicted)) throw new FsError("conflicts", "Resolve the merge conflicts and stage the files first.", 409);
  if (st.repo && !opts.amend && !st.files.some((f) => f.staged)) throw new FsError("nothing_staged", "Nothing is staged. Stage the changes you want to commit.", 409);
  const r = await git(root, ["commit", "-q", "--cleanup=strip", "-F", "-", ...(opts.amend ? ["--amend"] : [])], { input: msg, allowFail: true });
  if (r.code) {
    const err = cleanError(r.stderr || r.stdout);
    if (/Please tell me who you are|user\.email|user\.name/i.test(err)) {
      throw new FsError("identity", 'Git does not know who you are yet. Run git config --global user.name "Your Name" and git config --global user.email "you@example.com" in the terminal, then commit again.', 409);
    }
    throw new FsError("git", err || "The commit failed.", 409);
  }
  const head = await git(root, ["log", "-1", "--format=%H%x00%s"]);
  const [hash, subject] = head.stdout.trim().split("\0");
  return { hash, subject };
}

export type Branch = { name: string; current: boolean; remote: boolean; upstream: string | null; head: string };

export async function branches(root: string): Promise<Branch[]> {
  await need(root);
  const r = await git(root, ["for-each-ref", "--sort=-committerdate", "--format=%(refname)%00%(HEAD)%00%(upstream:short)%00%(objectname:short)", "refs/heads", "refs/remotes"]);
  return r.stdout.split("\n").filter(Boolean).map((line) => {
    const [ref, head, upstream, obj] = line.split("\0");
    const remote = ref.startsWith("refs/remotes/");
    return { name: ref.replace(/^refs\/(heads|remotes)\//, ""), current: head === "*", remote, upstream: upstream || null, head: obj };
  }).filter((b) => !b.name.endsWith("/HEAD"));
}

async function validBranch(root: string, name: string) {
  if (!name || name.startsWith("-")) throw new FsError("bad_request", "Invalid branch name.");
  const r = await git(root, ["check-ref-format", "--branch", name], { allowFail: true });
  if (r.code) throw new FsError("bad_request", `"${name}" is not a valid branch name.`);
}

/** Switch to a branch (create: a new one from the current commit). Git refuses if it would lose uncommitted work. */
export async function switchBranch(root: string, name: string, opts: { create?: boolean } = {}) {
  await need(root);
  await validBranch(root, name);
  const r = await git(root, ["switch", ...(opts.create ? ["-c"] : []), name], { allowFail: true });
  if (r.code) {
    const err = cleanError(r.stderr);
    if (/would be overwritten/.test(err)) throw new FsError("dirty", `Switching would overwrite uncommitted changes:\n${err}\nCommit or discard them first.`, 409);
    throw new FsError("git", err, 409);
  }
}

const COMMIT = /^[0-9a-f]{7,40}\^?$/;
/** A file as it is in HEAD, the staging area ("index") or a commit (its hash; with ^, the commit before). null when it isn't there. */
export async function show(root: string, rel: string, ref: string): Promise<string | null> {
  await need(root);
  if (ref !== "HEAD" && ref !== "index" && !COMMIT.test(ref)) throw new FsError("bad_request", "Unknown version.");
  const r = await git(root, ["show", ref === "index" ? `:./${rel}` : `${ref}:./${rel}`], { allowFail: true });
  return r.code ? null : r.stdout;
}

/** Discards unstaged changes to tracked files. Untracked files are handled by the caller (moved to the trash). */
export async function discard(root: string, paths: string[]) {
  await need(root);
  if (paths.length) await git(root, ["restore", "--worktree", "--", ...paths]);
}

// ---------------------------------------------------------------- checkpoints
// A checkpoint is a commit of the working folder (tracked and untracked files, respecting .gitignore) stored under
// refs/devspace/checkpoints. It never touches your branch, staging area or files, and Git stores unchanged files
// only once, so checkpoints of large projects stay small.

async function snapshotTree(root: string, info: { gitDir: string }): Promise<string> {
  const tmp = path.join(info.gitDir, `devspace-index-${randomUUID().slice(0, 8)}`);
  try {
    await fs.copyFile(path.join(info.gitDir, "index"), tmp).catch(() => undefined); // reuse git's file stat cache: only changed files are hashed
    const env = { GIT_INDEX_FILE: tmp };
    if (!(await exists(tmp))) {
      const hasHead = (await git(root, ["rev-parse", "--verify", "-q", "HEAD"], { allowFail: true })).code === 0;
      if (hasHead) await git(root, ["read-tree", "HEAD"], { env });
    }
    await git(root, ["add", "-A", "--", "."], { env, timeout: 120_000 });
    return (await git(root, ["write-tree"], { env })).stdout.trim();
  } finally {
    await fs.rm(tmp, { force: true });
  }
}

export async function createCheckpoint(root: string, label: string): Promise<Checkpoint> {
  const info = await need(root);
  const tree = await snapshotTree(root, info);
  const head = await git(root, ["rev-parse", "--verify", "-q", "HEAD"], { allowFail: true });
  const subject = (label.replace(/\s+/g, " ").trim() || "Checkpoint").slice(0, 120);
  const commitHash = (await git(root, ["commit-tree", tree, ...(head.code ? [] : ["-p", head.stdout.trim()]), "-F", "-"], { env: BOT, input: subject })).stdout.trim();
  const id = `${Date.now()}-${randomUUID().slice(0, 6)}`;
  await git(root, ["update-ref", `${REF}/${id}`, commitHash]);
  const all = await listCheckpoints(root);
  for (const old of all.slice(KEEP_CHECKPOINTS)) await git(root, ["update-ref", "-d", `${REF}/${old.id}`], { allowFail: true });
  return { id, commit: commitHash, at: Date.now(), label: subject };
}

export async function listCheckpoints(root: string): Promise<Checkpoint[]> {
  if (!(await repoInfo(root))) return [];
  const r = await git(root, ["for-each-ref", "--sort=-creatordate", "--format=%(refname:lstrip=3)%00%(objectname)%00%(creatordate:unix)%00%(contents:subject)", REF]);
  return r.stdout.split("\n").filter(Boolean).map((line) => {
    const [id, commitHash, at, label] = line.split("\0");
    return { id, commit: commitHash, at: Number(at) * 1000, label };
  });
}

async function checkpointCommit(root: string, id: string) {
  if (!/^\d+-[a-f0-9]{6}$/.test(id)) throw new FsError("bad_request", "Unknown checkpoint.");
  const r = await git(root, ["rev-parse", "--verify", "-q", `${REF}/${id}`], { allowFail: true });
  if (r.code) throw new FsError("not_found", "That checkpoint no longer exists.", 404);
  return r.stdout.trim();
}

/** Files that differ between a checkpoint and the folder now. A: created since, D: deleted since, M: changed since. */
export async function checkpointChanges(root: string, id: string): Promise<{ path: string; change: "A" | "D" | "M" }[]> {
  const info = await need(root);
  const cp = await checkpointCommit(root, id);
  const now = await snapshotTree(root, info);
  // --relative: only this folder, with paths relative to it
  const r = await git(root, ["diff-tree", "-r", "--no-renames", "--relative", "--name-status", "-z", cp, now]);
  const parts = r.stdout.split("\0").filter(Boolean);
  const out: { path: string; change: "A" | "D" | "M" }[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) out.push({ path: parts[i + 1], change: parts[i][0] === "A" ? "A" : parts[i][0] === "D" ? "D" : "M" });
  return out;
}

/**
 * Puts the folder back as it was at a checkpoint. A checkpoint of the current state is taken first, so the restore
 * can itself be undone. Files created since are handed to `trash` (recoverable) rather than deleted.
 */
export async function restoreCheckpoint(root: string, id: string, trash: (rel: string) => Promise<void>) {
  const cp = await checkpointCommit(root, id);
  const changes = await checkpointChanges(root, id);
  const before = await createCheckpoint(root, `Before restoring a checkpoint`);
  const back = changes.filter((c) => c.change !== "A").map((c) => c.path);
  if (back.length) await git(root, ["restore", `--source=${cp}`, "--worktree", "--", ...back]);
  const created = changes.filter((c) => c.change === "A").map((c) => c.path);
  for (const rel of created) await trash(rel);
  return { restored: back, removed: created, before: before.id };
}

// ---------------------------------------------------------------- remotes, sync, stash, blame, history

export type GitRemote = { name: string; url: string };
export type GitStash = { ref: string; index: number; message: string };
export type GitBlameLine = { line: number; commit: string; author: string; date: number; summary: string };
export type GitCommit = { hash: string; short: string; parents: string[]; author: string; at: number; refs: string[]; subject: string };

export async function remotes(root: string): Promise<GitRemote[]> {
  await need(root);
  const r = await git(root, ["remote", "-v"]);
  const seen = new Map<string, string>();
  for (const line of r.stdout.split("\n")) {
    const m = /^(\S+)\s+(\S+)\s+\((fetch|push)\)$/.exec(line.trim());
    if (m && !seen.has(m[1])) seen.set(m[1], m[2]);
  }
  return [...seen].map(([name, url]) => ({ name, url }));
}

export async function addRemote(root: string, name: string, url: string) {
  await need(root);
  if (!/^[a-zA-Z0-9._-]+$/.test(name)) throw new FsError("bad_request", "Invalid remote name.");
  if (!/^(https?:\/\/|ssh:\/\/|git@)[^\s]+$/.test(url)) throw new FsError("bad_request", "Invalid remote URL.");
  await git(root, ["remote", "add", name, url]);
}

export async function removeRemote(root: string, name: string) {
  await need(root);
  if (!/^[a-zA-Z0-9._-]+$/.test(name)) throw new FsError("bad_request", "Invalid remote name.");
  await git(root, ["remote", "remove", name]);
}

export async function fetch(root: string, remote = "origin"): Promise<string> {
  await need(root);
  const r = await git(root, ["fetch", remote, "--prune"], { timeout: 60_000 });
  return (r.stderr || r.stdout || "Fetched.").trim();
}

export async function pull(root: string, remote?: string, branch?: string): Promise<string> {
  await need(root);
  const args = ["pull"];
  if (remote) args.push(remote);
  if (branch) args.push(branch);
  const r = await git(root, args, { timeout: 60_000 });
  return (r.stdout || r.stderr || "Pulled.").trim();
}

export async function push(root: string, remote?: string, branch?: string, setUpstream = false): Promise<string> {
  await need(root);
  const args = ["push"];
  if (setUpstream) args.push("-u");
  if (remote) args.push(remote);
  if (branch) args.push(branch);
  const r = await git(root, args, { timeout: 60_000 });
  return (r.stderr || r.stdout || "Pushed.").trim();
}

export async function cloneRepo(root: string, url: string, dir?: string): Promise<{ dir: string; output: string }> {
  if (!/^(https?:\/\/|ssh:\/\/|git@)[^\s]+$/.test(url)) throw new FsError("bad_request", "Invalid repository URL.");
  const target = (dir?.trim() || url.split("/").pop()?.replace(/\.git$/, "") || "repo").replace(/[^a-zA-Z0-9._-]/g, "-");
  if (!target || target === "." || target === "..") throw new FsError("bad_request", "Invalid target folder name.");
  const r = await git(root, ["clone", url, target], { timeout: 120_000 });
  return { dir: target, output: (r.stderr || r.stdout || `Cloned into ${target}`).trim() };
}

export async function stashList(root: string): Promise<GitStash[]> {
  await need(root);
  const r = await git(root, ["stash", "list", "--format=%gd%x00%s"]);
  return r.stdout.split("\n").filter(Boolean).map((line, i) => {
    const [ref, message] = line.split("\0");
    return { ref, index: i, message: message ?? "" };
  });
}

export async function stashPush(root: string, message?: string) {
  await need(root);
  const args = ["stash", "push", "-u"];
  if (message?.trim()) args.push("-m", message.trim());
  await git(root, args);
}

export async function stashPop(root: string, ref?: string) {
  await need(root);
  await git(root, ref ? ["stash", "pop", ref] : ["stash", "pop"]);
}

export async function stashDrop(root: string, ref: string) {
  await need(root);
  if (!/^stash@\{\d+\}$/.test(ref)) throw new FsError("bad_request", "Invalid stash reference.");
  await git(root, ["stash", "drop", ref]);
}

export async function blame(root: string, rel: string): Promise<GitBlameLine[]> {
  await need(root);
  const r = await git(root, ["blame", "--line-porcelain", "--", rel], { allowFail: true });
  if (r.code) return [];
  const out: GitBlameLine[] = [];
  const meta = new Map<string, { author: string; date: number; summary: string }>();
  let curCommit = "";
  let curLine = 0;
  for (const line of r.stdout.split("\n")) {
    const hdr = /^([0-9a-f]{40}) \d+ (\d+)/.exec(line);
    if (hdr) {
      curCommit = hdr[1];
      curLine = Number(hdr[2]);
      if (!meta.has(curCommit)) meta.set(curCommit, { author: "", date: 0, summary: "" });
    } else if (curCommit && line.startsWith("author ")) {
      meta.get(curCommit)!.author = line.slice(7);
    } else if (curCommit && line.startsWith("author-time ")) {
      meta.get(curCommit)!.date = Number(line.slice(12)) * 1000;
    } else if (curCommit && line.startsWith("summary ")) {
      meta.get(curCommit)!.summary = line.slice(8);
    } else if (curCommit && line.startsWith("\t")) {
      const m = meta.get(curCommit)!;
      out.push({ line: curLine, commit: curCommit.slice(0, 7), author: m.author, date: m.date, summary: m.summary });
      curCommit = "";
    }
  }
  return out;
}

/** The files one commit changed (a merge: compared with its first parent). Paths are relative to the folder. */
export async function commitFiles(root: string, hash: string): Promise<{ path: string; change: "A" | "D" | "M" }[]> {
  await need(root);
  if (!COMMIT.test(hash) || hash.endsWith("^")) throw new FsError("bad_request", "Unknown commit.");
  const r = await git(root, ["show", "--first-parent", "-m", "--no-renames", "--relative", "--name-status", "--format=", "-z", hash]);
  const parts = r.stdout.split("\0").map((x) => x.trim()).filter(Boolean);
  const out: { path: string; change: "A" | "D" | "M" }[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) out.push({ path: parts[i + 1], change: parts[i] === "A" || parts[i] === "D" ? parts[i] as "A" | "D" : "M" });
  return out;
}

export async function log(root: string, limit = 50): Promise<GitCommit[]> {
  if (!(await repoInfo(root))) return [];
  const r = await git(root, ["log", `--max-count=${Math.min(Math.max(1, limit), 200)}`, "--format=%H%x00%h%x00%P%x00%an%x00%at%x00%D%x00%s"], { allowFail: true });
  if (r.code) return [];
  return r.stdout.split("\n").filter(Boolean).map((line) => {
    const [hash, short, parents, author, at, refs, subject] = line.split("\0");
    return {
      hash,
      short,
      parents: parents ? parents.split(" ").filter(Boolean) : [],
      author,
      at: Number(at) * 1000,
      refs: refs ? refs.split(",").map((x) => x.trim()).filter(Boolean) : [],
      subject: subject ?? "",
    };
  });
}

// ---------------------------------------------------------------- staging parts of a file

/** Stages exactly this text for a tracked file. `expect` is the staged text the choice was based on: anything else is refused. */
export async function stageText(root: string, rel: string, content: string, expect: string | null) {
  const { prefix } = await need(root);
  const entry = /^(\d{6}) [0-9a-f]+ 0\t/.exec((await git(root, ["ls-files", "-s", "--", rel])).stdout);
  if (/[\0\uFFFD]/.test(content)) throw new FsError("not_text", "This file is not plain UTF-8 text, so it can only be staged as a whole.", 409);
  if (entry && !entry[1].startsWith("100")) throw new FsError("not_text", "A link can only be staged as a whole.", 409);
  if (!entry) throw new FsError("bad_request", "Stage the whole file first: Git doesn't track it yet, or it has a conflict.", 409);
  if ((await show(root, rel, "index")) !== expect) throw new FsError("changed", "The staged version changed meanwhile. Look at the changes again.", 409);
  const blob = (await git(root, ["hash-object", "-w", "--stdin"], { input: content })).stdout.trim();
  await git(root, ["update-index", "--cacheinfo", `${entry[1]},${blob},${prefix}${rel}`]);
}

// ---------------------------------------------------------------- tags

export type GitTag = { name: string; commit: string; at: number; message: string };

export async function tags(root: string): Promise<GitTag[]> {
  await need(root);
  const r = await git(root, ["for-each-ref", "--sort=-creatordate", "--count=200", "--format=%(refname:strip=2)%00%(objectname:short)%00%(*objectname:short)%00%(creatordate:unix)%00%(contents:subject)", "refs/tags"]);
  return r.stdout.split("\n").filter(Boolean).map((line) => {
    const [name, own, target, at, message] = line.split("\0");
    return { name, commit: target || own, at: Number(at) * 1000, message: target ? message : "" };
  });
}

/** A name for a commit. With a message it is an annotated tag. */
export async function createTag(root: string, name: string, commit = "HEAD", message = "") {
  await need(root);
  if (!name || name.startsWith("-") || (await git(root, ["check-ref-format", `refs/tags/${name}`], { allowFail: true })).code) throw new FsError("bad_request", `"${name}" is not a valid tag name.`);
  const at = await commitOf(root, commit);
  await git(root, message.trim() ? ["tag", "-a", "-F", "-", name, at] : ["tag", name, at], { input: message.trim() || undefined });
}

export async function deleteTag(root: string, name: string) {
  await need(root);
  if (!name || name.startsWith("-")) throw new FsError("bad_request", "Unknown tag.");
  await git(root, ["tag", "-d", name]);
}

/** The full hash of a branch, tag or commit. */
async function commitOf(root: string, ref: string): Promise<string> {
  if (!ref || ref.startsWith("-")) throw new FsError("bad_request", "Choose a branch or a commit.");
  const r = await git(root, ["rev-parse", "--verify", "-q", "--end-of-options", `${ref}^{commit}`], { allowFail: true });
  if (r.code) throw new FsError("not_found", `"${ref}" is not a branch or commit here.`, 404);
  return r.stdout.trim().split("\n").pop()!;
}

// ---------------------------------------------------------------- merge, rebase, cherry-pick, revert

export const OPERATIONS = ["merge", "rebase", "cherry-pick", "revert"] as const;
export type Operation = (typeof OPERATIONS)[number];
const QUIET = { GIT_EDITOR: "true", GIT_SEQUENCE_EDITOR: "true" }; // keep the messages Git proposes

/** Starts one, or carries it on after conflicts. `conflicts`: it is waiting for you to resolve files. */
export async function operate(root: string, op: Operation, action: "start" | "continue" | "skip" | "abort", ref = ""): Promise<{ conflicts: boolean; output: string }> {
  await need(root);
  let args: string[];
  if (action === "start") {
    const commit = await commitOf(root, ref);
    const parents = (await git(root, ["rev-list", "--parents", "-n", "1", commit])).stdout.trim().split(" ").length - 1;
    // A merge names the branch, so its message does too.
    args = op === "merge" ? ["merge", "--no-edit", ref] : op === "rebase" ? ["rebase", commit] : [op, ...(op === "revert" ? ["--no-edit"] : []), ...(parents > 1 ? ["-m", "1"] : []), commit];
  } else {
    if (op === "merge" && action === "skip") throw new FsError("bad_request", "A merge has nothing to skip.");
    args = [op, `--${action}`];
  }
  const r = await git(root, args, { env: QUIET, allowFail: true, timeout: 120_000 });
  const output = cleanError(r.stderr || r.stdout);
  if (!r.code) return { conflicts: false, output };
  const st = await status(root);
  if (st.repo && st.operation && st.files.some((f) => f.conflicted)) return { conflicts: true, output };
  if (/Please tell me who you are|user\.email|user\.name/i.test(output)) throw new FsError("identity", 'Git does not know who you are yet. Run git config --global user.name "Your Name" and git config --global user.email "you@example.com" in the terminal, then try again.', 409);
  throw new FsError("git", output || `The ${op} failed.`, 409);
}

// ---------------------------------------------------------------- one file through time

export type FileCommit = { hash: string; short: string; author: string; at: number; subject: string; path: string; before: string | null };

/** The commits that changed a file, also under its earlier names. `before`: its path in the commit before; null when new. */
export async function fileLog(root: string, rel: string, limit = 100): Promise<FileCommit[]> {
  const info = await need(root);
  const r = await git(root, ["log", "--follow", `--max-count=${limit}`, "--name-status", "--format=%x01%H%x00%h%x00%an%x00%at%x00%s", "--", rel], { allowFail: true });
  if (r.code) return [];
  const own = (p: string) => (p.startsWith(info.prefix) ? p.slice(info.prefix.length) : p);
  return r.stdout.split("\x01").filter(Boolean).flatMap((block) => {
    const [head, ...rest] = block.split("\n").filter(Boolean);
    const [hash, short, author, at, subject] = head.split("\0");
    const [change, first, second] = (rest[0] ?? "").split("\t");
    if (!first) return []; // a merge that didn't touch it itself
    return [{ hash, short, author, at: Number(at) * 1000, subject: subject ?? "", path: own(second ?? first), before: change === "A" ? null : own(first) }];
  });
}
