"use client";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { findModel, pickId } from "@/lib/models";
import { SidebarSlot, TopbarRight, useShell } from "@/components/AppShell";
import ConfirmDialog from "@/components/ConfirmDialog";
import { Icon } from "@/components/Icons";
import { Mark } from "@/components/Logo";
import { useUser } from "@/lib/auth";
import { codeSystem, instructionFile, parseReply, PERMISSION_MODES, type Change, type PermissionMode } from "@/lib/agent";
import { browserHost, canContinue, continuationMessage, MAX_ROUNDS, runCodeTurn, type CodeHost, type Progress } from "@/lib/code/engine";
import { applyLocal, applyMultiLocal, localFs, multiCodeFs, projectOverview } from "@/lib/code/fs";
import { excluded, excludeFs, inspectedFiles, inspectedNote, projectBrief } from "@/lib/code/project";
import { agentWrote, changesSince, compareFiles, EMPTY_STORE, HEARTBEAT_MS, journal, planRewind, runIsStale, settleInterrupted, snapshot, keepSnapshots, userEdited, type FileDiff } from "@/lib/code/history";

const PHASE_LABEL: Record<Progress["phase"], string> = { thinking: "Thinking", reading: "Reading", editing: "Editing", running: "Running", testing: "Running tests", checking: "Checking the changes" };
import { offline, type ExecResult } from "@/lib/local/client";
import { head, NO_GIT } from "@/lib/git";
import { PROFILES } from "@/local/policy";
import type { RootInfo } from "@/local/protocol";
import type { ShellResult } from "@/lib/shell";
import type { ModelPort } from "@/lib/engine/types";
import type { Files, Picked } from "@/lib/files";
import { checkSyntax, runShell } from "@/lib/shell";
import { useAvailability } from "@/lib/availability";
import { useServerInfo } from "@/lib/server-info";
import { missingConnection, useConnections, useLocalClient, useModelChoice, useModels } from "@/lib/settings";
import { readUser, setUserString, userKey, useUserString } from "@/lib/store";
import { useRouter } from "@/lib/router";
import { logExecution, readToolGrants } from "@/lib/tools/log";
import { computerImplementations } from "@/lib/tools/computer";
import { keysOf, redactSecrets } from "@/lib/secrets";
import { complete, streamChat, type ApiMsg } from "@/lib/stream";
import { CHIP, groupByDate, HOME_TITLE, uid } from "@/lib/ui";
import {
  createWorkspace, deleteWorkspace, importFolder, openWorkspace, readWorkspace, TEMPLATES, updateWorkspace,
  useActiveWorkspaceId, useCodeOpen, useWorkspace, useWorkspaces, useWorkspaceSaveError, useWorkspacesReady, type Verdict, type Workspace,
} from "@/lib/workspace";
import CodeComposer from "./CodeComposer";
import DiffsPanel, { type Pending } from "./DiffsPanel";
import LocalTerminal from "./LocalTerminal";
import OpenFolder from "./OpenFolder";
import SandboxBar from "./SandboxBar";
import GitPanel from "./GitPanel";
import ImportRepo from "./ImportRepo";
import Preview from "./Preview";
import ShareProject from "./ShareProject";
import Terminal, { type TermLine } from "./Terminal";
import Transcript from "./Transcript";
import { openRootSession } from "./OpenFolder";
import { extraKey, useRecent, type Recent } from "@/lib/code/folders";
import { resolveRecent } from "@/lib/code/recent-open";

// The IDE (CodeMirror, language packs, assist) loads only when you switch to it, so the agent view stays light.
const Ide = dynamic(() => import("./ide/Ide"), { ssr: false, loading: () => <div className="flex-1 animate-pulse bg-surface/40" aria-label="Loading the IDE" /> });


const EMPTY: Files = {};

/** Re-keyed when a session is opened or started from the sidebar. */
export default function CodeApp() {
  const open = useCodeOpen();
  const ready = useWorkspacesReady(); // sessions load from IndexedDB; the body reads them synchronously
  return (
    <>
      <Sessions />
      {ready && <CodeBody key={open ?? "new"} />}
    </>
  );
}

