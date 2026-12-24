// The HTTP API, as a plain (Request) => Response function so it can be tested without opening a port.
// Every request must come from an allowed browser origin (or none, e.g. curl), to this machine's loopback
// address, with the access token. That blocks other websites and DNS-rebinding pages from using the service.
import { timingSafeEqual } from "node:crypto";
import { audit, newRoot, readAudit, saveConfig, type AgentConfig, type RootConfig } from "./config.ts";
import * as ops from "./fs.ts";
import { createHash } from "node:crypto";
import { Approvals, fingerprint, type ApprovalRequest } from "./approvals.ts";
import { classify } from "./commands.ts";
import { assessCommand, assessFile, isProfile, type Assessment, type FileOp } from "./policy.ts";
import { applySandbox, createSandbox, discardSandbox, sandboxChanges } from "./sandbox.ts";
import type { DevServers } from "./dev.ts";
import { detectProject } from "./dev.ts";
import type { EnvStore } from "./env.ts";
import * as git from "./git.ts";
import { checkRoot, FsError, resolveIn } from "./paths.ts";
import { redact, type Terminals } from "./terminal.ts";
import { AGENT_VERSION, MAX_BODY_BYTES, type Actor, type FsEvent, type RootInfo } from "./protocol.ts";
import type { Watchers } from "./watch.ts";
import type { BrowserController } from "./browser.ts";
import { COMPUTER, handleComputer } from "./computer.ts";
import { CoworkRunner } from "./cowork.ts";
import { MEDIA } from "../lib/code/file-icons.ts";
import { DebugManager, type Breakpoints, type Point } from "./debug.ts";
import type { Desktop } from "./desktop.ts";
import { LspManager } from "./lsp.ts";

/** Breakpoints as the editor sends them. */
const pointsFrom = (raw: unknown): Point[] => (Array.isArray(raw) ? raw : []).slice(0, 500).flatMap((x: unknown) => {
  const p = (x ?? {}) as Partial<Point>;
  const text = (v: unknown) => (typeof v === "string" && v ? v.slice(0, 1000) : undefined);
  return Number.isInteger(p.line) ? [{ line: p.line!, condition: text(p.condition), log: text(p.log), hits: Number.isInteger(p.hits) ? p.hits : undefined, off: p.off === true }] : [];
});

export type AgentState = {
  config: AgentConfig;
  watchers: Watchers;
  terminals?: Terminals;
  env?: EnvStore;
  dev?: DevServers;
  approvals?: Approvals;
  isolation?: boolean; // sandboxes are confined by the OS (macOS sandbox-exec)
  browser?: BrowserController; // browser automation (own profile, visible window)
  desktop?: Desktop; // macOS accessibility
  lsp?: LspManager;
  debug?: DebugManager;
  cowork?: CoworkRunner;
  save?: (c: AgentConfig) => Promise<void>;
};

// Agent commands: CPU time and file size limits (on top of the time limit and output cap).
const LIMITS = "ulimit -t 900 2>/dev/null; ulimit -f 4194304 2>/dev/null; ";

const LOOPBACK = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/;

