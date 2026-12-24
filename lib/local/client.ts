// Browser client for the DevSpace local service (local/agent.ts). No React; Code and Cowork both use it.
// The browser never touches the disk itself: every operation is checked by the service.
import type { CommandClass } from "@/local/commands";
import type { Actor, Encoding, Entry, FileData, FsEvent, RootInfo } from "@/local/protocol";
import type { DevState, Project } from "@/local/dev";
import type { CoworkJob } from "@/local/cowork";
import type { Breakpoints, DebugSnapshot, LaunchOptions, Point } from "@/local/debug";
import type { Branch, Checkpoint, GitBlameLine, GitCommit, GitRemote, GitStash, GitStatus, FileCommit, GitTag, Operation } from "@/local/git";
import type { LspCompletions, LspDiagnostic, LspEdit, LspHover, LspLocation, LspRenameEdit, LspSignature, LspSymbol, LspTarget } from "@/local/lsp";
import type { HistoryItem, ProcInfo, RunResult, SessionInfo, TermEvent } from "@/local/terminal";

export type { Branch, Checkpoint, CoworkJob, DebugSnapshot, DevState, GitBlameLine, GitCommit, GitRemote, GitStash, GitStatus, GitTag, FileCommit, Operation, LspDiagnostic, LspLocation, LspRenameEdit, Project };

export type { HistoryItem, ProcInfo, SessionInfo, TermEvent };
export type PageSnapshot = { url: string; title: string; text: string; elements: { ref: string; tag: string; role: string; type: string; name: string; href?: string; password?: boolean }[]; blocked: string[] };
export type AppWindow = { app: string; window: string; nodes: { ref: string; role: string; name: string; value?: string; enabled: boolean; secure?: boolean }[]; truncated: boolean };
export type ComputerSettings = { browserAllow: string[]; browserBlock: string[]; desktopApps: string[] };
export type ComputerStatus = { settings: ComputerSettings; browser: { available: boolean; running: boolean }; desktop: { available: boolean; reason: string | null } };
export type ExecResult = RunResult & { class: CommandClass; reason: string; risk: string; checkpoint: string | null; timedOut: boolean };

export class LocalError extends Error {
  code: string;
  status: number;
  details?: Record<string, unknown>; // e.g. { approval } for "needs_approval"
  constructor(code: string, message: string, status = 0, details?: Record<string, unknown>) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

/** An operation the service is holding for the user's approval. */
export type PendingApproval = { id: string; kind: "command" | "file"; summary: string; risk: "low" | "medium" | "high" | "critical"; label: string; reason: string };
export const approvalOf = (e: unknown): PendingApproval | null =>
  e instanceof LocalError && e.code === "needs_approval" ? ((e.details?.approval as PendingApproval | undefined) ?? null) : null;
export type Profile = "ask" | "balanced" | "autonomous" | "sandboxed";

const DEFAULT_APP = /^http:\/\/(localhost|127\.0\.0\.1):3000$/;
const appOrigin = () => (typeof location === "undefined" ? "http://localhost:3000" : location.origin);
/** The command that starts the local service for the address DevSpace is open on (it refuses any other site). */
export const serviceCommand = (origin = appOrigin()) => `npm run local${DEFAULT_APP.test(origin) ? "" : ` -- --origin ${origin}`}`;
/** The browser can't tell "not running" from "refused this address", so the message covers both. */
export const offline = (origin = appOrigin()) =>
  `DevSpace can't reach its local service. In the DevSpace folder on this computer, run: ${serviceCommand(origin)}${DEFAULT_APP.test(origin) ? "" : " (this also allows this website). If your browser asks to reach devices on your local network, allow it"}.`;

export type WriteFile = { path: string; content: string; encoding?: Encoding; bom?: boolean; expectHash?: string | null; approval?: string };

/** A place in a file, for code help. `unsaved`: the text of open files as the editor has it, by path in that folder. */
export type Place = { root: string; path: string; line?: number; col?: number; unsaved?: Record<string, string> };

export class LocalClient {
  readonly url: string;
  readonly actor: Actor;
  private token: string;

