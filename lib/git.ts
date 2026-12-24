import type { Files } from "./files";

// A tiny in-browser git: one branch, snapshot commits, a staging snapshot.
export type Commit = { id: string; message: string; time: number; files: Files };
export type Git = { init: boolean; branch: string; commits: Commit[]; index: Files | null };
export const NO_GIT: Git = { init: false, branch: "main", commits: [], index: null };

export type FileChange = { path: string; status: "new" | "modified" | "deleted" };

export function compare(before: Files, after: Files): FileChange[] {
  const out: FileChange[] = [];
  for (const path of Object.keys(after)) {
    if (!(path in before)) out.push({ path, status: "new" });
    else if (before[path] !== after[path]) out.push({ path, status: "modified" });
  }
  for (const path of Object.keys(before)) if (!(path in after)) out.push({ path, status: "deleted" });
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

export const head = (g: Git): Files => g.commits[g.commits.length - 1]?.files ?? {};

export function status(g: Git, files: Files) {
  const staged = g.index ? compare(head(g), g.index) : [];
  const unstaged = compare(g.index ?? head(g), files);
  return { staged, unstaged };
}

export function gitAdd(g: Git, files: Files): Git {
  return { ...g, index: { ...files } };
}

const withPath = (files: Files, path: string, content: string | undefined): Files => {
  const next = { ...files };
  if (content === undefined) delete next[path];
  else next[path] = content;
  return next;
};

/** Stages one file as it is now (a deleted file is staged as deleted). */
export const gitStage = (g: Git, files: Files, path: string): Git => ({ ...g, index: withPath(g.index ?? head(g), path, files[path]) });

/** Takes one file out of the staged changes. */
export function gitUnstage(g: Git, path: string): Git {
  if (!g.index) return g;
  const index = withPath(g.index, path, head(g)[path]);
  return { ...g, index: compare(head(g), index).length ? index : null };
}

/** The files with one file put back to its staged version, or the last commit's. A new file is removed. */
export const gitDiscard = (g: Git, files: Files, path: string): Files => withPath(files, path, (g.index ?? head(g))[path]);

export function gitCommit(g: Git, files: Files, message: string, all = false): { git: Git; out: string } {
  const snapshot = all ? files : g.index;
  if (!snapshot) return { git: g, out: "nothing added to commit (use git add . first)" };
  const changes = compare(head(g), snapshot);
  if (!changes.length) return { git: g, out: "nothing to commit, working tree clean" };
  const id = Math.random().toString(16).slice(2, 9);
  const commit: Commit = { id, message: message || "Update", time: Date.now(), files: { ...snapshot } };
  return {
    git: { ...g, commits: [...g.commits, commit], index: null },
    out: `[${g.branch} ${id}] ${commit.message}\n ${changes.length} file${changes.length > 1 ? "s" : ""} changed`,
  };
}

export function formatStatus(g: Git, files: Files): string {
  if (!g.init) return "fatal: not a git repository (run git init)";
  const { staged, unstaged } = status(g, files);
  const line = (c: FileChange) => `        ${c.status.padEnd(9)} ${c.path}`;
  const out = [`On branch ${g.branch}`];
  if (staged.length) out.push("Changes to be committed:", ...staged.map(line));
  if (unstaged.length) out.push("Changes not staged for commit:", ...unstaged.map(line));
  if (!staged.length && !unstaged.length) out.push("nothing to commit, working tree clean");
  return out.join("\n");
}

export function formatLog(g: Git): string {
  if (!g.init) return "fatal: not a git repository (run git init)";
  if (!g.commits.length) return "no commits yet";
  return [...g.commits].reverse().map((c) => `commit ${c.id}\nDate:   ${new Date(c.time).toLocaleString()}\n\n    ${c.message}\n`).join("\n");
}