function sameToken(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function createHandler(state: AgentState) {
  const save = state.save ?? saveConfig;
  const approvals = (state.approvals ??= new Approvals());
  const lsp = (state.lsp ??= new LspManager());
  const debug = (state.debug ??= new DebugManager());
  const cowork = (state.cowork ??= new CoworkRunner());
  const info = (r: RootConfig): RootInfo => ({
    id: r.id, name: r.name, path: r.path, ignore: r.ignore, deny: r.deny, ...state.watchers.status(r.id),
    profile: r.profile ?? "ask",
    ...(r.sandboxOf ? { sandboxOf: r.sandboxOf, isolation: state.isolation ? "os" as const : "copy" as const } : {}),
  });

  /**
   * The permission decision for one agent operation, made here. "ask" refuses with an approval record unless the
   * request carries an approval the user granted for exactly this operation.
   */
  async function gate(root: RootConfig, a: Assessment, req: Omit<ApprovalRequest, "risk" | "label" | "reason">, print: unknown, approval: unknown) {
    const fp = fingerprint({ root: root.id, ...(print as object) });
    if (a.decision === "deny") {
      await audit({ op: "denied", actor: "agent", root: root.path, what: req.summary, risk: a.risk, reason: a.reason }).catch(() => {});
      throw new FsError("denied", `Not allowed for the agent: ${a.label.toLowerCase()} (${a.reason}). If it is needed, do it yourself.`, 403, { risk: a.risk });
    }
    if (a.decision === "ask" && !approvals.consume(approval, root.id, fp)) {
      const rec = approvals.request(root.id, fp, { ...req, risk: a.risk, label: a.label, reason: a.reason });
      throw new FsError("needs_approval", `Needs your approval: ${a.label.toLowerCase()} (${a.reason}).`, 403, { approval: rec });
    }
  }
  const profileOf = (r: RootConfig) => r.profile ?? "ask";
  const sha = (s: string) => createHash("sha256").update(s).digest("hex");
  /** A checkpoint before risky work, when the folder is a Git repository. Never blocks the operation. */
  const checkpointFirst = (root: RootConfig, label: string) => git.createCheckpoint(root.path, label).then((c) => c.id, () => null);
  async function agentFile(actor: Actor, root: RootConfig, op: FileOp, b: Record<string, unknown>, print: Record<string, unknown>, summary: string, mode: unknown) {
    if (actor !== "agent") return;
    const a = assessFile(op, profileOf(root), typeof mode === "string" ? mode : undefined);
    await gate(root, a, { kind: "file", summary }, { op, ...print }, b.approval);
    if (a.checkpoint) await checkpointFirst(root, `Before the agent: ${summary}`);
  }
  const rootOf = (id: unknown) => {
    const r = state.config.roots.find((x) => x.id === id);
    if (!r) throw new FsError("unknown_root", "That workspace is not approved (or was removed). Open the folder again.", 404);
    return r;
  };

  return async function handle(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const origin = req.headers.get("origin");
    const cors: Record<string, string> = {};
    if (origin) {
      if (!state.config.origins.includes(origin)) return json({ error: { code: "origin", message: `Origin ${origin} is not allowed. Start the service with --origin ${origin}.` } }, 403);
      Object.assign(cors, { "Access-Control-Allow-Origin": origin, Vary: "Origin" });
    }
    if (!LOOPBACK.test(url.host)) return json({ error: { code: "host", message: "Use http://127.0.0.1." } }, 403, cors);
    if (req.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: { ...cors, "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE", "Access-Control-Allow-Headers": "authorization, content-type, x-devspace-actor", "Access-Control-Allow-Private-Network": "true", "Access-Control-Max-Age": "600" },
      });
    }
    if (url.pathname === "/health") return json({ ok: true, name: "devspace-local", version: AGENT_VERSION }, 200, cors);
    const auth = req.headers.get("authorization") ?? "";
    if (!auth.startsWith("Bearer ") || !sameToken(auth.slice(7), state.config.token)) {
      return json({ error: { code: "token", message: "Wrong or missing access token. Copy it from the service's terminal into Settings › Local." } }, 401, cors);
    }
    const actor: Actor = req.headers.get("x-devspace-actor") === "agent" ? "agent" : "user";

    try {
      const q = url.searchParams;
      const body = async (): Promise<Record<string, unknown>> => {
        if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) throw new FsError("too_large", "Request too large.", 413);
        const text = await req.text();
        if (text.length > MAX_BODY_BYTES) throw new FsError("too_large", "Request too large.", 413);
        try {
          const v: unknown = text ? JSON.parse(text) : {};
          if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error();
          return v as Record<string, unknown>;
        } catch {
          throw new FsError("bad_request", "The body must be a JSON object.");
        }
      };
      const done = (op: string, root: RootConfig, detail: Record<string, unknown>) => audit({ op, actor, root: root.path, ...detail }).catch(() => {});
      const route = `${req.method} ${url.pathname}`;

      switch (route) {
        case "GET /roots":
          return json({ roots: state.config.roots.map(info) }, 200, cors);
        case "POST /roots": {
          if (actor !== "user") throw new FsError("forbidden", "Only you can approve a folder, not the agent.", 403);
          const real = await checkRoot(String((await body()).path ?? ""));
          let root = state.config.roots.find((r) => r.path === real);
          if (!root) {
            root = newRoot(real);
            state.config.roots.push(root);
            await save(state.config);
            await audit({ op: "approve_root", path: real });
          }
          state.watchers.start(root);
          return json({ root: info(root) }, 200, cors);
        }
        case "GET /fs/list": {
          const root = rootOf(q.get("root"));
          state.watchers.start(root);
          return json({ entries: await ops.list(root, q.get("path") ?? "", { showIgnored: q.get("ignored") === "1" }) }, 200, cors);
        }
        case "GET /fs/read":
          return json({ file: await ops.read(rootOf(q.get("root")), q.get("path"), actor) }, 200, cors);
        case "GET /fs/media": {
          if (actor !== "user") throw new FsError("forbidden", "Only you can preview files.", 403);
          const m = await ops.media(rootOf(q.get("root")), q.get("path"), MEDIA);
          // Never treated as a page, whatever is inside.
          return new Response(m.bytes, { headers: { ...cors, "Content-Type": m.type, "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox; default-src 'none'" } });
        }
        case "GET /fs/files":
          return json(await ops.files(rootOf(q.get("root")), q.get("path") ?? "", Math.min(Number(q.get("max") ?? 5000) || 5000, 20_000)), 200, cors);
        case "GET /fs/search":
          return json(await ops.search(rootOf(q.get("root")), q.get("pattern") ?? "", q.get("path") ?? "", actor, Math.min(Number(q.get("max") ?? 200) || 200, 1000), q.get("case") === "1"), 200, cors);
        case "POST /fs/write": {
          const b = await body();
          const root = rootOf(b.root);
          const target = await resolveIn(root.path, b.path);
          await agentFile(actor, root, target.exists ? "write" : "create", b, { path: target.rel, content: sha(String(b.content ?? "")) }, `${target.exists ? "Write" : "Create"} ${target.rel}`, b.mode);
          const file = await ops.write(root, b as ops.WriteInput, actor);
          await done("write", root, { path: file.path, bytes: file.size });
          return json({ file: { ...file, content: null } }, 200, cors);
        }
        case "POST /fs/mkdir": {
          const b = await body();
          const root = rootOf(b.root);
          await agentFile(actor, root, "mkdir", b, { path: b.path }, `Create folder ${String(b.path)}`, b.mode);
          const r = await ops.mkdir(root, b.path);
          await done("mkdir", root, r);
          return json(r, 200, cors);
        }
        case "POST /fs/rename": {
          const b = await body();
          const root = rootOf(b.root);
          await agentFile(actor, root, "rename", b, { from: b.from, to: b.to }, `Rename ${String(b.from)} to ${String(b.to)}`, b.mode);
          const r = await ops.rename(root, b.from, b.to, actor, b.overwrite === true);
          await done("rename", root, r);
          return json(r, 200, cors);
        }
        case "POST /fs/copy": {
          const b = await body();
          const root = rootOf(b.root);
          await agentFile(actor, root, "create", b, { from: b.from, to: b.to }, `Copy ${String(b.from)} to ${String(b.to)}`, b.mode);
          const r = await ops.copy(root, b.from, b.to, actor);
          await done("copy", root, r);
          return json(r, 200, cors);
        }
        case "POST /fs/remove": {
          const b = await body();
          const root = rootOf(b.root);
          await agentFile(actor, root, "delete", b, { path: b.path, recursive: b.recursive === true }, `Delete ${String(b.path)}`, b.mode);
          const r = await ops.remove(root, b.path, actor, b.recursive === true);
          await done("remove", root, { path: r.path, trash: r.id });
          return json({ trashId: r.id, path: r.path }, 200, cors);
        }
        case "POST /fs/restore": {
          const b = await body();
          const root = rootOf(b.root);
          const r = await ops.restore(root, b.trashId);
          await done("restore", root, { path: r.path, trash: r.id });
          return json({ path: r.path }, 200, cors);
        }
        case "GET /watch":
          return stream(rootOf(q.get("root")), Number(q.get("since") ?? 0), req.signal, cors);
        case "GET /approvals":
          if (actor !== "user") throw new FsError("forbidden", "Only you can see approvals.", 403);
          return json({ approvals: approvals.pending(q.get("root") === COMPUTER ? COMPUTER : rootOf(q.get("root")).id) }, 200, cors);
        case "POST /approvals/decide": {
          // Only a user request can approve; the agent can never approve its own operations.
          if (actor !== "user") throw new FsError("forbidden", "The agent can't approve its own requests.", 403);
          const b = await body();
          const a = approvals.decide(String(b.id ?? ""), b.approve === true);
          if (!a) throw new FsError("not_found", "That approval request expired or was already answered. Ask the agent to try again.", 404);
          if (a.root === COMPUTER) {
            await audit({ op: b.approve === true ? "approved" : "declined", actor, root: COMPUTER, what: a.summary }).catch(() => {});
            return json({ approval: a }, 200, cors);
          }
          const root = rootOf(a.root);
          await done(b.approve === true ? "approved" : "declined", root, { what: a.summary, risk: a.risk });
          return json({ approval: a }, 200, cors);
        }
        case "GET /audit": {
          if (actor !== "user") throw new FsError("forbidden", "Only you can read the activity log.", 403);
          const root = rootOf(q.get("root"));
          return json({ entries: await readAudit(root.path, Math.min(Number(q.get("limit") ?? 200) || 200, 1000)) }, 200, cors);
        }
        case "POST /sandbox": {
          if (actor !== "user") throw new FsError("forbidden", "Only you can create a sandbox.", 403);
          const source = rootOf((await body()).root);
          const sandbox = await createSandbox(source);
          state.config.roots.push(sandbox);
          await save(state.config);
          await done("sandbox_create", source, { sandbox: sandbox.path, isolation: state.isolation ? "os" : "copy" });
          return json({ root: info(sandbox) }, 200, cors);
        }
        case "GET /sandbox/changes": {
          const sandbox = rootOf(q.get("root"));
          return json({ changes: await sandboxChanges(sandbox) }, 200, cors);
        }
        case "POST /sandbox/apply": {
          if (actor !== "user") throw new FsError("forbidden", "Only you can apply a sandbox.", 403);
          const sandbox = rootOf((await body()).root);
          const original = rootOf(sandbox.sandboxOf);
          const checkpoint = await checkpointFirst(original, `Before applying the sandbox`);
          const r = await applySandbox(sandbox, original, async (rel) => void (await ops.remove(original, rel, "user", true)));
          await done("sandbox_apply", original, { applied: r.applied.length, conflicts: r.conflicts.length, checkpoint });
          return json({ ...r, checkpoint }, 200, cors);
        }
        case "POST /sandbox/discard": {
          if (actor !== "user") throw new FsError("forbidden", "Only you can discard a sandbox.", 403);
          const sandbox = rootOf((await body()).root);
          await discardSandbox(sandbox);
          state.watchers.stop(sandbox.id);
          state.terminals?.closeRoot(sandbox.id);
          state.config.roots = state.config.roots.filter((r) => r.id !== sandbox.id);
          await save(state.config);
          await done("sandbox_discard", rootOf(sandbox.sandboxOf), { sandbox: sandbox.path });
          return json({ ok: true }, 200, cors);
        }
      }
      if (/^\/(browser|desktop|computer)\//.test(url.pathname)) {
        const r = await handleComputer({ route, actor, q, body, config: state.config, save, approvals, browser: state.browser, desktop: state.desktop, ok: (data) => json(data, 200, cors) });
        if (r) return r;
      }
      if (url.pathname.startsWith("/cowork/")) {
        // Background Cowork jobs belong to you, not to one folder.
        if (actor !== "user") throw new FsError("forbidden", "Only you can manage Cowork jobs.", 403);
        if (route === "GET /cowork/jobs") return json({ jobs: cowork.list() }, 200, cors);
        const b = await body();
        if (route === "POST /cowork/jobs") return json({ job: cowork.upsert({ id: typeof b.id === "string" ? b.id : undefined, title: String(b.title ?? "Task"), status: b.status as never, progress: typeof b.progress === "string" ? b.progress : undefined, result: typeof b.result === "string" ? b.result : undefined, error: typeof b.error === "string" ? b.error : undefined }) }, 200, cors);
        if (route === "POST /cowork/cancel") return json({ job: cowork.cancel(String(b.id ?? "")) }, 200, cors);
      }
      if (/^\/(git|dev|lsp|debug)\//.test(url.pathname)) {
        // Git and dev servers act for the user (the agent uses the terminal, under its command policy).
        // The agent may read Git status and file versions; every change (stage, commit, branch, discard, restore) is yours.
        const agentReadable = route === "GET /git/status" || route === "GET /git/show";
        if (actor !== "user" && !agentReadable) throw new FsError("forbidden", "Only you can use Source Control, the dev server, code help and the debugger directly.", 403);
        const b = req.method === "POST" ? await body() : {};
        const root = rootOf(req.method === "POST" ? b.root : q.get("root"));
        const paths = async (v: unknown) => {
          if (!Array.isArray(v) || !v.length || v.length > 5000) throw new FsError("bad_request", "List the files.");
          const out: string[] = [];
          for (const p of v) {
            const r = await resolveIn(root.path, p);
            if (!r.rel) throw new FsError("bad_request", "Name files, not the whole folder.");
            out.push(r.rel);
          }
          return out;
        };
        const ok = (data: unknown = { ok: true }) => json(data, 200, cors);
        /** The place in a file a code-help request is about, with the text being edited (saved or not). */
        const place = async () => {
          const [rel] = await paths([b.path]);
          const unsaved: Record<string, string> = {};
          for (const [p, text] of Object.entries((b.unsaved ?? {}) as Record<string, unknown>)) if (typeof text === "string") unsaved[(await paths([p]))[0]] = text;
          if (typeof b.content === "string") unsaved[rel] = b.content;
          return { rel, unsaved, line: Number(b.line ?? 1), col: Number(b.col ?? 1) };
        };
        switch (route) {
          case "GET /git/status":
            return ok(await git.status(root.path));
          case "POST /git/init":
            await git.init(root.path);
            await done("git_init", root, {});
            return ok();
          case "POST /git/stage":
            await git.stage(root.path, await paths(b.paths));
            return ok();
          case "POST /git/unstage":
            await git.unstage(root.path, await paths(b.paths));
            return ok();
          case "POST /git/resolve": {
            const [rel] = await paths([b.path]);
            const file = await ops.read(root, rel, "user");
            if (file.content !== null && git.hasMarkers(file.content) && b.force !== true) throw new FsError("markers", `${rel} still has conflict markers (<<<<<<<, =======, >>>>>>>). Edit them out first.`, 409);
            await git.stage(root.path, [rel]);
            return ok();
          }
          case "POST /git/commit": {
            const c = await git.commit(root.path, String(b.message ?? ""), { amend: b.amend === true });
            await done("git_commit", root, { hash: c.hash, subject: c.subject });
            return ok(c);
          }
          case "GET /git/branches":
            return ok({ branches: await git.branches(root.path) });
          case "POST /git/switch": {
            await git.switchBranch(root.path, String(b.branch ?? ""), { create: b.create === true });
            await done("git_switch", root, { branch: b.branch, create: b.create === true });
            return ok();
          }
          case "GET /git/show": {
            const [rel] = await paths([q.get("path")]);
            const ref = q.get("ref") ?? "HEAD";
            return ok({ content: await git.show(root.path, rel, actor === "user" || ref === "index" ? ref : "HEAD") });
          }
          case "POST /git/discard": {
            // Recoverable: a checkpoint first (tracked files), untracked files go to the trash.
            const list = await paths(b.paths);
            const st = await git.status(root.path);
            if (!st.repo) throw new FsError("not_repo", "This folder is not a Git repository.", 409);
            const untracked = new Set(st.files.filter((f) => f.untracked).map((f) => f.path));
            const checkpoint = await git.createCheckpoint(root.path, `Before discarding ${list.length === 1 ? list[0] : `${list.length} files`}`);
            const tracked = list.filter((p) => !untracked.has(p));
            await git.discard(root.path, tracked);
            for (const p of list.filter((x) => untracked.has(x))) await ops.remove(root, p, "user", true);
            await done("git_discard", root, { paths: list, checkpoint: checkpoint.id });
            return ok({ checkpoint: checkpoint.id });
          }
          case "GET /git/checkpoints":
            return ok({ checkpoints: await git.listCheckpoints(root.path) });
          case "POST /git/checkpoints":
            return ok({ checkpoint: await git.createCheckpoint(root.path, String(b.label ?? "Checkpoint")) });
          case "GET /git/checkpoint-changes":
            return ok({ changes: await git.checkpointChanges(root.path, String(q.get("id") ?? "")) });
          case "POST /git/restore": {
            const r = await git.restoreCheckpoint(root.path, String(b.id ?? ""), async (rel) => void (await ops.remove(root, rel, "user", true)));
            await done("checkpoint_restore", root, { id: b.id, restored: r.restored.length, removed: r.removed.length, before: r.before });
            return ok(r);
          }
          case "GET /git/remotes":
            return ok({ remotes: await git.remotes(root.path) });
          case "POST /git/remote-add":
            await git.addRemote(root.path, String(b.name ?? ""), String(b.url ?? ""));
            await done("git_remote_add", root, { name: b.name, url: b.url });
            return ok({});
          case "POST /git/remote-remove":
            await git.removeRemote(root.path, String(b.name ?? ""));
            await done("git_remote_remove", root, { name: b.name });
            return ok({});
          case "POST /git/fetch": {
            const fp = fingerprint({ root: root.id, op: "git_fetch", remote: b.remote ?? "origin" });
            if (!approvals.consume(b.approval, root.id, fp)) {
              const rec = approvals.request(root.id, fp, { kind: "command", summary: `git fetch ${b.remote ?? "origin"}`, risk: "high", label: "Remote Git fetch", reason: "connects to a remote repository" });
              throw new FsError("needs_approval", "Needs your approval to fetch from remote.", 403, { approval: rec });
            }
            const output = await git.fetch(root.path, typeof b.remote === "string" ? b.remote : "origin");
            await done("git_fetch", root, { remote: b.remote ?? "origin" });
            return ok({ output });
          }
          case "POST /git/pull": {
            const fp = fingerprint({ root: root.id, op: "git_pull", remote: b.remote ?? "", branch: b.branch ?? "" });
            if (!approvals.consume(b.approval, root.id, fp)) {
              const rec = approvals.request(root.id, fp, { kind: "command", summary: `git pull ${b.remote ?? ""} ${b.branch ?? ""}`.trim(), risk: "high", label: "Remote Git pull", reason: "downloads and merges from a remote repository" });
              throw new FsError("needs_approval", "Needs your approval to pull from remote.", 403, { approval: rec });
            }
            const output = await git.pull(root.path, typeof b.remote === "string" ? b.remote : undefined, typeof b.branch === "string" ? b.branch : undefined);
            await done("git_pull", root, { remote: b.remote, branch: b.branch });
            return ok({ output });
          }
          case "POST /git/push": {
            const fp = fingerprint({ root: root.id, op: "git_push", remote: b.remote ?? "", branch: b.branch ?? "" });
            if (!approvals.consume(b.approval, root.id, fp)) {
              const rec = approvals.request(root.id, fp, { kind: "command", summary: `git push ${b.remote ?? ""} ${b.branch ?? ""}`.trim(), risk: "high", label: "Remote Git push", reason: "uploads commits to a remote repository" });
              throw new FsError("needs_approval", "Needs your approval to push to remote.", 403, { approval: rec });
            }
            const output = await git.push(root.path, typeof b.remote === "string" ? b.remote : undefined, typeof b.branch === "string" ? b.branch : undefined, b.setUpstream === true);
            await done("git_push", root, { remote: b.remote, branch: b.branch });
            return ok({ output });
          }
          case "POST /git/clone": {
            const fp = fingerprint({ root: root.id, op: "git_clone", url: b.url ?? "" });
            if (!approvals.consume(b.approval, root.id, fp)) {
              const rec = approvals.request(root.id, fp, { kind: "command", summary: `git clone ${b.url ?? ""}`, risk: "high", label: "Remote Git clone", reason: "clones a remote repository into this folder" });
              throw new FsError("needs_approval", "Needs your approval to clone a remote repository.", 403, { approval: rec });
            }
            const r = await git.cloneRepo(root.path, String(b.url ?? ""), typeof b.dir === "string" ? b.dir : undefined);
            await done("git_clone", root, { url: b.url, dir: r.dir });
            return ok(r);
          }
          case "GET /git/stash":
            return ok({ stashes: await git.stashList(root.path) });
          case "POST /git/stash-push":
            await git.stashPush(root.path, typeof b.message === "string" ? b.message : undefined);
            await done("git_stash_push", root, {});
            return ok({});
          case "POST /git/stash-pop":
            await git.stashPop(root.path, typeof b.ref === "string" ? b.ref : undefined);
            await done("git_stash_pop", root, { ref: b.ref });
            return ok({});
          case "POST /git/stash-drop":
            await git.stashDrop(root.path, String(b.ref ?? ""));
            await done("git_stash_drop", root, { ref: b.ref });
            return ok({});
          case "GET /git/blame": {
            const [rel] = await paths([q.get("path")]);
            return ok({ lines: await git.blame(root.path, rel) });
          }
          case "GET /git/commit-files":
            return ok({ files: await git.commitFiles(root.path, q.get("hash") ?? "") });
          case "GET /git/file-log": {
            const [rel] = await paths([q.get("path")]);
            return ok({ commits: await git.fileLog(root.path, rel) });
          }
          case "POST /git/stage-text": {
            const [rel] = await paths([b.path]);
            if (typeof b.content !== "string") throw new FsError("bad_request", "Provide the text to stage.");
            await git.stageText(root.path, rel, b.content, typeof b.expect === "string" ? b.expect : null);
            return ok();
          }
          case "GET /git/tags":
            return ok({ tags: await git.tags(root.path) });
          case "POST /git/tag-create":
            await git.createTag(root.path, String(b.name ?? "").trim(), typeof b.commit === "string" && b.commit ? b.commit : "HEAD", String(b.message ?? ""));
            await done("git_tag", root, { name: b.name });
            return ok();
          case "POST /git/tag-delete":
            await git.deleteTag(root.path, String(b.name ?? ""));
            await done("git_tag_delete", root, { name: b.name });
            return ok();
          case "POST /git/operation": {
            const op = git.OPERATIONS.find((x) => x === b.op);
            const action = (["start", "continue", "skip", "abort"] as const).find((x) => x === b.action);
            if (!op || !action) throw new FsError("bad_request", "Unknown Git operation.");
            const r = await git.operate(root.path, op, action, String(b.ref ?? ""));
            await done(`git_${op}_${action}`, root, { ref: b.ref, conflicts: r.conflicts });
            return ok(r);
          }
          case "GET /git/log":
            return ok({ commits: await git.log(root.path, q.get("limit") ? Number(q.get("limit")) : 50) });
          case "POST /lsp/diagnostics": {
            const at = await place();
            return ok({ diagnostics: await lsp.diagnostics(root.path, at.rel, at.unsaved) });
          }
          case "POST /lsp/hover": {
            const at = await place();
            return ok({ hover: await lsp.hover(root.path, at.rel, at.line, at.col, at.unsaved) });
          }
          case "POST /lsp/complete": {
            const at = await place();
            return ok({ completions: await lsp.complete(root.path, at.rel, at.line, at.col, at.unsaved) });
          }
          case "POST /lsp/signature": {
            const at = await place();
            return ok({ signature: await lsp.signature(root.path, at.rel, at.line, at.col, at.unsaved) });
          }
          case "POST /lsp/organize-imports": {
            const at = await place();
            return ok({ edits: await lsp.organizeImports(root.path, at.rel, at.unsaved) });
          }
          case "POST /lsp/format": {
            const at = await place();
            return ok({ edits: await lsp.format(root.path, at.rel, at.unsaved) });
          }
          case "POST /lsp/definition": {
            const at = await place();
            return ok({ locations: await lsp.definition(root.path, at.rel, at.line, at.col, at.unsaved, b.kind === "type" || b.kind === "implementation" ? b.kind : "definition") });
          }
          case "POST /lsp/symbols": {
            const unsaved = Object.fromEntries(Object.entries((b.unsaved ?? {}) as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string"));
            return ok({ symbols: await lsp.symbols(root.path, String(b.query ?? "").slice(0, 200), unsaved) });
          }
          case "POST /lsp/references": {
            const at = await place();
            return ok({ locations: await lsp.references(root.path, at.rel, at.line, at.col, at.unsaved) });
          }
          case "POST /lsp/rename": {
            const at = await place();
            const newName = String(b.newName ?? "").trim();
            if (!newName) throw new FsError("bad_request", "Provide a new name.");
            return ok({ edits: await lsp.rename(root.path, at.rel, at.line, at.col, newName, at.unsaved) });
          }
          case "POST /debug/start": {
            const [rel] = await paths([b.path]);
            const breakpoints: Breakpoints = {};
            for (const [p, lines] of Object.entries((b.breakpoints ?? {}) as Record<string, unknown>)) {
              if (Array.isArray(lines) && lines.length) breakpoints[(await paths([p]))[0]] = pointsFrom(lines);
            }
            const o = (b.options ?? {}) as Record<string, unknown>;
            const strings = (v: unknown) => (Array.isArray(v) ? v.map(String).slice(0, 200) : []);
            const cwd = typeof o.cwd === "string" && o.cwd ? (await paths([o.cwd]))[0] : "";
            const env = Object.fromEntries(Object.entries((o.env ?? {}) as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string"));
            const snap = await debug.start(root.path, rel, breakpoints, { args: strings(o.args), nodeArgs: strings(o.nodeArgs), cwd, env, stopOnEntry: o.stopOnEntry === true, stopOnError: o.stopOnError === "uncaught" || o.stopOnError === "all" ? o.stopOnError : undefined });
            await done("debug_start", root, { path: rel });
            return ok({ session: snap });
          }
          case "GET /debug/state":
            return ok({ session: debug.state(String(q.get("id") ?? "")) });
          case "POST /debug/action": {
            const op = b.op === "resume" || b.op === "stepOver" || b.op === "stepInto" || b.op === "stepOut" ? b.op : "resume";
            return ok({ session: await debug.action(String(b.id ?? ""), op) });
          }
          case "POST /debug/breakpoints": {
            const [rel] = await paths([b.path]);
            await debug.setBreakpoints(String(b.id ?? ""), rel, pointsFrom(b.points));
            return ok();
          }
          case "POST /debug/evaluate":
            return ok(await debug.evaluate(String(b.id ?? ""), String(b.expression ?? "")).catch((e: Error) => ({ value: e.message, failed: true })));
          case "POST /debug/stop":
            debug.stop(String(b.id ?? ""));
            return ok({});
          case "GET /dev/project":
            return ok(await detectProject(root.path));
          case "GET /dev/status":
            return ok(state.dev ? state.dev.status(root.id) : { state: "idle" });
          case "POST /dev/start": {
            if (!state.dev) throw new FsError("unavailable", "Dev servers are not enabled in this service.", 503);
            await state.env?.load(root.id);
            const s = await state.dev.start(root, typeof b.script === "string" ? b.script : undefined);
            await done("dev_start", root, { command: s.command });
            return ok(s);
          }
          case "POST /dev/stop":
            return ok(state.dev ? state.dev.stop(root.id) : { state: "idle" });
          case "GET /dev/probe":
            return ok(state.dev ? await state.dev.probe(root.id) : { ok: false });
        }
        return json({ error: { code: "not_found", message: `No such endpoint: ${route}` } }, 404, cors);
      }
      if (url.pathname.startsWith("/term/") || url.pathname === "/exec" || url.pathname === "/env") {
        const terminals = state.terminals;
        const env = state.env;
        if (!terminals || !env) throw new FsError("unavailable", "The terminal is not enabled in this service.", 503);
        const userOnly = () => {
          if (actor !== "user") throw new FsError("forbidden", "Only you can use the terminal directly; the agent's commands go through approval.", 403);
        };
        const sessionOf = (id: unknown) => {
          const session = terminals.get(String(id ?? ""));
          rootOf(session.root.id); // the folder must still be approved
          return session;
        };
        switch (route) {
          case "GET /term/sessions":
            return json({ sessions: terminals.list(rootOf(q.get("root")).id), pty: terminals.ptyAvailable }, 200, cors);
          case "GET /term/history":
            userOnly();
            return json({ history: (await terminals.historyFor(rootOf(q.get("root")).id)).slice(-200) }, 200, cors);
          case "GET /term/stream": {
            const session = sessionOf(q.get("session"));
            const since = Number(q.get("since") ?? 0);
            return sse(
              (send) => {
                send(terminals.info(session), "session");
                terminals.since(session.id, since).forEach((e) => send(e));
                return terminals.subscribe(session.id, (e) => send(e));
              },
              req.signal,
              cors,
            );
          }
          case "POST /term/sessions": {
            userOnly();
            const b = await body();
            const root = rootOf(b.root);
            await env.load(root.id);
            const name = typeof b.name === "string" && b.name.trim() ? b.name.trim().slice(0, 40) : `Terminal ${terminals.list(root.id).filter((x) => x.kind === "user").length + 1}`;
            return json({ session: terminals.create(root, name) }, 200, cors);
          }
          case "POST /term/run": {
            userOnly();
            const b = await body();
            const session = sessionOf(b.session);
            await env.load(session.root.id);
            const command = String(b.command ?? "");
            const { proc } = terminals.run(session.id, command, { actor, interactive: true });
            await audit({ op: "command", actor, root: session.root.path, command, class: classify(command).cls }).catch(() => {});
            return json({ proc }, 200, cors);
          }
          case "POST /term/input": {
            userOnly();
            const b = await body();
            terminals.input(sessionOf(b.session).id, String(b.data ?? ""));
            return json({ ok: true }, 200, cors);
          }
          case "POST /term/signal": {
            const b = await body();
            const session = sessionOf(b.session);
            if (actor !== "user" && session.kind !== "agent") throw new FsError("forbidden", "The agent can only stop its own commands.", 403);
            const sig = b.signal === "SIGKILL" ? "SIGKILL" : b.signal === "SIGTERM" ? "SIGTERM" : "SIGINT";
            terminals.signal(session.id, sig);
            return json({ ok: true }, 200, cors);
          }
          case "POST /term/resize": {
            const b = await body();
            terminals.resize(sessionOf(b.session).id, Number(b.cols), Number(b.rows));
            return json({ ok: true }, 200, cors);
          }
          case "POST /term/close": {
            userOnly();
            terminals.close(sessionOf((await body()).session).id);
            return json({ ok: true }, 200, cors);
          }
          case "GET /env":
            userOnly();
            return json({ names: Object.keys(await env.load(rootOf(q.get("root")).id)).sort() }, 200, cors);
          case "POST /env": {
            userOnly();
            const b = await body();
            const root = rootOf(b.root);
            const names = await env.update(root.id, (b.set && typeof b.set === "object" ? b.set : {}) as Record<string, unknown>, Array.isArray(b.unset) ? b.unset : []);
            await audit({ op: "env", root: root.path, names }).catch(() => {});
            return json({ names }, 200, cors);
          }
          case "POST /exec": {
            // A command run to completion, for the agent (or a quick check). Decisions are made here, not in the browser.
            const b = await body();
            const root = rootOf(b.root);
            const command = String(b.command ?? "");
            const dir = await resolveIn(root.path, typeof b.cwd === "string" ? b.cwd : "");
            if (!dir.exists) throw new FsError("not_found", `${dir.rel} does not exist.`, 404);
            const mode = typeof b.mode === "string" ? b.mode : undefined;
            let assessment = assessCommand(command, profileOf(root), mode);
            // Risky work runs on its own only if it can be undone: without Git there is no checkpoint, so ask instead.
            if (actor === "agent" && assessment.decision === "allow" && assessment.checkpoint && !root.sandboxOf && !(await git.repoInfo(root.path))) {
              assessment = { ...assessment, decision: "ask", reason: `${assessment.reason}; this folder is not a Git repository, so no checkpoint can be taken first` };
            }
            const { cls, reason } = assessment;
            let checkpoint: string | null = null;
            if (actor === "agent") {
              await gate(root, assessment, { kind: "command", summary: `$ ${command}${dir.rel ? `   (in ${dir.rel})` : ""}` }, { command, cwd: dir.rel }, b.approval);
              if (assessment.checkpoint) checkpoint = await checkpointFirst(root, `Before the agent ran: ${command}`);
            }
            await env.load(root.id);
            const session = terminals.agentSession(root);
            const timeoutMs = Math.min(Math.max(Number(b.timeoutMs) || 120_000, 1000), 600_000);
            const { done } = terminals.run(session.id, command, { actor, timeoutMs, capture: 200_000, cwd: dir.abs, prelude: actor === "agent" ? LIMITS : undefined });
            const stop = () => { try { terminals.signal(session.id, "SIGTERM"); } catch { /* finished */ } };
            req.signal.addEventListener("abort", stop, { once: true });
            const r = await done;
            req.signal.removeEventListener("abort", stop);
            await audit({ op: "exec", actor, root: root.path, command, class: cls, risk: assessment.risk, profile: profileOf(root), approval: typeof b.approval === "string" ? b.approval : null, checkpoint, status: r.proc.status, code: r.proc.code }).catch(() => {});
            return json({ ...r, output: actor === "agent" ? redact(r.output, env.secrets(root.id)) : r.output, class: cls, reason, risk: assessment.risk, checkpoint, timedOut: r.proc.status === "timeout" }, 200, cors);
          }
        }
      }
      const rootRoute = /^\/roots\/([\w-]+)$/.exec(url.pathname);
      if (rootRoute && (req.method === "PATCH" || req.method === "DELETE")) {
        if (actor !== "user") throw new FsError("forbidden", "Only you can change approved folders.", 403);
        const root = rootOf(rootRoute[1]);
        if (req.method === "DELETE") {
          state.watchers.stop(root.id);
          state.terminals?.closeRoot(root.id);
          state.config.roots = state.config.roots.filter((r) => r.id !== root.id);
          await save(state.config);
          await audit({ op: "remove_root", path: root.path });
          return json({ ok: true }, 200, cors);
        }
        const b = await body();
        const names = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && /^[\w.*@+-]{1,100}$/.test(x)) : undefined);
        root.ignore = names(b.ignore) ?? root.ignore;
        root.deny = names(b.deny) ?? root.deny;
        if (b.profile !== undefined) {
          if (!isProfile(b.profile) || b.profile === "sandboxed") throw new FsError("bad_request", "Profile must be ask, balanced or autonomous (sandboxes are created separately).");
          if (root.sandboxOf) throw new FsError("bad_request", "A sandbox always uses the sandboxed profile.");
          if (b.profile !== root.profile) await audit({ op: "profile", root: root.path, from: profileOf(root), to: b.profile }).catch(() => {});
          root.profile = b.profile;
        }
        await save(state.config);
        return json({ root: info(root) }, 200, cors);
      }
      return json({ error: { code: "not_found", message: `No such endpoint: ${route}` } }, 404, cors);
    } catch (e) {
      if (e instanceof FsError) return json({ error: { code: e.code, message: e.message, ...e.extra } }, e.status, cors);
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "EACCES" || code === "EPERM") return json({ error: { code: "permission", message: "The operating system denied access to that file." } }, 403, cors);
      return json({ error: { code: "internal", message: (e as Error).message } }, 500, cors);
    }
  };

  function stream(root: RootConfig, since: number, signal: AbortSignal, cors: Record<string, string>): Response {
    state.watchers.start(root);
    return sse((send) => {
      send(state.watchers.status(root.id), "status");
      state.watchers.since(root.id, since).forEach((e) => send(e));
      return state.watchers.subscribe(root.id, (e: FsEvent) => send(e));
    }, signal, cors);
  }

  /** A server-sent event stream: `open` sends the initial state and returns an unsubscribe function. */
  function sse(open: (send: (data: unknown, event?: string) => void) => () => void, signal: AbortSignal, cors: Record<string, string>): Response {
    const enc = new TextEncoder();
    let stop = () => {};
    const body = new ReadableStream<Uint8Array>({
      start(ctrl) {
        const send = (data: unknown, event = "message") => {
          try { ctrl.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)); } catch { /* closed */ }
        };
        const off = open(send);
        const beat = setInterval(() => {
          try { ctrl.enqueue(enc.encode(": ping\n\n")); } catch { stop(); } // closed without telling us
        }, 20_000);
        beat.unref?.(); // a keep-alive ping alone never keeps the service process running
        let stopped = false;
        stop = () => {
          if (stopped) return;
          stopped = true;
          off();
          clearInterval(beat);
          try { ctrl.close(); } catch { /* already closed */ }
        };
        if (signal.aborted) stop(); // the client left before the stream started
        else signal.addEventListener("abort", () => stop(), { once: true });
      },
      cancel: () => stop(),
    });
    return new Response(body, { headers: { ...cors, "Content-Type": "text/event-stream", "Cache-Control": "no-store" } });
  }
}

function json(data: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...headers, "Content-Type": "application/json" } });
}