  constructor(url: string, token: string, actor: Actor = "user") {
    this.url = url.replace(/\/+$/, "");
    this.token = token;
    this.actor = actor;
  }

  /** The same connection acting for the agent: the service then refuses credential files. */
  asAgent = () => new LocalClient(this.url, this.token, "agent");

  private async call<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    let res: Response;
    try {
      res = await fetch(this.url + path, {
        method,
        signal,
        headers: { Authorization: `Bearer ${this.token}`, "X-DevSpace-Actor": this.actor, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      if (signal?.aborted) throw e;
      throw new LocalError("offline", offline());
    }
    const data = (await res.json().catch(() => null)) as (T & { error?: { code: string; message: string } & Record<string, unknown> }) | null;
    if (!res.ok || !data) {
      const { code, message, ...details } = data?.error ?? { code: "http", message: `The local service answered ${res.status}.` };
      throw new LocalError(code, message, res.status, details);
    }
    return data;
  }

  private q = (params: Record<string, string | number | undefined>) =>
    "?" + Object.entries(params).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join("&");

  /** A picture, sound or video as it is on disk. */
  media = async (root: string, path: string): Promise<Blob> => {
    const res = await fetch(this.url + "/fs/media" + this.q({ root, path }), { headers: { Authorization: `Bearer ${this.token}`, "X-DevSpace-Actor": this.actor } }).catch(() => { throw new LocalError("offline", offline()); });
    if (!res.ok) {
      const e = ((await res.json().catch(() => null)) as { error?: { code: string; message: string } } | null)?.error;
      throw new LocalError(e?.code ?? "http", e?.message ?? `The local service answered ${res.status}.`, res.status);
    }
    return res.blob();
  };

  async health(): Promise<boolean> {
    try {
      const res = await fetch(`${this.url}/health`);
      return res.ok;
    } catch {
      return false;
    }
  }
  roots = () => this.call<{ roots: RootInfo[] }>("GET", "/roots").then((r) => r.roots);
  approve = (path: string) => this.call<{ root: RootInfo }>("POST", "/roots", { path }).then((r) => r.root);
  forget = (id: string) => this.call("DELETE", `/roots/${id}`);
  configure = (id: string, patch: { ignore?: string[]; deny?: string[] }) => this.call<{ root: RootInfo }>("PATCH", `/roots/${id}`, patch).then((r) => r.root);

  list = (root: string, path = "") => this.call<{ entries: Entry[] }>("GET", "/fs/list" + this.q({ root, path })).then((r) => r.entries);
  read = (root: string, path: string) => this.call<{ file: FileData }>("GET", "/fs/read" + this.q({ root, path })).then((r) => r.file);
  files = (root: string, path = "", max = 5000) => this.call<{ paths: { path: string; size: number }[]; truncated: boolean }>("GET", "/fs/files" + this.q({ root, path, max }));
  search = (root: string, pattern: string, path = "", opts: { caseSensitive?: boolean; max?: number } = {}) =>
    this.call<{ hits: string[]; truncated: boolean }>("GET", "/fs/search" + this.q({ root, pattern, path, case: opts.caseSensitive ? 1 : undefined, max: opts.max }));
  write = (root: string, f: WriteFile) => this.call<{ file: FileData }>("POST", "/fs/write", { root, ...f }).then((r) => r.file);
  mkdir = (root: string, path: string, approval?: string) => this.call("POST", "/fs/mkdir", { root, path, approval });
  rename = (root: string, from: string, to: string, approval?: string) => this.call("POST", "/fs/rename", { root, from, to, approval });
  copy = (root: string, from: string, to: string, approval?: string) => this.call<{ from: string; to: string; entries: number; bytes: number }>("POST", "/fs/copy", { root, from, to, approval });
  remove = (root: string, path: string, recursive = false, approval?: string) => this.call<{ trashId: string }>("POST", "/fs/remove", { root, path, recursive, approval });

  // ---------------------------------------------------------------- permissions (decided by the service)

  setProfile = (id: string, profile: Exclude<Profile, "sandboxed">) => this.call<{ root: RootInfo }>("PATCH", `/roots/${id}`, { profile }).then((r) => r.root);
  // Browser and desktop control (see local/computer.ts for who may do what)
  computerStatus = () => this.call<ComputerStatus>("GET", "/computer/status");
  computerSettings = (patch: Partial<ComputerSettings>) => this.call<{ settings: ComputerSettings }>("PATCH", "/computer/settings", patch).then((r) => r.settings);
  computerStop = () => this.call("POST", "/computer/stop", {});
  computerActivity = (limit = 100) => this.call<{ entries: Record<string, unknown>[] }>("GET", "/computer/activity" + this.q({ limit })).then((r) => r.entries);
  browserOpen = (url: string) => this.call<{ page: PageSnapshot }>("POST", "/browser/open", { url }).then((r) => r.page);
  browserRead = () => this.call<{ page: PageSnapshot }>("GET", "/browser/read").then((r) => r.page);
  browserClick = (ref: string, approval?: string) => this.call<{ page: PageSnapshot; clicked: string }>("POST", "/browser/click", { ref, approval });
  browserType = (ref: string, text: string, submit = false, approval?: string) => this.call<{ page: PageSnapshot }>("POST", "/browser/type", { ref, text, submit, approval }).then((r) => r.page);
  browserScreenshot = () => this.call<{ image: string }>("GET", "/browser/screenshot").then((r) => r.image);
  desktopApps = () => this.call<{ apps: { name: string; approved: boolean; blocked: boolean }[] }>("GET", "/desktop/apps").then((r) => r.apps);
  desktopRead = (app: string) => this.call<{ window: AppWindow }>("GET", "/desktop/read" + this.q({ app })).then((r) => r.window);
  desktopPress = (app: string, ref: string, approval?: string) => this.call<{ pressed: string }>("POST", "/desktop/press", { app, ref, approval });
  desktopType = (app: string, ref: string, text: string, approval?: string) => this.call<{ typed: string }>("POST", "/desktop/type", { app, ref, text, approval });

  approvals = (root: string) => this.call<{ approvals: PendingApproval[] }>("GET", "/approvals" + this.q({ root })).then((r) => r.approvals);
  decide = (id: string, approve: boolean) => this.call("POST", "/approvals/decide", { id, approve });
  audit = (root: string, limit = 200) => this.call<{ entries: Record<string, unknown>[] }>("GET", "/audit" + this.q({ root, limit })).then((r) => r.entries);
  createSandbox = (root: string) => this.call<{ root: RootInfo }>("POST", "/sandbox", { root }).then((r) => r.root);
  sandboxChanges = (root: string) => this.call<{ changes: { path: string; change: "added" | "changed" | "deleted" }[] }>("GET", "/sandbox/changes" + this.q({ root })).then((r) => r.changes);
  applySandbox = (root: string) => this.call<{ applied: { path: string; change: string }[]; conflicts: string[]; checkpoint: string | null }>("POST", "/sandbox/apply", { root });
  discardSandbox = (root: string) => this.call("POST", "/sandbox/discard", { root });
  restore = (root: string, trashId: string) => this.call("POST", "/fs/restore", { root, trashId });

  // ---------------------------------------------------------------- git (real repositories, through the service)

  gitStatus = (root: string) => this.call<GitStatus | { repo: false }>("GET", "/git/status" + this.q({ root }));
  gitInit = (root: string) => this.call("POST", "/git/init", { root });
  gitStage = (root: string, paths: string[]) => this.call("POST", "/git/stage", { root, paths });
  gitUnstage = (root: string, paths: string[]) => this.call("POST", "/git/unstage", { root, paths });
  gitResolve = (root: string, path: string) => this.call("POST", "/git/resolve", { root, path });
  gitCommit = (root: string, message: string, amend = false) => this.call<{ hash: string; subject: string }>("POST", "/git/commit", { root, message, amend });
  gitBranches = (root: string) => this.call<{ branches: Branch[] }>("GET", "/git/branches" + this.q({ root })).then((r) => r.branches);
  gitSwitch = (root: string, branch: string, create = false) => this.call("POST", "/git/switch", { root, branch, create });
  gitShow = (root: string, path: string, ref: string) => this.call<{ content: string | null }>("GET", "/git/show" + this.q({ root, path, ref })).then((r) => r.content);
  gitDiscard = (root: string, paths: string[]) => this.call<{ checkpoint: string }>("POST", "/git/discard", { root, paths });
  checkpoints = (root: string) => this.call<{ checkpoints: Checkpoint[] }>("GET", "/git/checkpoints" + this.q({ root })).then((r) => r.checkpoints);
  createCheckpoint = (root: string, label: string) => this.call<{ checkpoint: Checkpoint }>("POST", "/git/checkpoints", { root, label }).then((r) => r.checkpoint);
  checkpointChanges = (root: string, id: string) => this.call<{ changes: { path: string; change: "A" | "D" | "M" }[] }>("GET", "/git/checkpoint-changes" + this.q({ root, id })).then((r) => r.changes);
  restoreCheckpoint = (root: string, id: string) => this.call<{ restored: string[]; removed: string[]; before: string }>("POST", "/git/restore", { root, id });
  gitRemotes = (root: string) => this.call<{ remotes: GitRemote[] }>("GET", "/git/remotes" + this.q({ root })).then((r) => r.remotes);
  gitRemoteAdd = (root: string, name: string, url: string) => this.call("POST", "/git/remote-add", { root, name, url });
  gitRemoteRemove = (root: string, name: string) => this.call("POST", "/git/remote-remove", { root, name });
  gitFetch = (root: string, remote?: string, approval?: string) => this.call<{ output: string }>("POST", "/git/fetch", { root, remote, approval });
  gitPull = (root: string, remote?: string, branch?: string, approval?: string) => this.call<{ output: string }>("POST", "/git/pull", { root, remote, branch, approval });
  gitPush = (root: string, remote?: string, branch?: string, setUpstream?: boolean, approval?: string) => this.call<{ output: string }>("POST", "/git/push", { root, remote, branch, setUpstream, approval });
  gitClone = (root: string, url: string, dir?: string, approval?: string) => this.call<{ dir: string; output: string }>("POST", "/git/clone", { root, url, dir, approval });
  gitStashList = (root: string) => this.call<{ stashes: GitStash[] }>("GET", "/git/stash" + this.q({ root })).then((r) => r.stashes);
  gitStashPush = (root: string, message?: string) => this.call("POST", "/git/stash-push", { root, message });
  gitStashPop = (root: string, ref?: string) => this.call("POST", "/git/stash-pop", { root, ref });
  gitStashDrop = (root: string, ref: string) => this.call("POST", "/git/stash-drop", { root, ref });
  gitBlame = (root: string, path: string) => this.call<{ lines: GitBlameLine[] }>("GET", "/git/blame" + this.q({ root, path })).then((r) => r.lines);
  gitCommitFiles = (root: string, hash: string) => this.call<{ files: { path: string; change: "A" | "D" | "M" }[] }>("GET", "/git/commit-files" + this.q({ root, hash })).then((r) => r.files);
  gitFileLog = (root: string, path: string) => this.call<{ commits: FileCommit[] }>("GET", "/git/file-log" + this.q({ root, path })).then((r) => r.commits);
  gitStageText = (root: string, path: string, content: string, expect: string | null) => this.call("POST", "/git/stage-text", { root, path, content, expect });
  gitTags = (root: string) => this.call<{ tags: GitTag[] }>("GET", "/git/tags" + this.q({ root })).then((r) => r.tags);
  gitTagCreate = (root: string, name: string, commit = "HEAD", message = "") => this.call("POST", "/git/tag-create", { root, name, commit, message });
  gitTagDelete = (root: string, name: string) => this.call("POST", "/git/tag-delete", { root, name });
  gitOperation = (root: string, op: Operation, action: "start" | "continue" | "skip" | "abort", ref = "") => this.call<{ conflicts: boolean; output: string }>("POST", "/git/operation", { root, op, action, ref });
  gitLog = (root: string, limit = 50) => this.call<{ commits: GitCommit[] }>("GET", "/git/log" + this.q({ root, limit })).then((r) => r.commits);
  lspDiagnostics = (at: Place) => this.call<{ diagnostics: LspDiagnostic[] }>("POST", "/lsp/diagnostics", at).then((r) => r.diagnostics);
  lspHover = (at: Place) => this.call<{ hover: LspHover | null }>("POST", "/lsp/hover", at).then((r) => r.hover);
  lspComplete = (at: Place) => this.call<{ completions: LspCompletions | null }>("POST", "/lsp/complete", at).then((r) => r.completions);
  lspFormat = (at: Place) => this.call<{ edits: LspEdit[] | null }>("POST", "/lsp/format", at).then((r) => r.edits);
  lspSignature = (at: Place) => this.call<{ signature: LspSignature | null }>("POST", "/lsp/signature", at).then((r) => r.signature);
  lspDefinition = (at: Place, kind: LspTarget = "definition") => this.call<{ locations: LspLocation[] }>("POST", "/lsp/definition", { ...at, kind }).then((r) => r.locations);
  lspSymbols = (root: string, query: string, unsaved: Record<string, string> = {}) => this.call<{ symbols: LspSymbol[] }>("POST", "/lsp/symbols", { root, query, unsaved }).then((r) => r.symbols);
  lspReferences = (at: Place) => this.call<{ locations: LspLocation[] }>("POST", "/lsp/references", at).then((r) => r.locations);
  lspRename = (at: Place, newName: string) => this.call<{ edits: LspRenameEdit[] }>("POST", "/lsp/rename", { ...at, newName }).then((r) => r.edits);
  lspOrganizeImports = (at: Place) => this.call<{ edits: LspEdit[] }>("POST", "/lsp/organize-imports", at).then((r) => r.edits);
  debugStart = (root: string, path: string, breakpoints: Breakpoints = {}, options: LaunchOptions = {}) => this.call<{ session: DebugSnapshot }>("POST", "/debug/start", { root, path, breakpoints, options }).then((r) => r.session);
  debugState = (root: string, id: string) => this.call<{ session: DebugSnapshot }>("GET", "/debug/state" + this.q({ root, id })).then((r) => r.session);
  debugAction = (root: string, id: string, op: "resume" | "stepOver" | "stepInto" | "stepOut") => this.call<{ session: DebugSnapshot }>("POST", "/debug/action", { root, id, op }).then((r) => r.session);
  debugBreakpoints = (root: string, id: string, path: string, points: Point[]) => this.call("POST", "/debug/breakpoints", { root, id, path, points });
  debugEvaluate = (root: string, id: string, expression: string) => this.call<{ value: string; failed: boolean }>("POST", "/debug/evaluate", { root, id, expression });
  debugStop = (root: string, id: string) => this.call("POST", "/debug/stop", { root, id });
  coworkJobs = () => this.call<{ jobs: CoworkJob[] }>("GET", "/cowork/jobs").then((r) => r.jobs);
  coworkUpsert = (job: Partial<CoworkJob> & { title: string }) => this.call<{ job: CoworkJob }>("POST", "/cowork/jobs", job).then((r) => r.job);
  coworkCancel = (id: string) => this.call<{ job: CoworkJob | null }>("POST", "/cowork/cancel", { id }).then((r) => r.job);

  // ---------------------------------------------------------------- dev server

  devProject = (root: string) => this.call<Project>("GET", "/dev/project" + this.q({ root }));
  devStatus = (root: string) => this.call<DevState>("GET", "/dev/status" + this.q({ root }));
  devStart = (root: string, script?: string) => this.call<DevState>("POST", "/dev/start", { root, script });
  devStop = (root: string) => this.call<DevState>("POST", "/dev/stop", { root });
  devProbe = (root: string) => this.call<{ ok: boolean; status?: number; error?: string }>("GET", "/dev/probe" + this.q({ root }));

  // ---------------------------------------------------------------- terminal

  sessions = (root: string) => this.call<{ sessions: SessionInfo[]; pty: boolean }>("GET", "/term/sessions" + this.q({ root }));
  openSession = (root: string, name?: string) => this.call<{ session: SessionInfo }>("POST", "/term/sessions", { root, name }).then((r) => r.session);
  closeSession = (session: string) => this.call("POST", "/term/close", { session });
  runCommand = (session: string, command: string) => this.call<{ proc: ProcInfo }>("POST", "/term/run", { session, command }).then((r) => r.proc);
  sendInput = (session: string, data: string) => this.call("POST", "/term/input", { session, data });
  sendSignal = (session: string, signal: "SIGINT" | "SIGTERM" | "SIGKILL") => this.call("POST", "/term/signal", { session, signal });
  resize = (session: string, cols: number, rows: number) => this.call("POST", "/term/resize", { session, cols, rows });
  history = (root: string) => this.call<{ history: HistoryItem[] }>("GET", "/term/history" + this.q({ root })).then((r) => r.history);
  envNames = (root: string) => this.call<{ names: string[] }>("GET", "/env" + this.q({ root })).then((r) => r.names);
  setEnv = (root: string, set: Record<string, string>, unset: string[] = []) => this.call<{ names: string[] }>("POST", "/env", { root, set, unset }).then((r) => r.names);

  /**
   * Runs a command to completion. For the agent, the service decides from the folder's profile; mode "plan" only
   * makes it stricter. approval: the id of an approval the user granted for this exact command.
   */
  exec = (root: string, command: string, opts: { mode?: string; approval?: string; cwd?: string; timeoutMs?: number; signal?: AbortSignal } = {}) =>
    this.call<ExecResult>("POST", "/exec", { root, command, mode: opts.mode, approval: opts.approval, cwd: opts.cwd, timeoutMs: opts.timeoutMs }, opts.signal);

  /** Streams change events for a root, reconnecting after drops. Resolves when `signal` aborts. */
  watch(root: string, onEvent: (e: FsEvent) => void, onStatus: (s: { watching: boolean; watchError?: string; connected: boolean }) => void, signal: AbortSignal) {
    let seq = 0;
    return this.stream(
      () => `/watch${this.q({ root, since: seq })}`,
      (event, value) => {
        if (event === "status") onStatus({ ...(value as { watching: boolean; watchError?: string }), connected: true });
        else {
          seq = Math.max(seq, (value as FsEvent).seq);
          onEvent(value as FsEvent);
        }
      },
      () => onStatus({ watching: false, connected: false }),
      signal,
    );
  }

  /** A terminal's output and process events, from `since` on, reconnecting after drops. */
  terminal(session: string, onEvent: (e: TermEvent) => void, onSession: (s: SessionInfo | null) => void, signal: AbortSignal, since = 0) {
    let seq = since;
    return this.stream(
      () => `/term/stream${this.q({ session, since: seq })}`,
      (event, value) => {
        if (event === "session") onSession(value as SessionInfo);
        else {
          seq = Math.max(seq, (value as TermEvent).seq);
          onEvent(value as TermEvent);
        }
      },
      () => onSession(null),
      signal,
    );
  }

  private async stream(path: () => string, onMessage: (event: string, value: unknown) => void, onDrop: () => void, signal: AbortSignal) {
    for (let attempt = 0; !signal.aborted; attempt++) {
      try {
        const res = await fetch(this.url + path(), { headers: { Authorization: `Bearer ${this.token}` }, signal });
        if (res.status === 404) return onDrop(); // the session or folder is gone: stop
        if (!res.ok || !res.body) throw new Error(String(res.status));
        attempt = 0;
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = "";
        for (let r = await reader.read(); !r.done; r = await reader.read()) {
          buf += decoder.decode(r.value, { stream: true });
          let cut: number;
          while ((cut = buf.indexOf("\n\n")) !== -1) {
            const block = buf.slice(0, cut);
            buf = buf.slice(cut + 2);
            const data = /^data: (.*)$/m.exec(block)?.[1];
            if (data) onMessage(/^event: (\w+)$/m.exec(block)?.[1] ?? "message", JSON.parse(data));
          }
        }
      } catch {
        if (signal.aborted) return;
      }
      onDrop();
      await new Promise((r) => setTimeout(r, Math.min(15_000, 1000 * 2 ** attempt)));
    }
  }
}