function FolderButton({ className, children, onDone }: { className: string; children: React.ReactNode; onDone: (note: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button onClick={() => setOpen(true)} className={className}>{children}</button>
      {open && <OpenFolder onClose={() => setOpen(false)} onNote={onDone} />}
    </>
  );
}

function Sessions() {
  const list = useWorkspaces();
  const active = useActiveWorkspaceId();
  const { closeMenu } = useShell();
  const [pendingDelete, setPendingDelete] = useState<{ id: string; title: string } | null>(null);
  return (
    <SidebarSlot>
      <button onClick={() => { openWorkspace(null); closeMenu(); }} className="flex h-9 items-center gap-2.5 rounded-lg border border-line bg-surface px-2.5 text-sm font-medium shadow-edge transition-colors hover:bg-surface-2">
        <Icon name="plus" className="size-[18px] text-nv-text" /> New session
      </button>
      <FolderButton onDone={() => closeMenu()} className="flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-sm text-muted transition-colors hover:bg-surface hover:text-fg">
        <Icon name="folder" className="size-[18px]" /> Open folder
      </FolderButton>
      <nav aria-label="Sessions" className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1">
        {list.length === 0 && <p className="px-2.5 text-sm text-faint">Your sessions will be listed here.</p>}
        {groupByDate(list).map((g) => (
          <section key={g.label} className="mb-5">
            <p className="mb-1.5 px-2.5 text-xs text-faint">{g.label}</p>
            <ul className="space-y-0.5">
              {g.items.map((s) => (
                <li key={s.id} className="group relative">
                  <button onClick={() => { openWorkspace(s.id); closeMenu(); }} aria-current={s.id === active} className={`block w-full truncate h-9 rounded-lg pl-2.5 pr-9 text-left text-sm transition-colors hover:bg-surface ${s.id === active ? "bg-surface-2 text-fg" : "text-muted"}`}>{s.title}</button>
                  <button onClick={() => setPendingDelete({ id: s.id, title: s.title })} aria-label={`Delete session: ${s.title}`} className="absolute right-1 top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded text-faint opacity-0 transition-opacity hover:text-fg focus-visible:opacity-100 group-hover:opacity-100">
                    <Icon name="trash" className="size-4" />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </nav>
      {pendingDelete && (
        <ConfirmDialog
          title="Delete session?"
          message={<>Are you sure you want to delete <span className="font-medium text-fg">{pendingDelete.title}</span>? Its conversation, files and checkpoints in DevSpace will be removed. Folders you opened from your computer stay untouched. This can&apos;t be undone.</>}
          onCancel={() => setPendingDelete(null)}
          onConfirm={() => {
            deleteWorkspace(pendingDelete.id);
            if (pendingDelete.id === active) openWorkspace(null);
            setPendingDelete(null);
          }}
        />
      )}
    </SidebarSlot>
  );
}

function computePending(ws: Workspace | null): Pending[] {
  if (!ws) return [];
  const out: Pending[] = [];
  ws.msgs.forEach((m, index) => {
    if (m.role !== "assistant" || m.interrupted) return; // a cut-off reply's changes never ran
    for (const change of m.changes ?? parseReply(m.content).changes) {
      const before = change.before !== undefined ? (change.before ?? undefined) : ws.files[change.path];
      if (change.done && !ws.decisions[`${index}:${change.path}`]) out.push({ index, change, before });
    }
  });
  return out;
}

/** Shown where a real-folder feature is not built yet. Nothing is simulated. */
function NotYet({ what }: { what: string }) {
  return <div className="grid flex-1 place-items-center p-6 text-center text-sm text-faint">{what}</div>;
}

/** A finished service command as the engine's shell result. */
function shellResult(r: ExecResult): ShellResult {
  const end = r.proc.status === "timeout" ? "stopped: it took too long" : r.proc.signal ? `stopped by ${r.proc.signal}` : `exit code ${r.proc.code}`;
  return { files: {}, git: NO_GIT, cwd: "", out: `${r.output.trimEnd() || "(no output)"}\n(${end}, ${(r.durationMs / 1000).toFixed(1)} s)`, ok: r.proc.status === "done" };
}


function CodeBody() {
  const user = useUser();
  const { openSettings } = useShell();
  const [conn] = useConnections();
  const { model: pickedModel, power } = useModelChoice("code");
  const router = useRouter("code", power);
  const model = router.route("execute").primary ?? pickedModel;
  const activeId = useActiveWorkspaceId() || null;
  const ws = useWorkspace(activeId);
  const saveError = useWorkspaceSaveError();
  const modeRaw = useUserString("code:mode");
  const ide = useUserString("code:ide") === "1";
  // In the IDE the agent writes into a browser session directly unless you choose otherwise: you watch it write, and Rewind
  // undoes a request. Real folders follow the permission profile kept by the local service.
  const mode = (PERMISSION_MODES.some((m) => m.id === modeRaw) ? modeRaw : ide && !ws?.local ? "auto" : "ask") as PermissionMode;
  const wide = useWide(); // the IDE layout needs room; small screens keep the conversation view

  const [live, setLive] = useState<string | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [thinking, setThinking] = useState<{ text: string; since: number } | null>(null); // the model's live reasoning
  const [clock, setClock] = useState(0); // the time, refreshed once a second while a turn runs (for the waiting time)
  const [running, setRunning] = useState<string | null>(null); // the session whose turn is running (one at a time)
  const busy = running !== null && running === activeId; // this session's view only: another session's run never shows here
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(t);
  }, [busy]);
  const [showHistory, setShowHistory] = useState(false);
  const [compared, setComparison] = useState<{ ws: string; index: number; rows: FileDiff[]; note?: string } | null>(null);
  const comparison = compared && compared.ws === activeId ? compared : null; // never shown in another session
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [importing, setImporting] = useState(false);
  const [sharing, setSharing] = useState(false);
  // Each session keeps its own unsent draft.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const draft = drafts[activeId ?? ""] ?? "";
  const setDraft = useCallback((value: string) => setDrafts((d) => ({ ...d, [activeId ?? ""]: value })), [activeId]);
  const [focusFile, setFocusFile] = useState<string | null>(null);
  const [openFile, setOpenFile] = useState<string | null>(null);
  const [rev, setRev] = useState(0); // bump to re-read file names after files change
  const [request, setRequest] = useState<{ path: string; line?: number; seq: number } | null>(null);
  const [termCmd, setTermCmd] = useState<{ cmd: string; seq: number } | null>(null); // ask the IDE to open a file
  const [term, setTerm] = useState<TermLine[]>([]);
  const [cwd, setCwd] = useState("");
  const [previewHiddenFor, setPreviewHiddenFor] = useState<string | null>(null); // the session whose side preview was closed
  const abort = useRef<AbortController | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  const files = ws?.files ?? EMPTY;
  const client = useLocalClient();
  const recentProjects = useRecent();
  const allSessions = useWorkspaces();
  const local = ws?.local ?? null;
  const rootId = local?.rootId;
  const extraFolders = useMemo(() => ws?.folders ?? [], [ws?.folders]);
  const [localPaths, setLocalPaths] = useState<string[]>([]);
  const memoryPaths = useMemo(() => Object.keys(files).sort(), [files]);
  const paths = local ? localPaths : memoryPaths;
  const active = local ? openFile : openFile && openFile in files ? openFile : (paths[0] ?? null);
  // The side preview opens by itself once a browser session has an index.html; closing it holds for that session.
  const wsGit = ws?.git;
  const gitBase = useMemo(() => {
    if (local || !wsGit) return null;
    const base = wsGit.init ? (wsGit.index ?? head(wsGit)) : null;
    return (path: string) => (base ? (base[path] ?? "") : null); // a new file: every line is new
  }, [local, wsGit]);
  const canPreview = !local && "index.html" in files;
  const sidePreview = canPreview && !!activeId && previewHiddenFor !== activeId;
  const localProblem = local && !client ? `This session is the folder ${local.path}. ${offline()}` : "";
  const [rootInfo, setRootInfo] = useState<RootInfo | null>(null);
  const [sandboxAsk, setSandboxAsk] = useState(false);
  useEffect(() => {
    if (!client || !rootId) return;
    let live = true;
    client.roots().then((list) => { if (live) setRootInfo(list.find((r) => r.id === rootId) ?? null); }, () => {});
    return () => { live = false; };
  }, [client, rootId]);
  const localModes = rootInfo?.sandboxOf
    ? [PLAN_MODE, { id: "sandboxed", label: "Sandboxed", hint: `Works freely in this disposable copy${rootInfo.isolation === "os" ? " (writes outside it are blocked by macOS)" : " (a copy only: no OS isolation on this computer)"}` }]
    : [PLAN_MODE, ...PROFILES];
  const chipMode = mode === "plan" ? "plan" : (rootInfo?.profile ?? "ask");
  const chooseMode = (id: string) => {
    if (id === "plan") return setMode("plan");
    if (rootInfo?.sandboxOf) return setMode("auto");
    if (id === "sandboxed") return setSandboxAsk(true);
    setMode(id === "ask" ? "ask" : "auto");
    if (client && rootId && (id === "ask" || id === "balanced" || id === "autonomous")) {
      client.setProfile(rootId, id).then(setRootInfo, (e: Error) => setError(e.message));
    }
  };
  async function openSandbox() {
    setSandboxAsk(false);
    if (!client || !rootId || !ws) return;
    try {
      const sb = await client.createSandbox(rootId);
      const sid = createWorkspace(sb.name, {});
      updateWorkspace(sid, (w) => ({ ...w, local: { rootId: sb.id, name: sb.name, path: sb.path } }));
      openWorkspace(sid);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const baseMsgs = useMemo(() => ws?.msgs ?? [], [ws]);
  const msgs = useMemo(() => (live === null ? baseMsgs : [...baseMsgs, { role: "assistant" as const, content: live }]), [baseMsgs, live]);
  const pending = useMemo(() => computePending(ws), [ws]);
  const planReady = mode === "plan" && !busy && baseMsgs[baseMsgs.length - 1]?.role === "assistant";
  const missing = router.route("execute").primary ? null : missingConnection(pickedModel, conn);

  useEffect(() => () => abort.current?.abort(), []);
  // File names of a real folder (and any extra folders), for @mentions. Bounded by the service; contents load only when opened.
  useEffect(() => {
    if (!client || !rootId) return;
    let live = true;
    Promise.all([
      client.files(rootId, "", 5000).then((r) => r.paths.map((x) => x.path)),
      ...extraFolders.map((f) => client.files(f.rootId, "", 5000).then((r) => r.paths.map((x) => extraKey(f.name, x.path)), () => [] as string[])),
    ]).then((lists) => { if (live) setLocalPaths(lists.flat()); }, () => {});
    return () => { live = false; };
  }, [client, rootId, extraFolders, rev]);
  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTo({ top: el.scrollHeight });
  }, [msgs]);

  const setMode = (m: PermissionMode) => setUserString("code:mode", m);
  const setIde = (on: boolean) => setUserString("code:ide", on ? "1" : "0");
  // Leaving goes through the IDE while it is open, so unsaved edits are asked about first.
  const leaveIde = useRef<(() => void) | null>(null);
  const exitReady = useCallback((exit: (() => void) | null) => { leaveIde.current = exit; }, []);
  const exitIde = useCallback(() => setUserString("code:ide", "0"), []);
  /** Opens the IDE, or leaves it. Without a session there is nothing to show, so a blank one is created first. */
  const openIde = () => {
    if (ide && leaveIde.current) return leaveIde.current();
    if (!ide && !ws) createWorkspace("Untitled");
    setIde(!ide);
  };

  const showFile = useCallback((path: string, line?: number) => {
    setUserString("code:ide", "1");
    setRequest({ path, line, seq: Date.now() });
  }, []);
  const setIdeLayout = (patch: Record<string, unknown>) => {
    setUserString("code:ide-layout", JSON.stringify({ ...readUser<Record<string, unknown>>("code:ide-layout", {}), ...patch }));
    setIde(true);
  };

  // Stable, so memoized transcript turns don't re-render while a reply streams.
  const decide = useCallback((index: number, changes: Change[], verdict: Verdict, id = activeId) => {
    if (!id) return;
    const targetWs = readWorkspace(id);
    const target = targetWs?.local;
    const extras = targetWs?.folders ?? [];
    if (target && verdict === "accepted") {
      if (!client) return setError(offline());
      void (async () => {
        const applied: Change[] = [];
        for (const c of changes) {
          try {
            await applyMultiLocal(client, target.rootId, extras, c);
            applied.push(c);
          } catch (e) {
            setError((e as Error).message);
          }
        }
        updateWorkspace(id, (w) => ({ ...w, decisions: { ...w.decisions, ...Object.fromEntries(applied.map((c) => [`${index}:${c.path}`, "accepted" as const])) } }));
        setRev((n) => n + 1);
        const last = applied.findLast((c) => c.content !== null);
        if (last) setOpenFile(last.path);
      })();
      return;
    }
    updateWorkspace(id, (w) => {
      const next = { ...w.files };
      const decisions = { ...w.decisions };
      for (const c of changes) {
        if (verdict === "accepted") {
          if (c.content === null) delete next[c.path];
          else next[c.path] = c.content;
        }
        decisions[`${index}:${c.path}`] = verdict;
      }
      const accepted = verdict === "accepted" ? changes.map((c) => ({ path: c.path, content: c.content })) : [];
      return agentWrote({ ...w, files: next, decisions }, accepted, Date.now()); // the agent's change, applied with your approval
    });
    if (verdict === "accepted") {
      setRev((n) => n + 1);
      const last = changes.findLast((c) => c.content !== null);
      if (last) setOpenFile(last.path);
    }
  }, [activeId, client]);

  const noModel: ModelPort = useMemo(() => ({ label: pickedModel.label, stream: () => { throw new Error("No connected model. Check Settings."); } }), [pickedModel.label]);
  const port: ModelPort = useMemo(() => router.port("execute") ?? noModel, [router, noModel]);
  const planPort: ModelPort = useMemo(() => router.port("plan") ?? noModel, [router, noModel]);

  // Editor help wants low latency: your choice, else the fastest connected model, else the chat model.
  const models = useModels();
  const assistChoice = useUserString("code:assist-model");
  const availability = useAvailability(conn, useServerInfo(), models.some((m) => m.provider === "ollama"));
  const assist = useMemo(() => {
    const usable = models.filter((m) => !missingConnection(m, conn));
    const picked = findModel(usable, assistChoice) ?? router.route("light").primary ?? FAST_MODELS.map((id) => usable.find((m) => m.id === id)).find(Boolean) ?? null;
    if (!picked) return null;
    return {
      model: picked,
      label: picked.label,
      stream: (messages: ApiMsg[], signal: AbortSignal) => streamChat({ model: picked, messages, conn, signal }),
      choices: usable.map((m) => ({ id: pickId(m), label: m.label, current: pickId(m) === pickId(picked) })),
      choose: (id: string) => setUserString("code:assist-model", id),
    };
  }, [models, conn, assistChoice, router]);
  // Said in the status bar instead of naming a model that can't answer.
  const assistState = assist ? availability(assist.model) : null;
  const assistDown = assistState?.state === "down" ? assistState.reason ?? "It isn't answering right now." : null;

  /** One agent turn through the engine. text === null continues an interrupted or reviewed turn. */
  async function runTurn(text: string | null, turnMode: PermissionMode = mode) {
    if (running) {
      if (running !== activeId) setNote(`A turn is running in another session (${readWorkspace(running)?.title ?? "another session"}). Wait for it or stop it there first.`);
      return;
    }
    if (missing) return;
    if (localProblem) return setError(offline());
    let id = activeId && readWorkspace(activeId) ? activeId : null;
    if (text !== null) {
      // Keys and tokens never go to the model or into the session, even when pasted into a prompt.
      const clean = redactSecrets(text, keysOf(conn));
      if (clean.count) setNote(`${clean.count} secret${clean.count === 1 ? "" : "s"} removed from your prompt before sending and saving.`);
      const prompt = clean.text;
      id ??= createWorkspace(prompt.replace(/\s+/g, " ").slice(0, 48) || "New session");
      const checkpoint = uid();
      // Real folders in a Git repository: a full snapshot first (Source Control › Checkpoints can restore it).
      const folder = readWorkspace(id)?.local;
      const gitCheckpoint = folder && client ? await client.createCheckpoint(folder.rootId, `Before: ${prompt}`).then((c) => c.id, () => undefined) : undefined;
      updateWorkspace(id, (w) => {
        // Browser sessions: a checkpoint that stores only file versions not already stored. Real folders: Git (above) and
        // the change journal; no copy here.
        const at = Date.now();
        const snapshots = w.local ? w.snapshots : snapshot(w.snapshots ?? EMPTY_STORE, checkpoint, w.files, at);
        return journal({ ...w, snapshots, msgs: [...w.msgs, { role: "user", content: prompt, checkpoint, gitCheckpoint }] }, { at, kind: "prompt", text: `Prompt: ${prompt.slice(0, 120)}${gitCheckpoint ? " (folder checkpoint saved in Git)" : ""}` });
      });
    } else {
      if (!id) return;
      updateWorkspace(id, (w) => (w.run || w.msgs[w.msgs.length - 1]?.partial ? settleInterrupted(w) : w)); // results of an interrupted run stay; nothing reruns
      const extra = continuationMessage(readWorkspace(id)!);
      if (extra) updateWorkspace(id, (w) => ({ ...w, msgs: [...w.msgs, extra] }));
    }
    const wsId = id;
    const ctrl = (abort.current = new AbortController());
    stick.current = true;
    setError("");
    setNote("");
    setRunning(wsId);
    // A heartbeat on the session: if this page closes mid-run, the next visit sees a stale marker and recovers.
    updateWorkspace(wsId, (w) => ({ ...w, run: { startedAt: Date.now(), beat: Date.now() } }));
    // The beat goes to a tiny key of its own (no re-render, no rewrite of the session record).
    const beatKey = userKey(`code:beat:${wsId}`);
    const beat = setInterval(() => { try { localStorage.setItem(beatKey, String(Date.now())); } catch { /* full: the run marker still works */ } }, HEARTBEAT_MS);

    const get = () => readWorkspace(wsId)!;
    const update = (change: (w: Workspace) => Workspace) => updateWorkspace(wsId, change);
    const folder = get().local;
    const extras = get().folders ?? [];
    // Real folders: the service's profile decides what the agent may do; the turn only adds plan mode or review.
    const effective: PermissionMode = folder ? (turnMode === "plan" ? "plan" : (rootInfo?.profile ?? "ask") === "ask" ? "ask" : "auto") : turnMode;
    const agent = folder && client ? client.asAgent() : null;
    const host: CodeHost = folder && agent
      ? {
          get,
          update,
          fs: extras.length ? multiCodeFs(agent, folder.rootId, extras) : localFs(agent, folder.rootId),
          apply: (c) => (extras.length ? applyMultiLocal(agent, folder.rootId, extras, c) : applyLocal(agent, folder.rootId, c)),
          checkSyntax,
          git: { status: () => agent.gitStatus(folder.rootId).catch(() => ({ repo: false })), show: (p, ref) => agent.gitShow(folder.rootId, p, ref) },
          toolGrants: readToolGrants().code ?? null,
          toolLog: logExecution,
          computer: () => client?.asAgent() ?? null, // DevSpace's browser, through the local service
          // Real commands, through the local service, which decides (and may hold them for approval).
          shell: async (command, _state, sig) => shellResult(await agent.exec(folder.rootId, command, { mode: effective === "plan" ? "plan" : undefined, signal: sig })),
        }
      : browserHost({
          get,
          update,
          toolGrants: readToolGrants().code ?? null,
          toolLog: logExecution,
          computer: () => client?.asAgent() ?? null, // DevSpace's browser, through the local service
          shell: async (command, state) => {
            const r = await runShell(command, { ...state, cwd: "" });
            setTerm((t) => [...t, { kind: "in", text: command }, ...(r.out ? [{ kind: "out" as const, text: r.out }] : [])]);
            return r;
          },
          checkSyntax,
        });
    let frame = 0;
    let latest = "";
    const focus = focusFile ?? (ide ? active : null);
    const settings = get().project;
    host.exclude = settings?.exclude;
    const hidden = excluded(settings?.exclude);
    try {
      // Real folders: a bounded overview (file names and instruction file), never the whole tree.
      const agentFs = excludeFs(host.fs, settings?.exclude);
      const overview = folder ? await projectOverview(agentFs) : null;
      // What DevSpace learns about the project and this request before the model starts: facts, style, Git, likely files.
      const task = [...get().msgs].reverse().find((m) => m.role === "user" && !m.tool)?.content ?? "";
      setProgress({ round: 0, maxRounds: MAX_ROUNDS, phase: "reading", detail: "the project" });
      const brief = await projectBrief(agentFs, task, { git: host.git, settings }).catch(() => null);
      const result = await runCodeTurn({
        host,
        port: effective === "plan" ? planPort : port,
        knownKeys: keysOf(conn),
        mode: effective,
        signal: ctrl.signal,
        system: (current) => codeSystem({ mode: effective, power, instructions: brief?.instructions?.text ?? (overview ? overview.instructions : instructionFile(current)), instructionFile: brief?.instructions?.file, files: current, focus, project: overview?.context, folder: folder?.name, brief: brief?.text, inspected: inspectedNote(inspectedFiles(get().msgs), !folder), exclude: hidden }),
        onProgress: (p) => {
          setProgress(p);
          if (p.phase === "thinking") setThinking({ text: "", since: Date.now() });
        },
        onThinking: (t) => setThinking((th) => ({ text: ((th?.text ?? "") + t).slice(-6000), since: th?.since ?? Date.now() })),
        onLive: (t) => {
          if (t === null) {
            cancelAnimationFrame(frame);
            frame = 0;
            setLive(null);
            return;
          }
          latest = t;
          if (!frame) frame = requestAnimationFrame(() => { frame = 0; setLive(latest); });
        },
      });
      if (result.error) setError(result.error);
      else if (result.unbackedClaim) setNote("The agent's reply says tests or checks passed, but none ran for this request.");
      else if (result.verified === false) setNote("DevSpace's checks still found problems after the agent's fixes. See the last result above.");
    } catch (e) {
      if (!ctrl.signal.aborted) setError((e as Error).message);
    } finally {
      cancelAnimationFrame(frame);
      clearInterval(beat);
      localStorage.removeItem(beatKey);
      updateWorkspace(wsId, (w) => ({ ...w, run: undefined }));
      setLive(null);
      setProgress(null);
      setThinking(null);
      setRunning(null);
      setRev((n) => n + 1);
    }
  }
  const runTurnRef = useRef(runTurn);
  useEffect(() => {
    runTurnRef.current = runTurn;
  });
  /** The user's answer to a command the agent proposed. Approved commands run in the agent's terminal; then the agent continues. */
  /**
   * The user's answer to an operation the local service is holding for approval (a command or a file change).
   * The approval is recorded by the service; the operation then runs once, exactly as approved. Then the agent continues.
   */
  const approveCommand = useCallback(async (index: number, execId: string, run: boolean) => {
    const id = activeId;
    const w = id ? readWorkspace(id) : undefined;
    const exec = w?.msgs[index]?.calls?.find((c) => c.id === execId);
    const computerAction = !!exec && /^(browser|desktop)_/.test(exec.tool);
    if (!id || !exec || !client || (!w?.local && !computerAction)) return;
    const root = w?.local?.rootId ?? "";
    const setExec = (patch: Partial<typeof exec>) =>
      updateWorkspace(id, (x) => ({ ...x, msgs: x.msgs.map((m, i) => (i === index ? { ...m, calls: m.calls?.map((c) => (c.id === execId ? { ...c, ...patch } : c)) } : m)) }));
    setRunning(activeId);
    try {
      if (exec.approvalId) await client.decide(exec.approvalId, run).catch((e: Error) => { if (run) throw e; });
      if (!run) setExec({ approval: "declined", status: "blocked", output: "The user chose not to allow this.", finishedAt: Date.now() });
      else if (computerAction) {
        // Exactly the action the service described, once, with the approval just granted.
        const r = await computerImplementations(() => client.asAgent())[exec.tool].run(exec.input, { signal: new AbortController().signal, mode: "code", taskId: id, approval: exec.approvalId });
        setExec({ approval: "approved", status: r.ok ? "ok" : "error", output: r.text, error: r.ok ? undefined : r.text, finishedAt: Date.now() });
      } else if (exec.change) {
        await applyLocal(client.asAgent(), root, exec.change, exec.approvalId);
        setExec({ approval: "approved", status: "applied", output: `Applied: ${exec.change.content === null ? "deleted" : "wrote"} ${exec.change.path}.`, finishedAt: Date.now() });
      } else {
        const r = await client.asAgent().exec(root, String(exec.input.command), { approval: exec.approvalId });
        const result = shellResult(r);
        setExec({ approval: "approved", status: result.ok ? "ok" : "error", output: result.out, error: result.ok ? undefined : "failed", finishedAt: Date.now() });
      }
    } catch (e) {
      setExec({ approval: "approved", status: "error", output: (e as Error).message, error: (e as Error).message, finishedAt: Date.now() });
    } finally {
      setRunning(null);
    }
    // Continue once every held operation in this message has an answer.
    const after = readWorkspace(id)?.msgs[index]?.calls ?? [];
    if (!after.some((c) => c.status === "proposed" && !c.approval && (c.approvalId || c.tool === "run"))) setTimeout(() => void runTurnRef.current(null), 0);
  }, [activeId, client]);

  const approvePlan = useCallback(() => {
    setUserString("code:mode", null); // back to the usual way of working
    void runTurnRef.current("The plan is approved. Implement it now.", ide ? "auto" : "ask");
  }, [ide]);

  const rewind = useCallback(async (index: number) => {
    if (!activeId || busy) return;
    const w = readWorkspace(activeId);
    const target = w?.msgs[index];
    if (!w || !target?.checkpoint) return;
    // Browser sessions: back to the checkpoint, except files you changed yourself since (they keep your version).
    const plan = w.local ? null : planRewind(w, target.checkpoint);
    if (!w.local && !plan) return setNote("That checkpoint is no longer kept (only the most recent ones are), so it can't be rewound to.");
    const keep = w.msgs.slice(0, index);
    const problems: string[] = [];
    let undone = 0;
    if (w.local) {
      if (!client) return setError(offline());
      const undo = w.msgs.flatMap((m, i) => (i > index && m.changes ? m.changes.filter((c) => w.decisions[`${i}:${c.path}`] === "accepted").map((c) => ({ c, i })) : [])).reverse();
      for (const { c } of undo) {
        if (c.before === undefined) { problems.push(`${c.path} (no earlier version recorded)`); continue; }
        try {
          await applyLocal(client, w.local.rootId, { path: c.path, content: c.before, before: c.content, done: true });
          undone++;
        } catch {
          problems.push(`${c.path} (changed since, so your version was kept)`);
        }
      }
    }
    const kept = [...(plan?.kept ?? []).map((k) => `${k.path} (${k.why})`), ...problems];
    const restored = plan ? plan.restored.length : undone;
    updateWorkspace(activeId, (x) => journal({
      ...x,
      files: plan ? plan.files : x.files,
      summary: x.summary && x.summary.upTo <= index ? x.summary : undefined, // a summary of removed messages would be wrong
      msgs: keep,
      decisions: Object.fromEntries(Object.entries(x.decisions).filter(([k]) => Number(k.split(":")[0]) < index)),
      checkpoints: {},
      snapshots: x.snapshots && keepSnapshots(x.snapshots, keep.flatMap((m) => (m.checkpoint ? [m.checkpoint] : []))),
    }, { at: Date.now(), kind: "rewind", text: `Rewound to before "${target.content.slice(0, 80)}": ${restored} file${restored === 1 ? "" : "s"} restored${kept.length ? `, kept ${kept.length}: ${kept.join(", ")}` : ""}.` }));
    setDraft(target.content);
    setComparison(null);
    setRev((n) => n + 1);
    const folderCopy = target.gitCheckpoint ? " The full folder as it was before that prompt is also in Source Control › Checkpoints." : "";
    setNote(`Rewound the code and the conversation to before that prompt (${restored} file${restored === 1 ? "" : "s"} restored). Your prompt is back in the box.${kept.length ? ` Kept as they are: ${kept.join(", ")}.` : ""}${folderCopy}`);
  }, [activeId, busy, client, setDraft]);

  /** What changed since a prompt's checkpoint, file by file, and who changed it. */
  const compare = useCallback((index: number) => {
    const w = activeId ? readWorkspace(activeId) : null;
    const target = w?.msgs[index];
    if (!w || !target?.checkpoint) return;
    if (!w.local) {
      const rows = changesSince(w, target.checkpoint);
      return setComparison(rows ? { ws: w.id, index, rows } : { ws: w.id, index, rows: [], note: "That checkpoint is no longer kept." });
    }
    // Real folders: the agent's applied changes since that prompt (from the conversation); the full comparison is Git's.
    const rows = new Map<string, FileDiff>();
    w.msgs.forEach((m, i) => {
      if (i <= index || !m.changes) return;
      for (const c of m.changes) if (w.decisions[`${i}:${c.path}`] === "accepted") rows.set(c.path, { path: c.path, status: c.content === null ? "removed" : c.before == null ? "added" : "modified", added: 0, removed: 0, by: "agent" });
    });
    setComparison({ ws: w.id, index, rows: [...rows.values()], note: target.gitCheckpoint ? "Changes made by the agent. Your own edits and the full folder state are in Source Control › Checkpoints." : "Changes made by the agent through DevSpace. Edits made outside DevSpace are not tracked here." });
  }, [activeId]);

  // A run that was going when the page closed (stale heartbeat, not running here): keep what ran, say so, offer Continue.
  useEffect(() => {
    const w = activeId ? readWorkspace(activeId) : null;
    if (!w || running || !runIsStale(w, Date.now(), Number(localStorage.getItem(userKey(`code:beat:${w.id}`)) ?? 0))) return;
    updateWorkspace(w.id, (x) => settleInterrupted(x)); // the banner below comes from the journal entry this adds
  }, [activeId, running]);


  async function compact() {
    if (!activeId || busy || baseMsgs.length < 2) return setNote("Nothing to compact yet.");
    if (pending.length) return setNote("Accept or reject the pending changes first.");
    setRunning(activeId);
    try {
      const transcript = baseMsgs.map((m) => `${m.role === "assistant" ? "Assistant" : "User"}: ${m.content.slice(0, 4000)}`).join("\n\n");
      const lightModel = router.route("light").primary ?? model;
      const summary = await complete({
        model: lightModel,
        conn,
        messages: [
          { role: "system", content: "Summarize this coding session so work can continue: goals, decisions, files created or changed, and open tasks. Be concise." },
          { role: "user", content: transcript },
        ],
      });
      updateWorkspace(activeId, (w) => ({ ...w, msgs: [{ role: "user", tool: true, content: `Summary of earlier work:\n${summary}` }], decisions: {}, checkpoints: {}, snapshots: undefined, summary: undefined }));
      setNote("Conversation compacted.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRunning(null);
    }
  }

  async function slash(name: string, arg: string) {
    switch (name) {
      case "/plan": setMode("plan"); return setNote("Plan mode on. The agent will propose a plan and change nothing until you approve it.");
      case "/ide": return openIde();
      case "/review": return void runTurn("Review the code in this project for bugs, security issues, performance problems and code quality. List findings by severity with file names. Do not change any files.");
      case "/debug": return void runTurn(`Debug this and fix it: ${arg || "find and fix the most likely bugs in the project"}`);
      case "/test": return void runTurn("Write tests for this project as plain JavaScript files that run with node (for example test.js), then run them with <run>node test.js</run> and fix any failures.");
      case "/init": return void runTurn("Create a DEV.md file with project instructions: what the project is, how it is organised, coding conventions, and how to run and verify it. Base it on the current files.");
      case "/instructions": {
        if (!activeId) return setNote("Start a session first.");
        if (!arg) return setNote(ws?.project?.instructions ? `Your instructions: ${ws.project.instructions}` : "No instructions yet. Add them with /instructions <text>, or keep them in DEV.md in the project.");
        updateWorkspace(activeId, (w) => ({ ...w, project: { ...w.project, instructions: arg === "-" ? undefined : arg } }));
        return setNote(arg === "-" ? "Instructions removed." : "Saved. The agent follows these in this project from the next message.");
      }
      case "/exclude": {
        if (!activeId) return setNote("Start a session first.");
        const list = ws?.project?.exclude ?? [];
        if (!arg) return setNote(list.length ? `Kept from the agent: ${list.join(", ")}. Remove one with /exclude -<pattern>.` : "Nothing excluded. Example: /exclude secrets/ or /exclude *.pem");
        const remove = arg.startsWith("-");
        const pattern = remove ? arg.slice(1).trim() : arg.trim();
        const next = remove ? list.filter((p) => p !== pattern) : [...new Set([...list, pattern])];
        updateWorkspace(activeId, (w) => ({ ...w, project: { ...w.project, exclude: next.length ? next : undefined } }));
        return setNote(remove ? `${pattern} is visible to the agent again.` : `The agent can no longer list, search, read or change ${pattern}. Commands it runs are still governed by the folder's profile.`);
      }
      case "/history": return setShowHistory((v) => !v);
      case "/compact": return void compact();
      case "/rewind": {
        const i = baseMsgs.findLastIndex((m) => m.role === "user" && !m.tool && m.checkpoint);
        return i >= 0 ? rewind(i) : setNote("Nothing to rewind.");
      }
      case "/diff": return setIdeLayout({ panel: true, panelTab: "changes" });
      case "/code": return setIde(true);
      case "/preview": return setIdeLayout({ preview: true });
      case "/open": return arg in files ? showFile(arg) : setNote(arg ? `No file named ${arg}.` : "Usage: /open <path>");
      case "/clear":
        if (activeId) updateWorkspace(activeId, (w) => journal({ ...w, msgs: [], decisions: {}, summary: undefined, snapshots: undefined }, { at: Date.now(), kind: "rewind", text: "Conversation cleared (files kept; earlier checkpoints dropped)." }));
        return setNote("Conversation cleared. Your files are untouched.");
      case "/help": return setNote("Commands: /plan /ide /review /debug /test /init /instructions /exclude /history /compact /rewind /diff /code /preview /open /clear. Use @file to mention a file and Shift+Tab to change the permission mode.");
      default: return setNote(`Unknown command ${name}. Type /help.`);
    }
  }

  function submit() {
    const text = draft.trim();
    const needsModel = !text.startsWith("/") || /^\/(review|debug|test|init|compact)\b/i.test(text);
    if (!text || (needsModel && (missing || localProblem))) return; // keep the draft so it can be sent once connected
    setDraft("");
    if (text.startsWith("/")) {
      const [name, ...rest] = text.split(/\s+/);
      void slash(name.toLowerCase(), rest.join(" "));
    } else {
      void runTurn(text);
    }
  }

  async function terminalRun(command: string) {
    if (!activeId) return setTerm((t) => [...t, { kind: "out", text: "Start a session first: ask the agent for something or open a template." }]);
    setTerm((t) => [...t, { kind: "in", text: command }]);
    const w = readWorkspace(activeId)!;
    const r = await runShell(command, { files: w.files, git: w.git, cwd });
    updateWorkspace(activeId, (x) => userEdited({ ...x, files: r.files, git: r.git }, Object.keys({ ...x.files, ...r.files }).filter((p) => x.files[p] !== r.files[p]), Date.now(), `changed (terminal: ${command.slice(0, 40)})`));
    setCwd(r.cwd);
    if (r.clear) setTerm([]);
    else if (r.out) setTerm((t) => [...t, { kind: "out", text: r.out }]);
    if (r.open && /\.html?$/.test(r.open)) {
      setIdeLayout({ preview: true });
    } else if (r.open) {
      showFile(r.open);
    }
    setRev((n) => n + 1);
  }

  /** Uploaded files or a folder join the browser session's project (a new session when there is none). */
  async function upload(list: File[]) {
    if (!list.length) return;
    const { title, files: added, skipped } = await importFolder(list);
    const names = Object.keys(added);
    const why = skipped ? `, ${skipped} skipped (Code projects hold text and code files; images, media and build folders are left out)` : "";
    if (!names.length) return setNote(`Nothing was added${why}.`);
    if (!activeId) createWorkspace(list.length > 1 && title !== "Imported folder" ? title : "Uploaded files", added);
    else updateWorkspace(activeId, (x) => userEdited({ ...x, files: { ...x.files, ...added } }, names, Date.now(), `uploaded ${names.length} file${names.length === 1 ? "" : "s"}`));
    setNote(`Added ${names.length} file${names.length === 1 ? "" : "s"} to the project${why}.`);
    setRev((n) => n + 1);
  }

  /** A part of the page you pointed at: the draft starts with it, and you say what to change. */
  function pointedAt(x: Picked, at: string) {
    if (ide) setIdeLayout({ agent: true });
    setDraft(`In ${at}, change this part (${x.selector}${x.text ? `, "${x.text.slice(0, 60)}"` : ""}):\n\`${x.html.length > 240 ? `${x.html.slice(0, 240)}…` : x.html}\`\n\n`);
    setTimeout(() => {
      const box = document.querySelector<HTMLTextAreaElement>('textarea[placeholder^="Ask DevSpace Code"]');
      box?.focus();
      box?.setSelectionRange(box.value.length, box.value.length);
    }, 50);
  }

  function startTemplate(id: string) {
    const t = TEMPLATES.find((x) => x.id === id)!;
    createWorkspace(t.id === "blank" ? "New session" : t.name, t.files);
    setNote(t.id === "blank" ? "" : `Loaded the ${t.name} starter. Ask the agent to change it.`);
  }

  if (!user) return null;

  const composer = (
    <>
      {saveError && <p role="alert" className="mb-2 rounded-xl bg-surface-2 px-3 py-2 text-sm text-danger">{saveError}</p>}
      {client && rootInfo?.sandboxOf && ws && (
        <SandboxBar client={client} root={rootInfo} onNote={setNote} onDiscarded={() => {
          const original = readUser<{ id: string }[]>("ws-index", []).map((m) => readWorkspace(m.id)).find((w) => w?.local?.rootId === rootInfo.sandboxOf);
          deleteWorkspace(ws.id);
          openWorkspace(original?.id ?? null);
        }} />
      )}
      {sandboxAsk && (
        <div role="alertdialog" className="mb-2 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface px-3 py-2 text-sm">
          <span className="min-w-0 flex-1">Make a sandbox: a disposable copy of this folder (without ignored folders like node_modules and .git) where the agent can work freely. It opens as a new session; you apply or discard the result.</span>
          <button autoFocus onClick={() => void openSandbox()} className="rounded-lg bg-nv px-2.5 py-1 text-xs font-medium text-on-nv">Create sandbox</button>
          <button onClick={() => setSandboxAsk(false)} className="rounded-lg px-2.5 py-1 text-xs text-muted hover:text-fg">Cancel</button>
        </div>
      )}
      {localProblem && (
        <p className="mb-2 flex items-center justify-between gap-3 rounded-xl bg-surface-2 px-3 py-2 text-sm text-muted">
          {localProblem}
          <button onClick={() => openSettings("local")} className="shrink-0 font-medium text-nv-text hover:underline">Open Settings</button>
        </p>
      )}
      {missing && (
        <p className="mb-2 flex items-center justify-between gap-3 rounded-xl bg-surface-2 px-3 py-2 text-sm text-muted">
          {missing}
          <button onClick={() => openSettings("connections")} className="shrink-0 font-medium text-nv-text hover:underline">Open Settings</button>
        </p>
      )}
      <CodeComposer
        value={draft}
        onChange={setDraft}
        onSubmit={submit}
        onStop={() => abort.current?.abort()}
        busy={busy}
        mode={local ? chipMode : mode}
        onMode={local ? chooseMode : (m) => setMode(m as PermissionMode)}
        modes={local ? localModes : undefined}
        paths={paths}
        focusFile={focusFile ?? (ide ? active : null)}
        onFocusFile={setFocusFile}
        placeholder={mode === "plan" ? "Describe what you want planned…" : "Ask DevSpace Code…"}
        onUpload={local ? undefined : (list) => void upload(list)}
      />
    </>
  );

  const hasMessages = baseMsgs.length > 0 || live !== null;
  const width = ide ? "" : "max-w-3xl";
  const footer = <p className="mt-2 text-center text-xs text-faint">{mode === "plan" ? "Plan mode: nothing will be changed." : mode === "auto" ? "Edits are applied automatically. Use Rewind to undo." : "Changes wait for your approval."}</p>;
  const transcript = (
      <div ref={scroller} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }} className="min-h-0 flex-1 overflow-y-auto">
        <div className={`mx-auto w-full space-y-6 px-4 py-6 ${width}`}>
          {!hasMessages && (
            <div className="rise py-8 text-center">
              <Mark height={ide ? 32 : 40} className="mx-auto block" />
              <p className="mt-5 font-serif text-2xl">What should we build first?</p>
              <p className="mt-2 text-sm text-muted">Ask about this codebase or start writing code.</p>
            </div>
          )}
          <Transcript msgs={msgs} liveLast={live !== null} decisions={ws?.decisions ?? {}} files={files} planReady={planReady} onDecide={decide} onRewind={rewind} onCompare={compare} onApprovePlan={approvePlan} onCommand={(local || client) && !busy ? approveCommand : undefined} />
          {!busy && !pending.length && canContinue(baseMsgs) && (
            <button onClick={() => void runTurn(null)} disabled={!!missing} className="flex items-center gap-2 rounded-lg border border-line px-3 py-1.5 text-sm transition-colors hover:border-faint disabled:opacity-40">
              <Icon name="rewind" className="size-4 -scale-x-100" /> Continue
            </button>
          )}
          {error && (
            <p role="alert" className="text-danger">
              Error: {error}{" "}
              {/Settings/.test(error) && <button onClick={() => openSettings("connections")} className="underline">Open Settings</button>}
            </p>
          )}
          {busy && progress && (
            <p role="status" className="text-xs text-faint">
              {progress.round > 0 && `Round ${progress.round} of ${progress.maxRounds} · `}
              {PHASE_LABEL[progress.phase]}{progress.detail ? ` ${progress.detail.length > 60 ? progress.detail.slice(0, 60) + "…" : progress.detail}` : ""}
              {progress.phase === "thinking" && thinking && clock > thinking.since && ` · ${Math.round((clock - thinking.since) / 1000)}s`}
            </p>
          )}
          {!busy && ws?.journal?.at(-1)?.kind === "interrupted" && (
            <p role="status" className="rounded-lg bg-surface px-3 py-2 text-sm text-muted">The last run in this session stopped unexpectedly (the page was closed or reloaded). What it did so far is kept above. Press Continue to pick up where it stopped, or Rewind to undo it.</p>
          )}
          {note && <p role="status" className="rounded-lg bg-surface px-3 py-2 text-sm text-muted">{note}</p>}
          {comparison && <ComparePanel comparison={comparison} prompt={baseMsgs[comparison.index]?.content ?? ""} onClose={() => setComparison(null)} onRewind={() => void rewind(comparison.index)} onOpen={showFile} />}
          {showHistory && <HistoryPanel entries={ws?.journal ?? []} onClose={() => setShowHistory(false)} />}
        </div>
      </div>
  );
  // The agent panel inside the IDE.
  const messages = (
    <div className="flex min-h-0 flex-1 flex-col">
      {transcript}
      <div className="mx-auto w-full px-4 pb-4">{composer}{footer}</div>
    </div>
  );

  const starters = (
    <>
      {TEMPLATES.filter((t) => t.id !== "blank").map((t) => (
        <button key={t.id} onClick={() => startTemplate(t.id)} className={CHIP}>{t.name}</button>
      ))}
      <FolderButton onDone={setNote} className={CHIP}>Open a folder</FolderButton>
      <button onClick={() => setImporting(true)} className={CHIP}>Import from GitHub</button>
    </>
  );
  // Classic: the greeting with the composer under it, centered; it slides to the bottom after the first prompt.
  const reopenRecent = async (r: Recent) => {
    if (!client) return setNote("Start the local service and connect it in Settings to open folders.");
    try {
      openRootSession(await resolveRecent(client, r), allSessions);
    } catch (e) {
      setNote((e as Error).message);
    }
  };
  const hero = (
    <div className="mx-auto w-full max-w-3xl pb-8 pt-8">
      <div className="text-center">
        <Mark height={34} className="rise mx-auto block" />
        <h1 className={`rise mt-5 ${HOME_TITLE}`}>What should we build first?</h1>
        <p className="rise mt-3 text-muted">Ask about this codebase or start writing code. Type / for commands and @ to mention a file.</p>
      </div>
      {note && <p role="status" className="mt-3 text-center text-sm text-muted">{note}</p>}
      {paths.length > 0 && <p className="mt-3 text-center text-sm text-muted">{paths.length} file{paths.length === 1 ? "" : "s"} loaded in this session.</p>}
      <div className="rise mt-6 flex flex-wrap justify-center gap-2" style={{ "--d": "60ms" } as React.CSSProperties}>{starters}</div>
      {recentProjects.length > 0 && (
        <div className="rise mt-6 text-center" style={{ "--d": "60ms" } as React.CSSProperties}>
          <p className="text-xs text-faint">Recent folders</p>
          <div className="mt-2 flex flex-wrap justify-center gap-x-4 gap-y-1">
            {recentProjects.slice(0, 5).map((r) => (
              <button key={r.path} onClick={() => void reopenRecent(r)} title={r.path} className="text-sm text-muted transition-colors hover:text-nv-text">{r.name}</button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
  // Code keeps its prompt bar at the bottom from the start (Chat and Cowork start centered).
  const main = (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {hasMessages ? transcript : <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4"><div className="my-auto">{hero}</div></div>}
      {ide && !wide && <p role="status" className="mx-auto mb-2 w-full max-w-3xl px-4 text-center text-sm text-muted">The IDE needs a window at least 700 pixels wide. Widen the window to open it.</p>}
      <div className={`mx-auto w-full px-4 pb-4 ${width}`}>{composer}{hasMessages && footer}</div>
    </div>
  );
  // On wide screens (1280 px and up, so the conversation keeps room) the result shows beside it and updates live.
  const page = sidePreview ? (
    <div className="flex min-h-0 flex-1">
      {main}
      <aside aria-label="Preview" className="fade-in hidden min-h-0 w-[42%] max-w-[720px] shrink-0 flex-col border-l border-line xl:flex">
        <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line px-3">
          <Icon name="eye" className="size-4 text-muted" />
          <p className="flex-1 text-sm font-medium">Preview{busy && <span className="ml-2 text-xs font-normal text-faint">updating as files change</span>}</p>
          <button onClick={() => setPreviewHiddenFor(activeId)} aria-label="Close preview" title="Close preview" className="text-muted hover:text-fg"><Icon name="x" className="size-4" /></button>
        </div>
        <Preview files={files} onPick={pointedAt} />
      </aside>
    </div>
  ) : main;
  const topbar = (
    <TopbarRight>
      {importing && <ImportRepo onClose={() => setImporting(false)} onDone={(r) => {
        setImporting(false);
        createWorkspace(r.title, r.files);
        const n = Object.keys(r.files).length;
        setNote(`Opened ${n} file${n === 1 ? "" : "s"} from GitHub${r.skipped ? `. ${r.skipped} left out (images, build output, lock files or over the limit)` : ""}.`);
      }} />}
      {sharing && ws && <ShareProject title={ws.title} files={ws.files} onClose={() => setSharing(false)} />}
      {ws && !local && Object.keys(files).length > 0 && (
        <button onClick={() => setSharing(true)} aria-label="Share or download this project" title="Share or download this project" className="flex h-9 shrink-0 items-center gap-2 rounded-lg border border-line px-2.5 text-sm text-muted transition-colors hover:text-fg lg:px-3">
          <Icon name="share" className="size-4" /> <span className="hidden lg:inline">Share</span>
        </button>
      )}
      {canPreview && !ide && (
        <button onClick={() => setPreviewHiddenFor(sidePreview ? activeId : null)} aria-pressed={sidePreview} title={sidePreview ? "Hide the preview" : "Show the preview beside the chat"} className={`hidden h-9 items-center gap-2 rounded-lg border px-3 text-sm transition-colors xl:flex ${sidePreview ? "border-nv text-nv-text" : "border-line text-muted hover:text-fg"}`}>
          <Icon name="eye" className="size-4" /> Preview
        </button>
      )}
      <button onClick={openIde} aria-pressed={ide} aria-label={ide ? "Back to the agent view" : "Switch to the full IDE"} title={ide ? "Back to the agent view" : "Switch to the full IDE"} className={`flex h-9 shrink-0 items-center gap-2 rounded-lg border px-2.5 text-sm lg:px-3 transition-colors ${ide ? "border-nv text-nv-text" : "border-line text-muted hover:text-fg"}`}>
        <Icon name="ide" className="size-4" /> <span className="hidden whitespace-nowrap lg:inline">{ide ? "Exit IDE" : "Switch to IDE"}</span>
      </button>
    </TopbarRight>
  );

  if (!ide || !ws || !wide) return <>{topbar}{page}</>;

  const agentCommands = [
    { id: "agent-review", category: "Agent", label: "Review the Code", run: () => void slash("/review", "") },
    { id: "agent-test", category: "Agent", label: "Write and Run Tests", run: () => void slash("/test", "") },
    { id: "agent-debug", category: "Agent", label: "Find and Fix Bugs", run: () => void slash("/debug", "") },
    { id: "agent-init", category: "Agent", label: "Create DEV.md Project Instructions", run: () => void slash("/init", "") },
    { id: "agent-compact", category: "Agent", label: "Compact the Conversation", run: () => void slash("/compact", "") },
    { id: "agent-rewind", category: "Agent", label: "Rewind the Last Prompt", run: () => void slash("/rewind", "") },
    { id: "agent-clear", category: "Agent", label: "Clear the Conversation", run: () => void slash("/clear", "") },
    ...PERMISSION_MODES.map((m) => ({ id: `agent-mode-${m.id}`, category: "Agent", label: `${m.label}${m.id === mode ? " (current)" : ""}`, run: () => setMode(m.id) })),
  ];

  return (
    <>
      {topbar}
      <Ide
        key={ws.id}
        ws={ws}
        client={client}
        agent={messages}
        agentBusy={busy}
        changes={<DiffsPanel pending={pending} onDecide={decide} />}
        changesCount={pending.length}
        browserTerminal={local ? (client ? <LocalTerminal client={client} root={local.rootId} path={local.path} onOpen={showFile} folders={[{ rootId: local.rootId, name: local.name }, ...extraFolders.map((f) => ({ rootId: f.rootId, name: f.name }))]} pendingCommand={termCmd} onExplainFailure={(cmd, code, out) => { setIdeLayout({ agent: true }); void runTurn(`Explain why this terminal command failed (exit code ${code ?? "unknown"}):\n\`${cmd}\`\n\nOutput:\n\`\`\`\n${out.slice(-2000)}\n\`\`\``); }} /> : <NotYet what="Connect the local service to use the terminal." />) : <Terminal lines={term} cwd={cwd} busy={busy} onRun={terminalRun} onOpen={showFile} />}
        gitBase={gitBase}
        git={local ? null : ({ onCompare, onOpen }) => (
          <div className="flex min-h-0 flex-1 flex-col">
            <p className="px-3 pb-2 text-xs text-faint">Browser session: this history is kept by DevSpace in your browser. It is not a Git repository and nothing is committed to disk.</p>
            <GitPanel git={ws.git} files={files} onCompare={onCompare} onOpen={onOpen} onChange={(git, next) => updateWorkspace(ws.id, (w) => (next ? userEdited({ ...w, git, files: next }, compareFiles(w.files, next).map((f) => f.path), Date.now(), "discarded changes in") : { ...w, git }))} />
          </div>
        )}
        preview={local ? null : (now, page) => <Preview files={now} page={page} onPick={pointedAt} />}
        live={running === ws.id ? live : null}
        pending={pending}
        onDecide={(x, verdict) => decide(x.index, [x.change], verdict)}
        onDirect={local ? (chipMode === "ask" ? () => chooseMode("balanced") : null) : mode === "ask" ? () => setMode("auto") : null}
        commands={agentCommands}
        request={request}
        onActiveFile={setOpenFile}
        message={error || note}
        onExit={exitIde}
        onExitReady={exitReady}
        assist={assist}
        assistDown={assistDown}
        onRunShell={(cmd) => setTermCmd({ cmd, seq: Date.now() })}
        onAskAi={(prompt) => { setIdeLayout({ agent: true }); void runTurn(prompt); }}
      />
    </>
  );
}

const WIDE = "(min-width: 700px)";
const subscribeWide = (fn: () => void) => {
  const m = window.matchMedia(WIDE);
  m.addEventListener("change", fn);
  return () => m.removeEventListener("change", fn);
};
function useWide() {
  return useSyncExternalStore(subscribeWide, () => window.matchMedia(WIDE).matches, () => true);
}

const PLAN_MODE = { id: "plan", label: "Plan mode", hint: "Explore and propose a plan; nothing is changed or run except reading" };
const FAST_MODELS = ["gemini-3.5-flash-lite", "nvidia/nemotron-3.5-lightning-30b-a3b"];

function ComparePanel({ comparison, prompt, onClose, onRewind, onOpen }: { comparison: { rows: FileDiff[]; note?: string }; prompt: string; onClose: () => void; onRewind: () => void; onOpen: (path: string) => void }) {
  const { rows, note } = comparison;
  return (
    <section aria-label="Changes since this prompt" className="rounded-xl border border-line bg-surface p-3 text-sm">
      <div className="flex items-center gap-2">
        <p className="min-w-0 flex-1 truncate font-medium">Changes since “{prompt.slice(0, 60)}”</p>
        <button onClick={onRewind} className="rounded-lg px-2 py-1 text-xs text-muted hover:bg-surface-2 hover:text-fg">Rewind to here</button>
        <button onClick={onClose} aria-label="Close" className="rounded-lg px-2 py-1 text-xs text-muted hover:bg-surface-2 hover:text-fg">Close</button>
      </div>
      {note && <p className="mt-1 text-xs text-faint">{note}</p>}
      {rows.length === 0 ? <p className="mt-2 text-muted">No file has changed since then.</p> : (
        <ul className="mt-2 space-y-0.5 font-mono text-[13px]">
          {rows.map((r) => (
            <li key={r.path} className="flex items-center gap-2">
              <span className={`w-16 shrink-0 text-xs ${r.status === "added" ? "text-nv-text" : r.status === "removed" ? "text-danger" : "text-muted"}`}>{r.status}</span>
              <button onClick={() => onOpen(r.path)} className="min-w-0 flex-1 truncate text-left hover:underline">{r.path}</button>
              {r.status === "modified" && r.added + r.removed > 0 && <span className="shrink-0 text-xs text-faint">+{r.added} −{r.removed}</span>}
              {r.by && <span className={`shrink-0 text-xs ${r.by === "you" ? "text-fg" : "text-faint"}`}>{r.by === "you" ? "you (kept on rewind)" : "agent"}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const KIND_LABEL: Record<string, string> = { prompt: "Prompt", agent: "Agent", user: "You", rewind: "Rewind", interrupted: "Interrupted", recovered: "Recovered", migrated: "Storage" };

/** The session's audit trail: prompts, the agent's writes, your edits, rewinds and interruptions. */
function HistoryPanel({ entries, onClose }: { entries: { at: number; kind: string; text: string }[]; onClose: () => void }) {
  return (
    <section aria-label="Session history" className="rounded-xl border border-line bg-surface p-3 text-sm">
      <div className="flex items-center">
        <p className="flex-1 font-medium">Session history</p>
        <button onClick={onClose} className="rounded-lg px-2 py-1 text-xs text-muted hover:bg-surface-2 hover:text-fg">Close</button>
      </div>
      {entries.length === 0 ? <p className="mt-2 text-muted">Nothing recorded yet.</p> : (
        <ol className="mt-2 max-h-72 space-y-0.5 overflow-y-auto font-mono text-[13px]">
          {[...entries].reverse().map((e, i) => (
            <li key={i} className="flex gap-2">
              <span className="shrink-0 text-faint">{new Date(e.at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
              <span className={`w-20 shrink-0 ${e.kind === "interrupted" ? "text-danger" : e.kind === "agent" ? "text-nv-text" : "text-muted"}`}>{KIND_LABEL[e.kind] ?? e.kind}</span>
              <span className="min-w-0 flex-1 break-words">{e.text}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
