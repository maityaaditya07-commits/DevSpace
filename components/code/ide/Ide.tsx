"use client";
import type { EditorState } from "@codemirror/state";
import { indentUnit } from "@codemirror/language";
import { forEachDiagnostic, setDiagnostics, type Diagnostic } from "@codemirror/lint";
import type { EditorView } from "@codemirror/view";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useBareLayout, useShell } from "@/components/AppShell";
import { Icon } from "@/components/Icons";
import { syntaxTree } from "@codemirror/language";
import type { SyntaxNode } from "@lezer/common";
import { IMPROVE, mayAssist, rewritePrompt, type ImproveKind } from "@/lib/code/assist";
import { changesField, createSink, editorAdapter, filePath, findProblems, setBase, type Sink } from "@/lib/code/cm";
import { redo, undo } from "@codemirror/commands";
import { caseCommand, expandSelection, joinLines, removeDuplicates, shrinkSelection, sortAscending, sortDescending, trimLines, type Case } from "@/lib/code/lines";
import { showSignature } from "@/lib/code/signature";
import { DECLARED_PATTERN, declared, findDefinitions, projectSymbols, type ProjectSymbol } from "@/lib/code/definition";
import { nextProblem, type Problem } from "@/lib/code/problems";
import Outline from "./Outline";
import Peek, { type PeekRequest, type Place } from "./Peek";
import { createService, SERVED } from "@/lib/code/service";
import { BrowserTs, type CodeHelp } from "@/lib/code/ts-browser";
import { TS_FILE } from "@/lib/code/ts-project";
import { createAssist, suggestNow } from "@/lib/code/ghost";
import type { ApiMsg } from "@/lib/stream";
import { Conflict, Editors, localBackend, memoryBackend } from "@/lib/code/editors";
import { canFormat, formatNative, formatText, readConfig } from "@/lib/code/format";
import { tidyDocument } from "@/lib/code/spacing";
import { detectEol, detectLanguage, formatBuiltIn, inScope, tidyForSave } from "@/lib/code/text";
import { themeStyle, useIdeThemes } from "@/lib/code/themes";
import { localTree, memoryTree, withoutHidden } from "@/lib/code/tree";
import { groupTask, NO_PROJECT_SETTINGS, readSettings, readTasks, readWorkspaceFile, taskCommand, writeWorkspaceFile, NEW_TASKS, type ProjectSettings } from "@/lib/code/vscode-files";
import type { LocalClient, Place as FilePlace } from "@/lib/local/client";
import { readUser, setUserString, useUserJson, useUserString, writeUser } from "@/lib/store";
import { breakpointsIn, CAN_DEBUG, cleanPoints, putBreakpoint, setStopped, toggleBreakpoint, type PointInfo } from "@/lib/code/breakpoints";
import { NEW_LAUNCH, readLaunch, resolveLaunch } from "@/lib/code/launch";
import { useDebugger, type Breakpoints } from "./useDebugger";
import { formatKeys, KeyMatcher, resolveBindings, type Bindings } from "@/lib/code/keybindings";
import { setEditorSettings, useEditorSettings } from "@/lib/code/editor-settings";
import IdePrefs, { type PrefsPage } from "./IdePrefs";
import { useUserCommands } from "@/lib/code/commands";
import { extensionKeys, useExtensions } from "@/lib/code/extensions";
import MergeEditor, { parseConflicts } from "./MergeEditor";
import TasksTests, { type TasksTab } from "./TasksTests";
import { displayPath, extraKey, extraName, multiBackend, recordRecent, splitKey, useRecent, type Recent } from "@/lib/code/folders";
import { resolveRecent } from "@/lib/code/recent-open";
import { openRootSession } from "../OpenFolder";
import { updateWorkspace, useWorkspaces } from "@/lib/workspace";
import type { LspEdit, LspTarget } from "@/local/lsp";
import type { RootInfo } from "@/local/protocol";
import { useContextMenu, type MenuItem } from "./ContextMenu";
import { fileSymbols, symbolPath } from "@/lib/code/symbols";
import { activateInGroup, closeGroup, closeInGroup, focus, focusedPath, moveTab, NO_SPLIT, openInFocused, reconcile, split, splitNew, type Groups } from "@/lib/code/groups";
import type { Workspace } from "@/lib/workspace";
import OpenFolder from "../OpenFolder";
import EditorPane, { FindWidget, revealLine, type Cursor, type FindRequest } from "./EditorPane";
import type { Pending } from "../DiffsPanel";
import LiveWriter from "./LiveWriter";
import OutputPanel from "./OutputPanel";
import { useRunner } from "./useRunner";
import { languageName } from "@/lib/code/languages";
import { needsPage, pageFor, runCommand, runnerFor } from "@/lib/code/run";
import DiffPane, { type Compare } from "./DiffPane";
import FileTree from "./FileTree";
import Palette, { type Command } from "./Palette";
import { ActivityLog, Banner, clamp, CompareView, OpenEditors, Overlay, Sessions, Splitter, UnsavedDialog, Welcome } from "./parts";
import { askInput } from "./ask";
import FileIcon from "./FileIcon";
import FileLooks from "./FilePreview";
import { HAS_PREVIEW } from "@/lib/code/file-icons";
import AiReview, { type ReviewState } from "./AiReview";
import { AGENT_MIN, fitPanels, PREVIEW_MIN, SIDE_MIN } from "@/lib/code/layout";
import LivePreview, { useDevServer } from "./LivePreview";
import SearchView, { type ReplaceChange, type SearchFn } from "./SearchView";
import { decorations, MultiSourceControl, sameBreaks, useGitStatus } from "./SourceControl";
import Timeline from "./Timeline";
import { rowsAt, sideRows, takeRows } from "@/lib/code/changes";
import { diffLines } from "@/lib/diff";
import { joinChunk } from "@/lib/restart";
import { loadSession, saveSession } from "@/lib/code/session";

type View = "explorer" | "search" | "scm" | "tasks" | "sessions";
type PanelTab = "problems" | "output" | "terminal" | "changes" | "activity";
type Layout = { view: View | null; side: number; agent: boolean; agentW: number; panel: boolean; panelTab: PanelTab; panelH: number; autoSave: boolean; preview: boolean; previewW: number; aiInline: boolean; aiAutocorrect: boolean; zen: boolean; minimap?: boolean };
const SETTINGS_FILE = ".vscode/settings.json";
const TASKS_FILE = ".vscode/tasks.json";
const NO_KEYS: Bindings = {};
const EDITOR_KEYS = new Set(["lspDefinition", "lspReferences", "lspRename", "quickFix", "peekDefinition", "implementation", "signature", "expand", "shrink", "joinLines"]); // shortcuts that only mean something in the text
const SERVED_TYPED = /\.(ts|tsx|js|jsx|mts|cts|mjs|cjs)$/i;
const OS = typeof navigator !== "undefined" && /Win/.test(navigator.platform) ? "windows" : typeof navigator !== "undefined" && /Linux/.test(navigator.platform) ? "linux" : "osx";
const noop = () => {};
const NO_POINTS: Breakpoints = {};
const breakpointKey = (id: string) => `code:breakpoints:${id}`;
const RECHECK_MS = 900;
const DEFAULT_LAYOUT: Layout = { view: "explorer", side: 250, agent: true, agentW: 400, panel: true, panelTab: "terminal", panelH: 220, autoSave: false, preview: false, previewW: 480, aiInline: true, aiAutocorrect: true, zen: false };

/** The model for editor help (suggestions, fixes, improvements). null when none is connected. */
export type AssistModel = { label: string; stream: (messages: ApiMsg[], signal: AbortSignal) => AsyncIterable<string>; choices: { id: string; label: string; current: boolean }[]; choose: (id: string) => void } | null;
let handledRequest = 0;
const AUTO_SAVE_MS = 1000;
const SEARCH_MAX = 500;
const REMEMBER_MS = 300; // unsaved text is stored this long after a change
const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = mac ? "⌘" : "Ctrl+";

export type IdeProps = {
  ws: Workspace;
  client: LocalClient | null;
  agent: React.ReactNode;
  agentBusy: boolean;
  changes: React.ReactNode;
  changesCount: number;
  browserTerminal: React.ReactNode;
  git: ((api: { onCompare: (c: Compare) => void; onOpen: (path: string) => void }) => React.ReactNode) | null; // browser sessions; real folders use Git itself
  gitBase: ((path: string) => string | null) | null; // browser sessions: the staged or committed text
  preview: ((files: Record<string, string>, page: string) => React.ReactNode) | null; // browser sessions: a page with the text as it is in the editor
  live: string | null; // the agent's reply while it comes in
  pending: Pending[];
  onDecide: (p: Pending, verdict: "accepted" | "rejected") => void;
  onDirect: (() => void) | null;
  commands: Command[];
  request: { path: string; line?: number; seq: number } | null; // open this file (from the agent's chat, /open, the terminal)
  onActiveFile: (path: string | null) => void;
  message: string; // the agent's latest note or error, shown here while its panel is hidden
  onExit: () => void;
  onExitReady: (exit: (() => void) | null) => void; // hands out "leave the IDE", which asks about unsaved edits first
  assist: AssistModel;
  assistDown: string | null; // why that model cannot answer right now
  onRunShell?: (cmd: string) => void;
  onAskAi?: (prompt: string) => void;
};

export default function Ide(p: IdeProps) {
  useBareLayout(true);
  const { openSettings } = useShell();
  const [notice, notify] = useState<string | null>(null); // what an action in the IDE has to say
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => notify(null), 8000);
    return () => { clearTimeout(t); };
  }, [notice]);
  const folder = p.ws.local;
  const local = useMemo(() => (folder && p.client ? { client: p.client, root: folder.rootId, name: folder.name } : null), [folder, p.client]);
  const wsId = p.ws.id;
  const sink = useMemo<Sink>(() => createSink(), []);
  const primary = useMemo(() => (local ? localBackend(local.client, local.root) : memoryBackend(wsId)), [local, wsId]);
  // Extra folders (multi-root): their files are keyed "⧉name/path"; the routing layer stays the same object when
  // folders are added or removed, so open tabs stay open.
  const multi = useMemo(() => multiBackend(primary), [primary]);
  const backend = multi.backend;
  const extras = useMemo(() => (local ? p.ws.folders ?? [] : []), [local, p.ws.folders]);
  const extraTrees = useMemo(() => (local ? extras.map((f) => ({ f, tree: localTree(local.client, f.rootId) })) : []), [local, extras]);
  useEffect(() => {
    multi.setExtras(new Map(local ? extras.map((f) => [f.name, localBackend(local.client, f.rootId)]) : []));
  }, [multi, local, extras]);
  // The project's own settings (.vscode/settings.json) win over yours while it is open.
  const [project, setProject] = useState<ProjectSettings>(NO_PROJECT_SETTINGS);
  useEffect(() => {
    let live = true;
    const load = () => void backend.read(SETTINGS_FILE).then((f) => {
      if (!live) return;
      try {
        setProject(readSettings(f.content ?? ""));
      } catch (e) { notify(`${SETTINGS_FILE} can't be read: ${(e as Error).message}`); } // the last good version stays
    }, () => { if (live) setProject(NO_PROJECT_SETTINGS); });
    load();
    const off = backend.subscribe((path) => { if (path === SETTINGS_FILE) load(); });
    return () => { live = false; off(); };
  }, [backend]);
  const hidden = project.hide.join(",");
  const tree = useMemo(() => withoutHidden(local ? localTree(local.client, local.root) : memoryTree(wsId), hidden ? hidden.split(",") : []), [local, wsId, hidden]);
  const assist = useMemo(() => createAssist(), []);
  const service = useMemo(() => createService(), []); // code help for the open folder, filled in below
  const editors = useMemo(() => new Editors<EditorState>(backend, editorAdapter(sink, assist, service, (path) => readUser<Record<string, unknown>>(breakpointKey(wsId), NO_POINTS)[path])), [backend, sink, assist, service, wsId]);
  useEffect(() => editors.start(), [editors]);
  const snap = useSyncExternalStore(editors.subscribe, editors.snapshot, editors.snapshot);
  // Split editors: the first group is the editor model's tabs; the second shows the files split into it.
  const [groupsRaw, setGroups] = useState<Groups>(NO_SPLIT);
  const openPaths = useMemo(() => snap.tabs.map((t) => t.path), [snap.tabs]);
  const groups = useMemo(() => reconcile(groupsRaw, openPaths), [groupsRaw, openPaths]);
  const hasSplits = groups.splits.length > 0;
  const active = focusedPath(groups, snap.active); // the focused editor: save, find, format and breadcrumbs act on it
  const activeTab = snap.tabs.find((t) => t.path === active) ?? null;
  const firstTab = snap.tabs.find((t) => t.path === snap.active) ?? null;
  const [splitSizes, setSplitSizes] = useState<number[]>([]);
  const groupsBoxRef = useRef<HTMLDivElement>(null);

  // Open tabs, pins, splits and unsaved text come back after leaving the IDE or a reload. A real folder waits for the
  // local service: without it nothing can be read, and saving then would forget what was open.
  const canRemember = !folder || !!local;
  const groupsRef = useRef(groups);
  const rememberRef = useRef<() => void>(() => {});
  useEffect(() => {
    if (!canRemember) return;
    let live = true;
    let ready = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const write = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      if (ready) void saveSession(wsId, { ...editors.session(), groups: groupsRef.current }).catch(() => {});
    };
    const later = () => { timer ??= setTimeout(write, REMEMBER_MS); };
    rememberRef.current = later;
    void loadSession(wsId).catch(() => null).then(async (s) => {
      if (!live) return;
      if (s) {
        await editors.restore(s);
        if (!live) return;
        if (s.groups?.splits.length) setGroups(s.groups);
      }
      ready = true;
      editors.onChange = later;
      later();
    });
    const hide = () => { if (timer) write(); };
    window.addEventListener("pagehide", hide);
    document.addEventListener("visibilitychange", hide);
    return () => {
      live = false;
      write();
      editors.onChange = () => {};
      window.removeEventListener("pagehide", hide);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [canRemember, editors, wsId]);
  useEffect(() => {
    groupsRef.current = groups;
    rememberRef.current();
  }, [groups]);

  const saved = useUserString("code:ide-layout");
  const layout: Layout = useMemo(() => ({ ...DEFAULT_LAYOUT, ...(saved ? (JSON.parse(saved) as Partial<Layout>) : {}) }), [saved]);
  const setLayout = useCallback((patch: Partial<Layout>) => setUserString("code:ide-layout", JSON.stringify({ ...layout, ...patch })), [layout]);
  useEffect(() => {
    editors.setAutoSave(project.autoSave ?? layout.autoSave ? AUTO_SAVE_MS : 0);
  }, [editors, layout.autoSave, project.autoSave]);

  // ---------------------------------------------------------------- AI help in the editor

  const [review, setReview] = useState<ReviewState | null>(null);
  const [corrected, setCorrected] = useState<string | null>(null);
  const [aiMenu, setAiMenu] = useState(false);
  const reviewCtrl = useRef<AbortController | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0); // the IDE's real width, for fitting the panels
  const [sheet, setSheet] = useState(false); // the agent as a sheet over the editor, on narrow windows
  const toggleAgentRef = useRef<() => void>(() => {});
  const callToggleAgent = useCallback(() => toggleAgentRef.current(), []);
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(el);
    return () => { ro.disconnect(); };
  }, []);
  const model = p.assist;

  /** Streams a rewrite of [from, to) in `path` into the review panel. */
  const rewrite = useCallback((kind: ImproveKind, path: string, from: number, to: number, problem?: string) => {
    const s = editors.state(path);
    if (!s) return;
    if (!model) return notify("Connect a model in Settings to use AI help.");
    if (!mayAssist(path)) return notify(`${path} looks like a credential file, so it is never sent to a model.`);
    const original = s.sliceDoc(from, to);
    const around = { before: s.sliceDoc(Math.max(0, from - 1500), from), after: s.sliceDoc(to, to + 800) };
    reviewCtrl.current?.abort();
    const ctrl = (reviewCtrl.current = new AbortController());
    const id = Date.now();
    setReview({ id, path, kind, from, to, original, raw: "", done: false, model: model.label });
    void (async () => {
      let raw = "";
      let frame = 0;
      const show = (done: boolean, error?: string) => setReview((r) => (r && r.id === id ? { ...r, raw, done, error } : r));
      try {
        for await (const chunk of model.stream(rewritePrompt(kind, path, detectLanguage(path), original, around, problem), ctrl.signal)) {
          raw = joinChunk(raw, chunk);
          if (!frame) frame = requestAnimationFrame(() => { frame = 0; show(false); });
        }
        cancelAnimationFrame(frame);
        show(true);
      } catch (e) {
        cancelAnimationFrame(frame);
        show(true, ctrl.signal.aborted ? undefined : (e as Error).message);
      }
    })();
  }, [editors, model]);
  const rewriteRef = useRef(rewrite);
  useEffect(() => {
    rewriteRef.current = rewrite;
  }, [rewrite]);
  const activeRef = useRef<string | null>(null);

  useEffect(() => {
    assist.configure({
      inline: layout.aiInline,
      autocorrect: layout.aiAutocorrect,
      stream: p.assistDown ? null : model?.stream ?? null, // no request per pause to a model that is known to be down
      // "Fix with AI" on a problem: the lines around it, with the error message.
      onFix: (v, from, to, message) => {
        const path = activeRef.current;
        if (!path) return;
        const doc = v.state.doc;
        const a = doc.line(Math.max(1, doc.lineAt(from).number - 6));
        const b = doc.line(Math.min(doc.lines, doc.lineAt(to).number + 6));
        rewriteRef.current("fix", path, a.from, b.to, message);
      },
      onAutocorrect: (from, to) => setCorrected(`${from} → ${to}`),
    });
  }, [assist, layout.aiInline, layout.aiAutocorrect, model, p.assistDown]);
  useEffect(() => {
    if (!corrected) return;
    const t = setTimeout(() => setCorrected(null), 3000);
    return () => clearTimeout(t);
  }, [corrected]);

  const [views, setViews] = useState<Record<number, EditorView | null>>({});
  const setGroupView = useCallback((idx: number, v: EditorView | null) => {
    setViews((prev) => (prev[idx] === v ? prev : { ...prev, [idx]: v }));
  }, []);
  const view = views[groups.focus] ?? views[0] ?? null;
  const [cursor, setCursor] = useState<Cursor>({ line: 1, col: 1, selected: 0, lines: 1 });
  // Breadcrumb symbols follow the cursor (re-read when it moves).
  const crumbs = useMemo(() => (view && active && cursor.line > 0 ? symbolPath(view.state, view.state.selection.main.head) : []), [view, active, cursor]);
  const symbolsOfFile = useCallback(() => (view && active ? fileSymbols(view.state) : []), [view, active]);
  const goToOffset = useCallback((from: number) => {
    if (!view) return;
    const line = view.state.doc.lineAt(Math.min(from, view.state.doc.length));
    revealLine(view, line.number, from - line.from + 1);
  }, [view]);
  const [find, setFind] = useState<FindRequest | null>(null);
  const [palette, setPalette] = useState<string | null>(null);
  const [prefs, setPrefs] = useState<PrefsPage | null>(null); // Preferences: editor settings, keyboard shortcuts, custom commands or extensions
  const userCmds = useUserCommands();
  const extensions = useExtensions();
  const [peek, setPeek] = useState<PeekRequest | null>(null); // a definition or references, looked at without leaving the file
  const [blameLines, setBlameLines] = useState<{ line: number; commit: string; author: string; summary: string }[] | null>(null);
  const [showMerge, setShowMerge] = useState(true);
  const mySettings = useEditorSettings();
  const settings = useMemo(() => ({ ...mySettings, ...project.editor }), [mySettings, project]);
  const ideTheme = useIdeThemes().current;
  const myKeys = useUserJson<Bindings>("ide-keybindings", NO_KEYS);
  const bindings = useMemo(() => resolveBindings({ ...extensionKeys(extensions), ...myKeys }, mac), [myKeys, extensions]);
  const [files, setFiles] = useState<string[]>([]);
  const [recent, setRecent] = useState<string[]>([]);
  const [closing, setClosing] = useState<{ paths: string[]; then?: () => void } | null>(null);
  const [searchSeq, setSearchSeq] = useState(0);
  const [previewing, setPreviewing] = useState<Set<string>>(() => new Set()); // "group:path" shown as it will look
  const [compare, setCompare] = useState<string | null>(null);
  const [folderOpen, setFolderOpen] = useState(false);
  const [addFolder, setAddFolder] = useState(false);
  const recentProjects = useRecent();
  const sessions = useWorkspaces();
  const [diff, setDiff] = useState<Compare | null>(null);
  const git = useGitStatus(local?.client ?? null, local?.root ?? null);
  const dev = useDevServer(local?.client ?? null, local?.root ?? null);
  const decor = useMemo(() => decorations(git.status), [git.status]);

  const { onActiveFile, request } = p;
  useEffect(() => {
    onActiveFile(active);
    activeRef.current = active;
  }, [active, onActiveFile]);
  useEffect(() => {
    if (!request || request.seq <= handledRequest) return; // each request once, also when the IDE is opened again
    handledRequest = request.seq;
    void editors.open(request.path, request.line ? { line: request.line } : undefined);
  }, [request, editors]);
  const previewOpen = layout.preview;
  // The tab in use is always visible, however many are open.
  useEffect(() => {
    rootRef.current?.querySelector('[aria-label="Open editors"] [aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [snap.active, snap.tabs.length]);

  /** Shows a file in the focused group; the other groups keep what they show. */
  const open = useCallback((path: string, line?: number, column?: number) => {
    void editors.open(path, line ? { line, column } : undefined, groups.focus > 0);
    setGroups((g) => openInFocused(reconcile(g, openPaths), path));
    setRecent((r) => [path, ...r.filter((x) => x !== path)].slice(0, 20));
  }, [editors, groups.focus, openPaths]);
  const cycle = useCallback((step: 1 | -1) => {
    const group = groups.splits[groups.focus - 1];
    if (!group) return editors.cycle(step);
    const i = group.tabs.indexOf(group.active ?? "");
    setGroups((g) => activateInGroup(reconcile(g, openPaths), groups.focus, group.tabs[(i + step + group.tabs.length) % group.tabs.length]));
  }, [editors, groups, openPaths]);
  /** The Explorer renamed a file or folder: its tabs follow, in every group. */
  const renamed = useCallback((from: string, to: string) => {
    editors.renamed(from, to);
    setGroups((g) => reconcile(g, editors.snapshot().tabs.map((t) => t.path), { from, to }));
  }, [editors]);

  // ---------------------------------------------------------------- unsaved changes

  const dirty = useMemo(() => new Set(snap.tabs.filter((t) => t.dirty).map((t) => t.path)), [snap]);
  useEffect(() => {
    if (!dirty.size) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty.size]);

  /** Runs `then` once the given tabs are saved or discarded, asking first if any has unsaved changes. */
  const guard = useCallback((paths: string[], then: () => void) => {
    const unsaved = paths.filter((x) => dirty.has(x));
    if (unsaved.length) setClosing({ paths: unsaved, then });
    else then();
  }, [dirty]);
  // In a split group a tab only leaves that group; in group 0 it closes the file (everywhere).
  const closeTab = useCallback((path: string) => {
    if (groups.focus >= 1 && groups.splits[groups.focus - 1]?.tabs.includes(path)) {
      setGroups((g) => closeInGroup(reconcile(g, openPaths), groups.focus, path));
    } else guard([path], () => editors.close(path, true));
  }, [guard, editors, groups, openPaths]);

  const { onExit, onExitReady } = p;
  const leave = useCallback(() => guard(openPaths, onExit), [guard, openPaths, onExit]);
  useEffect(() => {
    onExitReady(leave);
    return () => { onExitReady(null); };
  }, [leave, onExitReady]);

  const toggleFullscreen = useCallback(() => {
    if (typeof document === "undefined") return;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else void document.documentElement.requestFullscreen?.().catch(() => notify("Full screen is not available here."));
  }, []);

  // ---------------------------------------------------------------- folders: add, remove, recent

  const addToWorkspace = useCallback((root: RootInfo) => {
    if (root.id === folder?.rootId || extras.some((f) => f.rootId === root.id)) return notify(`${root.name} is already in this workspace.`);
    const name = extraName(root.name, [folder?.name ?? "", ...extras.map((f) => f.name)]);
    updateWorkspace(wsId, (w) => ({ ...w, folders: [...(w.folders ?? []), { rootId: root.id, name, path: root.path }] }));
    recordRecent({ rootId: root.id, name: root.name, path: root.path });
    notify(`Added ${root.path}. Search, Git, the terminal and the agent still work in ${folder?.name ?? "the first folder"}.`);
  }, [folder, extras, wsId]);
  const removeFromWorkspace = useCallback((name: string) => {
    const mine = snap.tabs.map((t) => t.path).filter((k) => splitKey(k)?.name === name);
    guard(mine, () => {
      mine.forEach((k) => editors.close(k, true));
      updateWorkspace(wsId, (w) => ({ ...w, folders: (w.folders ?? []).filter((f) => f.name !== name) }));
    });
  }, [snap.tabs, guard, editors, wsId]);
  /** Adds every folder a .code-workspace file lists. Folders you haven't opened before are approved by this choice. */
  const openWorkspaceFile = useCallback(async (path: string) => {
    if (!local || !folder) return;
    try {
      const dir = `${folder.path}/${path}`.replace(/\/[^/]*$/, "");
      const listed = readWorkspaceFile(editors.text(path) ?? (await backend.read(path)).content ?? "", dir);
      const known = new Set([folder.path, ...extras.map((f) => f.path)]);
      const missing: string[] = [];
      const added: { rootId: string; name: string; path: string }[] = [];
      for (const f of listed.filter((x) => !known.has(x.path))) {
        const root = await local.client.approve(f.path).catch(() => null);
        if (!root) missing.push(f.path);
        else if (!added.some((x) => x.rootId === root.id)) added.push({ rootId: root.id, name: extraName(f.name ?? root.name, [folder.name, ...extras.map((x) => x.name), ...added.map((x) => x.name)]), path: root.path });
      }
      if (added.length) updateWorkspace(wsId, (w) => ({ ...w, folders: [...(w.folders ?? []), ...added] }));
      notify(`${added.length ? `Added ${added.map((x) => x.name).join(", ")}.` : listed.length ? "Its folders are already here." : "This file lists no folders."}${missing.length ? ` Not found: ${missing.join(", ")}.` : ""}`);
    } catch (e) { notify((e as Error).message); }
  }, [local, folder, extras, editors, backend, wsId]);
  const saveWorkspaceFile = useCallback(async () => {
    if (!folder) return;
    const path = `${folder.name}.code-workspace`;
    try {
      await backend.write(path, writeWorkspaceFile([folder, ...extras], folder.path), null);
      void editors.open(path);
    } catch (e) { notify(e instanceof Conflict ? `${path} already exists.` : (e as Error).message); }
  }, [folder, extras, backend, editors]);
  const reopen = useCallback(async (r: Recent) => {
    if (!p.client) return notify("Connect the local service to open folders.");
    try {
      const root = await resolveRecent(p.client, r);
      guard(snap.tabs.map((t) => t.path), () => openRootSession(root, sessions));
    } catch (e) {
      notify((e as Error).message);
    }
  }, [p, guard, snap.tabs, sessions]);

  // ---------------------------------------------------------------- problems (instant, local diagnostics)

  const problems = useMemo(() => {
    const out: Problem[] = [];
    void cursor; // recomputed as diagnostics land (reported through the cursor tick)
    for (const t of snap.tabs) {
      const s = editors.state(t.path);
      if (!s) continue;
      forEachDiagnostic(s, (d, from) => {
        const line = s.doc.lineAt(Math.min(from, s.doc.length));
        if (out.length < 500) out.push({ path: t.path, line: line.number, col: Math.min(from, s.doc.length) - line.from + 1, message: d.message, severity: d.severity });
      });
    }
    return out;
  }, [snap, editors, cursor]);

  // ---------------------------------------------------------------- commands

  /** A file as the service sees it: its folder, its path there, and the unsaved text of that folder's open files. */
  const browserTs = useMemo(() => new BrowserTs(), []);
  useEffect(() => { browserTs.setFiles(p.ws.files); }, [browserTs, p.ws.files]);
  useEffect(() => () => { browserTs.stop(); }, [browserTs, wsId]);
  const placeOf = useCallback((path: string): { client: LocalClient; at: FilePlace; keyOf: (p: string) => string } | null => {
    if (!local) return null;
    const k = splitKey(path);
    const root = k ? (extras.find((f) => f.name === k.name)?.rootId ?? local.root) : local.root;
    const unsaved: Record<string, string> = {};
    for (const t of editors.snapshot().tabs) {
      const tk = splitKey(t.path);
      const text = t.dirty && !t.deleted ? editors.text(t.path) : null;
      if (text !== null && (tk?.name ?? null) === (k?.name ?? null)) unsaved[tk ? tk.rel : t.path] = text;
    }
    return { client: local.client, at: { root, path: k ? k.rel : path, unsaved }, keyOf: (p: string) => (k ? extraKey(k.name, p) : p) };
  }, [local, extras, editors]);
  /** Who answers questions about a file: the local service, or TypeScript in the browser for a browser session. */
  const helpFor = useCallback((path: string): { client: CodeHelp; at: FilePlace; keyOf: (p: string) => string } | null => {
    if (local) return placeOf(path);
    if (!TS_FILE.test(path)) return null;
    const unsaved: Record<string, string> = {};
    for (const t of editors.snapshot().tabs) {
      const text = t.dirty && !t.deleted ? editors.text(t.path) : null;
      if (text !== null) unsaved[t.path] = text;
    }
    return { client: browserTs, at: { root: "", path, unsaved }, keyOf: (p) => p };
  }, [local, placeOf, editors, browserTs]);

  /** Formats one open file in the editor (nothing is saved). Returns a problem to show, or null. */
  const formatFile = useCallback(async (path: string): Promise<string | null> => {
    const s = editors.state(path);
    const language = editors.tab(path)?.language;
    if (!s || !language) return null;
    const text = s.doc.toString();
    const built = formatBuiltIn(text, language);
    if (built && "error" in built) return built.error;
    let next = built?.text;
    const name = languageName(path, language);
    if (next === undefined) {
      try {
        if (canFormat(language)) {
          const rc = await Promise.all([".prettierrc", ".prettierrc.json"].map((f) => backend.read(f).then((x) => x.content, () => null)));
          next = await formatText(text, language, readConfig(rc.find((x) => x !== null) ?? null));
        } else if (canFormat(language, name)) next = await formatNative(text, name, path);
        else {
          const place = placeOf(path); // Rust, Swift and others: their language server knows best
          const edits = place ? await place.client.lspFormat(place.at).catch(() => null) : null;
          next = edits ? [...edits].sort((a, b) => b.start - a.start).reduce((t, e) => t.slice(0, e.start) + e.newText + t.slice(e.start + e.length), text) : tidyDocument(s, name) ?? undefined;
        }
      } catch (e) {
        return (e as Error).message;
      }
    }
    if (next === undefined) return `No formatter for ${name}.`;
    if (editors.state(path)?.doc.eq(s.doc) && next !== text) editors.setText(path, next); // skipped when you typed meanwhile
    return null;
  }, [editors, backend, placeOf]);

  const format = useCallback(async () => {
    if (!active || !activeTab) return;
    notify(await formatFile(active));
  }, [active, activeTab, formatFile]);

  const { formatOnSave, trimOnSave, finalNewline } = settings;
  /** Saves one file, tidied up the way your settings ask. */
  const saveFile = useCallback(async (path: string) => {
    if (formatOnSave) await formatFile(path); // code that can't be parsed yet is saved as it is
    const text = editors.state(path)?.doc.toString();
    if (text !== undefined) {
      const tidy = tidyForSave(text, editors.tab(path)?.language ?? "plaintext", { trimOnSave, finalNewline });
      if (tidy !== text) editors.setText(path, tidy);
    }
    return editors.save(path);
  }, [editors, formatFile, formatOnSave, trimOnSave, finalNewline]);
  const save = useCallback(async (path = active) => {
    if (path && (await saveFile(path)) === "conflict") notify(`${path} changed on disk. Choose which version to keep.`);
  }, [saveFile, active]);
  const saveAll = useCallback(async () => {
    const failed: string[] = [];
    for (const path of dirty) if ((await saveFile(path)) !== "saved") failed.push(path);
    if (failed.length) notify(`Not saved: ${failed.join(", ")}`);
  }, [saveFile, dirty]);

  const loadFiles = useCallback(async () => {
    if (!local) return setFiles(Object.keys(p.ws.files).filter((x) => inScope(x, "", project.hide.join(","))).sort());
    try {
      const [primaryRes, ...extraRes] = await Promise.all([
        local.client.files(local.root, "", 20_000),
        ...extras.map((f) => local.client.files(f.rootId, "", 20_000).then((r) => ({ name: f.name, paths: r.paths }))),
      ]);
      setFiles([
        ...primaryRes.paths.map((x) => x.path).filter((x) => inScope(x, "", project.hide.join(","))),
        ...extraRes.flatMap((e) => e.paths.map((x) => extraKey(e.name, x.path))),
      ]);
    } catch (e) {
      notify((e as Error).message);
    }
  }, [local, extras, p.ws.files, project]);

  const showView = useCallback((v: View) => setLayout({ view: layout.view === v ? null : v }), [layout.view, setLayout]);
  const openPanel = useCallback((tab: PanelTab) => setLayout({ panel: !(layout.panel && layout.panelTab === tab), panelTab: tab }), [layout.panel, layout.panelTab, setLayout]);

  /** The code to improve: the selection (whole lines), else the function or class around the cursor, else a small file. */
  const improveTarget = useCallback((): { from: number; to: number } | null => {
    if (!view || !active) return null;
    const st = view.state;
    const sel = st.selection.main;
    if (!sel.empty) return { from: st.doc.lineAt(sel.from).from, to: st.doc.lineAt(sel.to).to };
    for (let n: SyntaxNode | null = syntaxTree(st).resolveInner(sel.head, -1); n; n = n.parent) {
      if (/Function|Method|Class|Arrow|Lambda/.test(n.name) && n.to - n.from < 12_000) return { from: st.doc.lineAt(n.from).from, to: st.doc.lineAt(n.to).to };
    }
    return st.doc.length < 12_000 ? { from: 0, to: st.doc.length } : null;
  }, [view, active]);
  const improve = useCallback((kind: ImproveKind) => {
    setAiMenu(false);
    const t = improveTarget();
    if (!active || !t) return notify("Select the code to work on first.");
    if (kind === "fix") {
      const st = view?.state;
      const here = problems.find((x) => x.path === active && st && Math.abs(x.line - st.doc.lineAt(st.selection.main.head).number) <= 3);
      return rewrite("fix", active, t.from, t.to, here?.message);
    }
    rewrite(kind, active, t.from, t.to);
  }, [improveTarget, active, rewrite, problems, view]);
  const acceptReview = useCallback((code: string) => {
    if (!review) return;
    const s = editors.state(review.path);
    if (!s) return setReview(null);
    const doc = s.doc.toString();
    let from = review.from;
    if (doc.slice(from, from + review.original.length) !== review.original) {
      // The file changed meanwhile: find the original once, or give up rather than guess.
      const at = doc.indexOf(review.original);
      if (at < 0 || doc.indexOf(review.original, at + 1) >= 0) return notify("That code changed since the suggestion was made. Run it again.");
      from = at;
    }
    editors.setText(review.path, doc.slice(0, from) + code + doc.slice(from + review.original.length));
    editors.activate(review.path);
    setReview(null);
  }, [review, editors]);

  const loadMedia = useMemo(() => (local ? (path: string) => {
    const k = splitKey(path);
    const root = k ? extras.find((f) => f.name === k.name)?.rootId ?? local.root : local.root;
    return local.client.media(root, k ? k.rel : path);
  } : null), [local, extras]);
  const togglePreview = useCallback((group: number, path: string | null) => {
    if (!path || !HAS_PREVIEW.test(path)) return notify("Markdown and SVG files have a preview.");
    const key = `${group}:${path}`;
    setPreviewing((s) => { const next = new Set(s); if (!next.delete(key)) next.add(key); return next; });
  }, []);
  const previewHere = useCallback(() => togglePreview(groups.focus, active), [togglePreview, groups.focus, active]);
  const previewSide = useCallback(() => {
    if (!active || !HAS_PREVIEW.test(active)) return togglePreview(0, active);
    const next = splitNew(reconcile(groups, openPaths), active, "row");
    setGroups(next);
    setPreviewing((s) => new Set(s).add(`${next.focus}:${active}`));
  }, [active, groups, openPaths, togglePreview]);
  const menu = useContextMenu();

  // ---------------------------------------------------------------- code help from the local service

  const serviceAt = useCallback(() => {
    const place = active && view ? placeOf(active) : null;
    if (!place || !view) return null;
    const head = view.state.selection.main.head;
    const line = view.state.doc.lineAt(head);
    return { ...place, at: { ...place.at, line: line.number, col: head - line.from + 1 } };
  }, [active, view, placeOf]);

  const helpAt = useCallback(() => {
    const place = active && view ? helpFor(active) : null;
    if (!place || !view) return null;
    const head = view.state.selection.main.head;
    const line = view.state.doc.lineAt(head);
    return { ...place, at: { ...place.at, line: line.number, col: head - line.from + 1 } };
  }, [active, view, helpFor]);

  /** Applies edits to one or more files, in the editor (nothing is saved). Files that aren't open are opened. */
  const applyEdits = useCallback(async (edits: LspEdit[], keyOf: (path: string) => string) => {
    const back = editors.activePath();
    const byFile = Map.groupBy(edits, (e) => keyOf(e.path));
    for (const [path, list] of byFile) {
      if (!editors.tab(path)) await editors.open(path, undefined, true);
      const text = editors.text(path);
      if (text !== null) editors.setText(path, [...list].sort((a, b) => b.start - a.start).reduce((t, e) => t.slice(0, e.start) + e.newText + t.slice(e.start + e.length), text));
    }
    if (back) editors.activate(back);
    return byFile.size;
  }, [editors]);

  // Where you were before each jump, for Go Back and Go Forward.
  const trail = useRef<{ back: { path: string; line: number }[]; forward: { path: string; line: number }[] }>({ back: [], forward: [] });
  const here = useCallback(() => (active && view ? { path: active, line: view.state.doc.lineAt(view.state.selection.main.head).number } : null), [active, view]);
  const jump = useCallback((path: string, line: number, col?: number) => {
    const from = here();
    if (from) trail.current = { back: [...trail.current.back, from].slice(-50), forward: [] };
    open(path, line, col);
  }, [here, open]);
  const travel = useCallback((way: "back" | "forward") => {
    const to = trail.current[way].pop();
    const from = here();
    if (!to) return;
    if (from) trail.current[way === "back" ? "forward" : "back"].push(from);
    open(to.path, to.line);
  }, [here, open]);

  /** Where the name at the cursor is defined (or its type, or what implements it). null: nothing to ask about. */
  const locate = useCallback(async (kind: LspTarget): Promise<Place[] | null> => {
    const at = helpAt();
    if (at) return (await at.client.lspDefinition(at.at, kind)).map((l) => ({ ...l, path: at.keyOf(l.path) }));
    const word = view?.state.wordAt(view.state.selection.main.head);
    if (!view || !active || !word) return null;
    const live = Object.fromEntries(Object.entries(p.ws.files).map(([path, text]) => [path, editors.state(path)?.doc.toString() ?? text]));
    return findDefinitions(live, view.state.sliceDoc(word.from, word.to), active).map((d) => ({ ...d, text: live[d.path].split("\n")[d.line - 1]?.trim() }));
  }, [helpAt, view, active, editors, p.ws.files]);
  const goTo = useCallback(async (kind: LspTarget, look = false) => {
    const what = kind === "type" ? "type definition" : kind;
    try {
      const places = await locate(kind);
      if (!places) return;
      if (!places.length) return notify(`No ${what} found here.`);
      if (!look && places.length === 1) return jump(places[0].path, places[0].line, places[0].col);
      if (!look && kind === "definition") return jump(places[0].path, places[0].line, places[0].col);
      setPeek({ title: `${places.length} ${what}${places.length === 1 ? "" : "s"}`, places, seq: Date.now() });
    } catch (e) { notify((e as Error).message); }
  }, [locate, jump]);
  const goToDefinition = useCallback(() => goTo("definition"), [goTo]);
  const findReferences = useCallback(async () => {
    const at = helpAt();
    if (!at) return;
    try {
      const places = (await at.client.lspReferences(at.at)).map((l) => ({ ...l, path: at.keyOf(l.path) }));
      if (places.length) setPeek({ title: `${places.length} reference${places.length === 1 ? "" : "s"}`, places, seq: Date.now() });
      else notify("No references found.");
    } catch (e) { notify((e as Error).message); }
  }, [helpAt]);
  /** Names declared anywhere in the project. */
  const findSymbols = useCallback(async (term: string): Promise<ProjectSymbol[]> => {
    if (!local) return projectSymbols(Object.fromEntries(Object.entries(p.ws.files).map(([path, text]) => [path, editors.state(path)?.doc.toString() ?? text])), term);
    const all = await Promise.all([{ rootId: local.root, name: null as string | null }, ...extras].map(async (f) => {
      const key = (path: string) => (f.name === null ? path : extraKey(f.name, path));
      const [typed, other] = await Promise.all([
        local.client.lspSymbols(f.rootId, term).catch(() => []),
        local.client.search(f.rootId, DECLARED_PATTERN(term), "", { max: 200 }).then((r) => r.hits, () => []), // Python, Go, Rust and others
      ]);
      const rest = other.flatMap((hit) => {
        const m = /^(.+?):(\d+): (.*)$/.exec(hit);
        const d = m && !SERVED_TYPED.test(m[1]) ? declared(m[3]) : null;
        return m && d ? [{ name: d.name, kind: d.kind, path: key(m[1]), line: Number(m[2]), col: 1 }] : [];
      });
      return [...typed.map((x) => ({ ...x, path: key(x.path) })), ...rest];
    }));
    return all.flat();
  }, [local, extras, p.ws.files, editors]);
  const goToProblem = useCallback((step: 1 | -1) => {
    const head = view?.state.selection.main.head ?? 0;
    const line = view?.state.doc.lineAt(head);
    const to = nextProblem(problems, active && line ? { path: active, line: line.number, col: head - line.from + 1 } : null, step);
    if (!to) return notify("No problems in the open files.");
    open(to.path, to.line, to.col);
    notify(to.message);
  }, [view, active, problems, open]);
  const renameSymbol = useCallback(async () => {
    const at = helpAt();
    if (!at) return;
    const newName = window.prompt("New name:")?.trim();
    if (!newName) return;
    try {
      const n = await applyEdits(await at.client.lspRename(at.at, newName), at.keyOf);
      notify(n ? `Renamed in ${n} file${n === 1 ? "" : "s"}. Save All to keep it.` : "Nothing to rename here.");
    } catch (e) { notify((e as Error).message); }
  }, [helpAt, applyEdits]);
  const organizeImports = useCallback(async () => {
    const at = helpAt();
    if (!at) return;
    try {
      if (!(await applyEdits(await at.client.lspOrganizeImports(at.at), at.keyOf))) notify("The imports are already in order.");
    } catch (e) { notify((e as Error).message); }
  }, [helpAt, applyEdits]);
  /** The fixes offered for the problem at the cursor (or the first one on its line). */
  const quickFix = useCallback(() => {
    if (!view) return;
    const st = view.state;
    const head = st.selection.main.head;
    const line = st.doc.lineAt(head);
    const near: { d: Diagnostic; from: number; to: number }[] = [];
    forEachDiagnostic(st, (d, from, to) => { if (from <= line.to && to >= line.from) near.push({ d, from, to }); });
    near.sort((a, b) => Number(b.from <= head && b.to >= head) - Number(a.from <= head && a.to >= head));
    const items = near.flatMap(({ d, from, to }) => (d.actions ?? []).map((a) => ({ label: a.name, run: () => a.apply(view, from, to) })));
    const box = view.coordsAtPos(head);
    if (!items.length || !box) return notify("No fixes for this line.");
    menu.open({ clientX: box.left, clientY: box.bottom + 4, preventDefault: noop, stopPropagation: noop }, items);
  }, [view, menu]);
  const defineRef = useRef(goToDefinition);
  useEffect(() => { defineRef.current = goToDefinition; }, [goToDefinition]);
  useEffect(() => {
    service.connect({
      check: async (path) => {
        const place = helpFor(path);
        if (!place) throw new Error("No service");
        return (await place.client.lspDiagnostics(place.at));
      },
      hover: async (path, line, col) => { const place = helpFor(path); return place ? place.client.lspHover({ ...place.at, line, col }) : null; },
      complete: async (path, line, col) => { const place = helpFor(path); return place ? place.client.lspComplete({ ...place.at, line, col }) : null; },
      signature: async (path, line, col) => { const place = helpFor(path); return place ? place.client.lspSignature({ ...place.at, line, col }) : null; },
      define: () => void defineRef.current(),
      apply: (path, edits) => { const place = helpFor(path); if (place) void applyEdits(edits, place.keyOf); },
    });
    return () => { service.connect(null); };
  }, [service, helpFor, applyEdits]);
  /** Stages (or, the other way, unstages) only the changed lines that are selected, or the one the cursor is on. */
  const stageLines = useCallback(async (undoing: boolean) => {
    const at = serviceAt();
    if (!at || !view || !active) return;
    const { from, to } = view.state.selection.main;
    const [first, last] = [view.state.doc.lineAt(from).number, view.state.doc.lineAt(to).number];
    if (dirty.has(active)) return notify("Save the file first: Git stages what is saved.");
    try {
      const { root, path } = at.at;
      const [commit, index] = await Promise.all([at.client.gitShow(root, path, "HEAD"), at.client.gitShow(root, path, "index")]);
      if (index === null) return notify("Stage the whole file first: Git doesn't track it yet.");
      const text = sameBreaks(view.state.doc.toString(), index);
      if (undoing && text !== index) return notify("This file also has changes that aren't staged, so its lines don't match. Use Unstage in the comparison instead.");
      const rows = sideRows(diffLines(undoing ? commit ?? "" : index, text));
      const chosen = rowsAt(rows, first, last);
      if (!chosen.size) return notify(undoing ? "No staged changes on these lines." : "No changes on these lines.");
      await at.client.gitStageText(root, path, takeRows(rows, (_, i) => chosen.has(i) !== undoing), index);
      git.refresh();
      notify(`${undoing ? "Unstaged" : "Staged"} ${chosen.size} line${chosen.size === 1 ? "" : "s"}.`);
    } catch (e) { notify((e as Error).message); }
  }, [serviceAt, view, active, dirty, git]);
  const showBlame = useCallback(async () => {
    const at = serviceAt();
    if (!at) return;
    try {
      const lines = await at.client.gitBlame(at.at.root, at.at.path);
      setBlameLines(lines.length ? lines : null);
      if (!lines.length) notify("No blame information for this file.");
    } catch (e) { notify((e as Error).message); }
  }, [serviceAt]);

  const taskRef = useRef<(group: "build" | "test") => Promise<void>>(async () => {});
  const commands: Command[] = useMemo(() => [
    { id: "palette", category: "General", label: "Show All Commands", run: () => setPalette(">") },
    ...(local ? [{ id: "addFolder", category: "File", label: "Add Folder to Workspace...", run: () => setAddFolder(true) }, { id: "saveWorkspace", category: "File", label: "Save Workspace as a File", run: () => void saveWorkspaceFile() }, { id: "buildTask", category: "Tasks", label: "Run Build Task", run: () => void taskRef.current("build") }, { id: "testTask", category: "Tasks", label: "Run Test Task", run: () => void taskRef.current("test") }] : []),
    ...recentProjects.filter((r) => r.rootId !== folder?.rootId).map((r) => ({ id: `recent-${r.path}`, category: "File", label: `Open Recent: ${r.name} (${r.path})`, run: () => void reopen(r) })),
    { id: "splitRight", category: "View", label: "Split Editor Right", run: () => setGroups((g) => splitNew(reconcile(g, openPaths), active, "row")) },
    { id: "splitDown", category: "View", label: "Split Editor Down", run: () => setGroups((g) => splitNew(reconcile(g, openPaths), active, "column")) },
    { id: "closeGroup", category: "View", label: "Close Editor Group", run: () => setGroups((g) => closeGroup(g, g.focus >= 1 ? g.focus : g.splits.length)) },
    { id: "focusGroup1", category: "View", label: "Focus First Editor Group", run: () => { setGroups((g) => focus(g, 0)); views[0]?.focus(); } },
    { id: "focusGroup2", category: "View", label: "Focus Second Editor Group", run: () => { setGroups((g) => focus(reconcile(g, openPaths), 1)); views[1]?.focus(); } },
    { id: "zen", category: "View", label: "Toggle Zen Mode", run: () => setLayout({ zen: !layout.zen }) },
    { id: "fullscreen", category: "View", label: "Toggle Full Screen", keys: mac ? "⌃⌘F" : "F11", run: toggleFullscreen },
    { id: "editorSettings", category: "Preferences", label: "Editor Settings", run: () => setPrefs("editor") },
    { id: "themes", category: "Preferences", label: "Color Theme", run: () => setPrefs("themes") },
    { id: "snippets", category: "Preferences", label: "Snippets", run: () => setPrefs("snippets") },
    { id: "keyboardShortcuts", category: "Preferences", label: "Keyboard Shortcuts", run: () => setPrefs("keys") },
    { id: "customCommands", category: "Preferences", label: "Custom Commands", run: () => setPrefs("commands") },
    { id: "extensions", category: "Preferences", label: "Extensions", run: () => setPrefs("extensions") },
    { id: "filePreview", category: "View", label: "Toggle File Preview", run: previewHere },
    { id: "filePreviewSide", category: "View", label: "Open File Preview to the Side", run: previewSide },
    { id: "minimap", category: "View", label: `${layout.minimap ? "Hide" : "Show"} Minimap`, run: () => setLayout({ minimap: !layout.minimap }) },
    { id: "fontBigger", category: "View", label: "Increase Editor Font Size", run: () => setEditorSettings({ fontSize: settings.fontSize + 1 }) },
    { id: "fontSmaller", category: "View", label: "Decrease Editor Font Size", run: () => setEditorSettings({ fontSize: settings.fontSize - 1 }) },
    { id: "wordWrap", category: "View", label: "Toggle Word Wrap", run: () => setEditorSettings({ wordWrap: !settings.wordWrap }) },
    { id: "run", category: "Run", label: "Run This File", run: () => void runRef.current.run() },
    { id: "goLive", category: "Run", label: "Go Live (show the web page)", run: () => void runRef.current.live() },
    { id: "save", category: "File", label: "Save", keys: `${MOD}S`, run: () => void save() },
    { id: "saveAll", category: "File", label: "Save All", keys: `${MOD}${mac ? "⌥" : "Alt+"}S`, run: () => void saveAll() },
    { id: "close", category: "View", label: "Close Editor", keys: mac ? "⌃W" : "Alt+W", run: () => active && closeTab(active) },
    { id: "reopen", category: "View", label: "Reopen Closed Editor", run: () => void editors.reopen() },
    ...(activeTab ? [{ id: "pin", category: "View", label: activeTab.pinned ? "Unpin Editor" : "Pin Editor", run: () => editors.pin(activeTab.path, !activeTab.pinned) }] : []),
    { id: "closeSaved", category: "View", label: "Close Saved Editors", run: () => editors.closeSaved() },
    { id: "closeAll", category: "View", label: "Close All Editors", run: () => { const all = snap.tabs.filter((t) => !t.pinned).map((t) => t.path); guard(all, () => all.forEach((x) => editors.close(x, true))); } },
    { id: "format", category: "Edit", label: "Format Document", keys: mac ? "⇧⌥F" : "Shift+Alt+F", run: () => void format() },
    { id: "find", category: "Edit", label: "Find", keys: `${MOD}F`, run: () => setFind({ seq: Date.now(), replace: false }) },
    { id: "replace", category: "Edit", label: "Replace", keys: mac ? "⌥⌘F" : "Ctrl+H", run: () => setFind({ seq: Date.now(), replace: true }) },
    { id: "goto", category: "Go", label: "Go to Line/Column...", keys: "Ctrl+G", run: () => setPalette(":") },
    { id: "lspDefinition", category: "Go", label: "Go to Definition", run: () => void goToDefinition() },
    { id: "peekDefinition", category: "Go", label: "Peek Definition", run: () => void goTo("definition", true) },
    { id: "projectSymbols", category: "Go", label: "Go to Symbol in Project...", run: () => setPalette("#") },
    { id: "nextProblem", category: "Go", label: "Next Problem", run: () => goToProblem(1) },
    { id: "prevProblem", category: "Go", label: "Previous Problem", run: () => goToProblem(-1) },
    { id: "goBack", category: "Go", label: "Go Back", run: () => travel("back") },
    { id: "goForward", category: "Go", label: "Go Forward", run: () => travel("forward") },
    { id: "quickFix", category: "Edit", label: "Quick Fix...", run: quickFix },
    { id: "symbols", category: "Go", label: "Go to Symbol in File...", run: () => setPalette("@") },
    { id: "quickOpen", category: "Go", label: "Go to File...", keys: `${MOD}P`, run: () => { void loadFiles(); setPalette(""); } },
    { id: "searchFiles", category: "Search", label: "Find in Files", keys: `${MOD}⇧F`.replace("Ctrl+⇧", "Ctrl+Shift+"), run: () => { setLayout({ view: "search" }); setSearchSeq((n) => n + 1); } },
    { id: "explorer", category: "View", label: "Show Explorer", keys: `${MOD}⇧E`.replace("Ctrl+⇧", "Ctrl+Shift+"), run: () => setLayout({ view: "explorer" }) },
    { id: "scm", category: "View", label: "Show Source Control", run: () => setLayout({ view: "scm" }) },
    { id: "tasks", category: "View", label: "Show Tasks, Tests & Debug", run: () => setLayout({ view: "tasks" }) },
    { id: "sessions", category: "View", label: "Show Sessions", run: () => setLayout({ view: "sessions" }) },
    ...(local || (active && TS_FILE.test(active)) ? [
      { id: "organizeImports", category: "Edit", label: "Organize Imports", run: () => void organizeImports() },
      { id: "typeDefinition", category: "Go", label: "Go to Type Definition", run: () => void goTo("type") },
      { id: "implementation", category: "Go", label: "Go to Implementations", run: () => void goTo("implementation") },
      { id: "lspReferences", category: "Go", label: "Find All References", run: () => void findReferences() },
      { id: "lspRename", category: "Edit", label: "Rename Symbol", run: () => void renameSymbol() },
    ] : []),
    ...(local ? [
      { id: "stageLines", category: "Git", label: "Stage Selected Lines", run: () => void stageLines(false) },
      { id: "unstageLines", category: "Git", label: "Unstage Selected Lines", run: () => void stageLines(true) },
      { id: "gitBlame", category: "Git", label: "Show Git Blame for File", run: () => void showBlame() },
    ] : []),
    ...(p.onAskAi ? [{
      id: "ai-refactor-project",
      category: "AI",
      label: "Refactor Across Project (with preview)...",
      run: () => {
        const goal = window.prompt("Describe the project-wide refactor:");
        if (!goal?.trim()) return;
        p.onAskAi!(`Perform this project-wide refactor and propose every file change for review before applying: ${goal.trim()}`);
      },
    }] : []),
    { id: "sidebar", category: "View", label: "Toggle Primary Side Bar", keys: `${MOD}B`, run: () => setLayout({ view: layout.view ? null : "explorer" }) },
    { id: "panel", category: "View", label: "Toggle Panel", keys: `${MOD}J`, run: () => setLayout({ panel: !layout.panel }) },
    { id: "terminal", category: "View", label: "Toggle Terminal", keys: "Ctrl+`", run: () => openPanel("terminal") },
    { id: "problems", category: "View", label: "Toggle Problems", keys: `${MOD}⇧M`.replace("Ctrl+⇧", "Ctrl+Shift+"), run: () => openPanel("problems") },
    { id: "changes", category: "View", label: "Show Agent Changes", run: () => setLayout({ panel: true, panelTab: "changes" }) },
    { id: "agent", category: "View", label: "Toggle Agent", keys: mac ? "⌃⌘I" : "Ctrl+Alt+I", run: callToggleAgent },
    { id: "autoSave", category: "File", label: `${layout.autoSave ? "Turn Off" : "Turn On"} Auto Save`, run: () => setLayout({ autoSave: !layout.autoSave }) },
    { id: "reload", category: "File", label: "Revert File (use the version on disk)", run: () => active && void editors.reload(active) },
    { id: "next", category: "View", label: "Open Next Editor", keys: "Ctrl+PageDown", run: () => cycle(1) },
    { id: "prev", category: "View", label: "Open Previous Editor", keys: "Ctrl+PageUp", run: () => cycle(-1) },
    { id: "openFolder", category: "File", label: "Open Folder...", run: () => setFolderOpen(true) },
    { id: "settings", category: "Preferences", label: "Open Settings", run: () => openSettings("local") },
    { id: "exit", category: "View", label: "Leave the IDE layout", run: leave },
    { id: "ai-fix", category: "AI", label: "Fix This Code", run: () => improve("fix") },
    { id: "ai-improve", category: "AI", label: "Improve Selection", run: () => improve("improve") },
    { id: "ai-optimize", category: "AI", label: "Optimize Selection for Performance", run: () => improve("optimize") },
    { id: "undo", category: "Edit", label: "Undo", keys: mac ? "⌘Z" : "Ctrl+Z", run: () => { if (view) undo(view); } },
    { id: "redo", category: "Edit", label: "Redo", keys: mac ? "⇧⌘Z" : "Ctrl+Y", run: () => { if (view) redo(view); } },
    ...([
      ["sortAsc", "Sort Lines Ascending", sortAscending], ["sortDesc", "Sort Lines Descending", sortDescending], ["uniqueLines", "Delete Duplicate Lines", removeDuplicates],
      ["joinLines", "Join Lines", joinLines], ["trimLines", "Trim Trailing Whitespace", trimLines], ["expand", "Expand Selection", expandSelection], ["shrink", "Shrink Selection", shrinkSelection],
      ...([["upper", "UPPERCASE"], ["lower", "lowercase"], ["title", "Title Case"], ["camel", "camelCase"], ["snake", "snake_case"], ["kebab", "kebab-case"]] as [Case, string][]).map(([to, name]) => [`case-${to}`, `Change Case to ${name}`, caseCommand(to)] as const),
    ] as const).map(([id, label, run]) => ({ id, category: "Edit", label, run: () => { if (view) { run(view); view.focus(); } } })),
    ...(local ? [{ id: "signature", category: "Edit", label: "Show Parameter Hints", run: () => { if (view) showSignature(view); } }] : []),
    { id: "ai-simplify", category: "AI", label: "Simplify Selection", run: () => improve("simplify") },
    { id: "ai-document", category: "AI", label: "Add Comments to Selection", run: () => improve("document") },
    { id: "ai-suggest", category: "AI", label: "Suggest Here", keys: mac ? "⌥\\" : "Alt+\\", run: () => {
      if (!view || !activeTab) return;
      if (!model) return notify("Connect a model in Settings to use AI help.");
      if (p.assistDown) return notify(`${model.label}: ${p.assistDown}`);
      suggestNow(view, activeTab.path, activeTab.language, assist).then((r) => r === "none" && notify("No suggestion here."), (e: Error) => notify(e.message));
    } },
    { id: "ai-inline", category: "AI", label: `${layout.aiInline ? "Turn Off" : "Turn On"} Inline Suggestions`, run: () => setLayout({ aiInline: !layout.aiInline }) },
    { id: "ai-autocorrect", category: "AI", label: `${layout.aiAutocorrect ? "Turn Off" : "Turn On"} Autocorrect`, run: () => setLayout({ aiAutocorrect: !layout.aiAutocorrect }) },
    ...(model?.choices ?? []).map((c) => ({ id: `ai-model-${c.id}`, category: "AI", label: `Use ${c.label} for Editor Help${c.current ? " (current)" : ""}`, run: () => model?.choose(c.id) })),
    ...userCmds.map((c) => ({
      id: c.id,
      category: c.category,
      label: c.label,
      run: () => {
        setLayout({ panel: true, panelTab: "terminal" });
        if (p.onRunShell) p.onRunShell(c.shell);
        else notify(`Run in terminal: ${c.shell}`);
      },
    })),
    ...extensions.filter((e) => e.enabled).flatMap((ext) =>
      (ext.commands ?? []).map((c) => ({
        id: `ext:${ext.id}:${c.id}`,
        category: c.category || ext.name,
        label: c.label,
        run: () => {
          setLayout({ panel: true, panelTab: "terminal" });
          if (p.onRunShell) p.onRunShell(c.shell);
          else notify(`Run in terminal: ${c.shell}`);
        },
      })),
    ),
    ...p.commands,
  ], [save, saveAll, active, activeTab, closeTab, editors, guard, snap.tabs, format, loadFiles, setLayout, layout, openPanel, openSettings, p, improve, view, assist, model, settings, callToggleAgent, openPaths, views, recentProjects, reopen, folder, local, userCmds, extensions, toggleFullscreen, leave, cycle, goToDefinition, findReferences, renameSymbol, organizeImports, quickFix, travel, showBlame, goTo, goToProblem, stageLines, saveWorkspaceFile, previewHere, previewSide]);
  // The palette shows the shortcuts in effect (yours, or the defaults), looked up when it renders.
  const shortcutOf = useCallback((c: Command) => (c.id in bindings ? (bindings[c.id] ? formatKeys(bindings[c.id], mac) : undefined) : c.keys), [bindings]);
  const matcher = useMemo(() => new KeyMatcher(bindings, mac), [bindings]);

  // ---------------------------------------------------------------- right-click menus
  const keyOf = (id: string) => (bindings[id] ? formatKeys(bindings[id], mac) : undefined);
  const runCmd = (id: string) => commands.find((c) => c.id === id)?.run();
  const copyText = (text: string) => void navigator.clipboard.writeText(text).then(() => notify("Copied."), () => notify("The clipboard isn't available here."));
  const tabMenu = (path: string): MenuItem[] => {
    const i = snap.tabs.findIndex((t) => t.path === path);
    const pinned = !!snap.tabs[i]?.pinned;
    const others = snap.tabs.filter((t) => t.path !== path && !t.pinned).map((t) => t.path);
    const right = snap.tabs.slice(i + 1).filter((t) => !t.pinned).map((t) => t.path);
    return [
      { label: "Close", keys: keyOf("close"), run: () => guard([path], () => editors.close(path, true)) },
      { label: "Close Others", disabled: !others.length, run: () => guard(others, () => others.forEach((x) => editors.close(x, true))) },
      { label: "Close to the Right", disabled: !right.length, run: () => guard(right, () => right.forEach((x) => editors.close(x, true))) },
      { label: "Close Saved", run: () => editors.closeSaved() },
      "separator",
      { label: pinned ? "Unpin" : "Pin", keys: keyOf("pin"), run: () => editors.pin(path, !pinned) },
      "separator",
      { label: "Split Right", keys: keyOf("splitRight"), run: () => setGroups((g) => splitNew(reconcile(g, openPaths), path, "row")) },
      { label: "Split Down", keys: keyOf("splitDown"), run: () => setGroups((g) => splitNew(reconcile(g, openPaths), path, "column")) },
      "separator",
      { label: "Copy Relative Path", run: () => copyText(path) },
    ];
  };
  /** Right-clicking beside the line numbers is about breakpoints. Returns null anywhere else. */
  const gutterMenu = (e: React.MouseEvent, v: EditorView | null, path: string | null): MenuItem[] | null => {
    if (!v || !path || !CAN_DEBUG.test(path) || !(e.target as Element).closest?.(".cm-breakpoint-gutter, .cm-lineNumbers")) return null;
    const line = v.state.doc.lineAt(v.lineBlockAtHeight(e.clientY - v.documentTop).from).number;
    const point = breakpointsIn(v.state).find((x) => x.line === line);
    const edit = () => {
      if (!point) changePoint(path, line, {});
      setLayout({ view: "tasks" });
      setTasksTab("debug");
      setEditPoint(`${path}:${line}`);
    };
    return point
      ? [{ label: "Edit Breakpoint...", run: edit }, { label: point.off ? "Turn On" : "Turn Off", run: () => changePoint(path, line, { ...point, off: !point.off }) }, { label: "Remove Breakpoint", run: () => changePoint(path, line, null) }]
      : [{ label: "Add Breakpoint", run: () => changePoint(path, line, {}) }, { label: "Add Condition or Message...", run: edit }];
  };
  const editorMenu = (): MenuItem[] => [
    { label: "Run This File", keys: keyOf("run"), run: () => runCmd("run") },
    "separator",
    { label: "Go to Definition", keys: keyOf("lspDefinition"), run: () => runCmd("lspDefinition") },
    { label: "Peek Definition", keys: keyOf("peekDefinition"), run: () => runCmd("peekDefinition") },
    ...(local || (active && TS_FILE.test(active)) ? [{ label: "Go to Type Definition", run: () => runCmd("typeDefinition") }, { label: "Go to Implementations", keys: keyOf("implementation"), run: () => runCmd("implementation") }, { label: "Find All References", keys: keyOf("lspReferences"), run: () => runCmd("lspReferences") }, { label: "Rename Symbol", keys: keyOf("lspRename"), run: () => runCmd("lspRename") }] : []),
    { label: "Quick Fix...", keys: keyOf("quickFix"), run: () => runCmd("quickFix") },
    "separator",
    { label: "Find", keys: keyOf("find"), run: () => runCmd("find") },
    { label: "Replace", keys: keyOf("replace"), run: () => runCmd("replace") },
    { label: "Format Document", keys: keyOf("format"), run: () => runCmd("format") },
    ...(local && git.status?.repo ? [{ label: "Stage Selected Lines", run: () => runCmd("stageLines") }] : []),
    "separator",
    ...(["fix", "improve", "optimize", "simplify", "document"] as const).map((k) => ({ label: `AI: ${IMPROVE[k].label}`, run: () => improve(k) })),
    "separator",
    { label: "Split Right", keys: keyOf("splitRight"), run: () => runCmd("splitRight") },
    { label: "Split Down", keys: keyOf("splitDown"), run: () => runCmd("splitDown") },
    "separator",
    { label: "Command Palette...", keys: keyOf("palette"), run: () => setPalette(">") },
  ];

  // ---------------------------------------------------------------- problems in the other open files

  // An edit in one file can cause or solve problems in another: open files are checked again once typing stops.
  const checked = useRef<unknown[]>([]);
  useEffect(() => {
    if (!local) return;
    const t = setTimeout(() => {
      const open = editors.snapshot().tabs.filter((x) => SERVED.test(x.path) && !x.binary).slice(0, 12);
      const docs = open.map((x) => editors.state(x.path)?.doc);
      if (docs.length === checked.current.length && docs.every((d, i) => d === checked.current[i])) return;
      checked.current = docs;
      for (const { path } of open) {
        const st = editors.state(path);
        const shown = Object.values(views).find((v) => v && v.state === st); // on screen: updated through its view
        if (!st || path === activeRef.current) continue; // the file being edited checks itself
        void findProblems(st, path, assist, service).then((list) => {
          const now = editors.state(path);
          if (!now || now.doc !== st.doc) return;
          const spec = setDiagnostics(now, list);
          if (shown && shown.state.doc === st.doc) shown.dispatch(spec);
          else editors.remember(path, now.update(spec).state);
          setCursor((c) => ({ ...c })); // the problems list reads the editors again
        });
      }
    }, RECHECK_MS);
    return () => { clearTimeout(t); };
  }, [local, editors, cursor, snap, views, assist, service]);

  // ---------------------------------------------------------------- debugging

  const storedPoints = useUserJson<Record<string, unknown>>(breakpointKey(wsId), NO_POINTS);
  const breakpoints = useMemo((): Breakpoints => Object.fromEntries(Object.entries(storedPoints).map(([path, list]) => [path, cleanPoints(list)])), [storedPoints]);
  const [editPoint, setEditPoint] = useState<string | null>(null); // "path:line" of the breakpoint whose details are open
  const [tasksTab, setTasksTab] = useState<TasksTab>("tasks");
  // The editors own the breakpoints (they move with the text); what they show is stored for next time.
  const pointsNow = useCallback(() => {
    const next = { ...breakpoints };
    for (const t of editors.snapshot().tabs) {
      const st = editors.state(t.path);
      if (!st || !CAN_DEBUG.test(t.path) || t.deleted) continue;
      const points = cleanPoints(breakpointsIn(st));
      if (points.length) next[t.path] = points;
      else delete next[t.path];
    }
    return next;
  }, [breakpoints, editors]);
  useEffect(() => {
    const next = pointsNow();
    if (JSON.stringify(next) !== JSON.stringify(storedPoints)) writeUser(breakpointKey(wsId), next);
  }, [snap, cursor, pointsNow, storedPoints, wsId]);
  /** Changes what a breakpoint does, or removes it (null), whether its file is open or not. */
  const changePoint = useCallback((path: string, line: number, info: PointInfo | null) => {
    const clean = info ? (JSON.parse(JSON.stringify({ ...cleanPoints([{ line, ...info }])[0], line: undefined })) as PointInfo) : null;
    const st = editors.state(path);
    if (!st) {
      const rest = (breakpoints[path] ?? []).filter((x) => x.line !== line);
      return writeUser(breakpointKey(wsId), { ...breakpoints, [path]: clean ? [...rest, { line, ...clean }].sort((a, b) => a.line - b.line) : rest });
    }
    const spec = { effects: putBreakpoint(st, line, clean) };
    const on = Object.values(views).filter((v) => v?.state.facet(filePath) === path);
    if (on.length) on.forEach((v) => v!.dispatch(spec));
    else editors.remember(path, st.update(spec).state);
    setCursor((c) => ({ ...c })); // stored by the effect above
  }, [editors, breakpoints, views, wsId]);
  const dbg = useDebugger(local?.client ?? null, local?.root ?? null, breakpoints, notify);
  const at = dbg.state?.status === "paused" ? dbg.state.frames[0] : undefined;
  const stoppedAt = at && !at.file.startsWith("node:") && !at.file.startsWith("..") ? `${at.line}:${at.file}` : null;
  const openRef = useRef(open);
  useEffect(() => { openRef.current = open; }, [open]);
  useEffect(() => {
    if (stoppedAt) openRef.current(stoppedAt.slice(stoppedAt.indexOf(":") + 1), Number.parseInt(stoppedAt, 10));
  }, [stoppedAt]);
  useEffect(() => {
    [snap.active, ...groups.splits.map((g) => g.active)].forEach((path, i) => {
      if (path && CAN_DEBUG.test(path)) views[i]?.dispatch({ effects: setStopped.of(stoppedAt && stoppedAt.endsWith(`:${path}`) ? Number.parseInt(stoppedAt, 10) : null) });
    });
  }, [stoppedAt, views, snap.active, groups]);
  const launchName = useUserString(`code:launch:${local?.root ?? ""}`); // a configuration in launch.json; none: the open file
  const stopSetting = useUserString("code:stop-on-error") ?? "uncaught";
  const stopOnError = stopSetting === "uncaught" || stopSetting === "all" ? stopSetting : undefined;
  const debugStart = () => {
    setLayout({ view: "tasks" });
    setTasksTab("debug");
    if (dbg.on) return void dbg.step("resume");
    void (async () => {
      await saveAll();
      if (!launchName || !local) return dbg.start(active, pointsNow(), { stopOnError });
      try {
        const file = await local.client.read(local.root, ".vscode/launch.json");
        const config = readLaunch(file.content ?? "").find((c) => c.name === launchName);
        if (!config) throw new Error(`"${launchName}" is no longer in launch.json. Choose another one.`);
        const { path, options } = resolveLaunch(config, { folder: folder?.path ?? "", file: active && !splitKey(active) ? active : null, line: cursor.line });
        await dbg.start(path, pointsNow(), { ...options, stopOnError });
      } catch (e) { notify((e as Error).message); }
    })();
  };
  const runTask = async (group: "build" | "test") => {
    if (!local) return;
    try {
      const f = await local.client.read(local.root, TASKS_FILE).catch(() => null);
      const file = f ? readTasks(f.content ?? "", OS) : null;
      const task = file && groupTask(file, group);
      if (!file || !task) {
        setLayout({ view: "tasks" });
        setTasksTab("tasks");
        return notify(`No default ${group} task. Mark one in ${TASKS_FILE}, or choose from the list.`);
      }
      const line = taskCommand(file, task.name, taskContext, askInput);
      if (line) runInTerminal(line);
    } catch (e) { notify((e as Error).message); }
  };
  const taskContext = { folder: folder?.path ?? "", file: active && !splitKey(active) ? active : null, line: cursor.line };
  const runInTerminal = (cmd: string) => { setLayout({ panel: true, panelTab: "terminal" }); p.onRunShell?.(cmd); };
  useEffect(() => { taskRef.current = runTask; });
  /** Opens a project file, making it first when it isn't there. */
  const openOrCreate = async (path: string, content: string) => {
    if (!local) return;
    try {
      const there = await local.client.read(local.root, path).then(() => true, () => false);
      if (!there) await backend.write(path, content, null); // refused if the file appeared meanwhile
      open(path);
    } catch (e) { notify((e as Error).message); }
  };
  const debugKeys: Record<string, () => void> = {
    F5: debugStart, "Shift+F5": () => void dbg.stop(), F9: () => view && active && CAN_DEBUG.test(active) && toggleBreakpoint(view),
    ...(dbg.on ? { F10: () => void dbg.step("stepOver"), F11: () => void dbg.step("stepInto"), "Shift+F11": () => void dbg.step("stepOut") } : {}),
  };

  // ---------------------------------------------------------------- run and go live

  const readForSearch = useCallback(async (path: string): Promise<string | null> => {
    const openState = editors.state(path);
    if (openState) return openState.doc.toString();
    try {
      const f = await backend.read(path);
      return f.binary ? null : f.content;
    } catch {
      return null;
    }
  }, [editors, backend]);

  const runner = useRunner();
  /** Browser sessions: every file as the editor has it, saved or not. */
  const filesNow = useCallback(() => {
    const out = { ...p.ws.files };
    for (const t of editors.snapshot().tabs) {
      const text = t.binary || t.deleted ? null : editors.text(t.path);
      if (text !== null) out[t.path] = text;
    }
    return out;
  }, [p.ws.files, editors]);
  const [nowFiles, setNowFiles] = useState(p.ws.files);
  useEffect(() => {
    if (local || !layout.preview) return;
    const t = setTimeout(() => setNowFiles((old) => { const next = filesNow(); return JSON.stringify(next) === JSON.stringify(old) ? old : next; }), 300); // the page follows your typing
    return () => { clearTimeout(t); };
  }, [local, layout.preview, filesNow, snap]);
  const [livePage, setLivePage] = useState<{ path: string; seq: number } | null>(null);
  const openPage = (path: string) => setLivePage((old) => ({ path, seq: (old?.seq ?? 0) + 1 }));
  const serving = dev.state?.state === "running" || dev.state?.state === "starting";
  const isLive = local ? serving : layout.preview && !!livePage;
  const showPage = async (page: string) => {
    openPage(local ? `/${page.split("/").map(encodeURIComponent).join("/")}` : page);
    setLayout({ preview: true });
    if (local && !serving) await dev.start("static");
  };
  /** Shows a page. A project with a dev server of its own (Vite, Next.js...) is shown through that. */
  const show = async (page: string | null) => {
    await saveAll();
    const own = local && dev.project?.suggested && !dev.project.staticSite && (dev.project.framework || !page);
    if (own) {
      openPage("/");
      setLayout({ preview: true });
      if (!serving) await dev.start();
    } else if (page) await showPage(page);
    else notify("Go Live shows a web page. Add an index.html file first (type ! in it and press Enter for a start).");
  };
  /** The page to show: the open one, the one that uses the open file, or index.html. */
  const findPage = async (): Promise<string | null> => {
    if (active && /\.html?$/i.test(active) && !splitKey(active)) return active;
    if (!local) return pageFor(active ?? "", filesNow());
    const { paths } = await local.client.files(local.root, "", 5000);
    return pageFor(active ?? "", Object.fromEntries(paths.map((x) => [x.path, ""])));
  };
  const goLive = async () => {
    try {
      if (isLive) {
        setLivePage(null);
        setLayout({ preview: false });
        if (local) await dev.stop();
        return;
      }
      await show(await findPage());
    } catch (e) { notify((e as Error).message); }
  };
  const canRun = !!active && !!activeTab && !activeTab.binary && !!runnerFor(active);
  const tools = useRef(new Set<string>()); // programs found on this computer
  const runFile = async (path = active ?? undefined) => {
    const how = path ? runnerFor(path) : null;
    if (!path || !how) return notify("This kind of file can't be run. Open a file with code, such as .py or .js.");
    const text = editors.text(path) ?? (await readForSearch(path)) ?? "";
    if (how.where === "page") return show(path);
    if (how.name === "JavaScript" && needsPage(text)) {
      const page = await findPage();
      if (page) return show(page);
    }
    const output = (files: Record<string, string>, note?: string) => {
      if (!how.where) return notify(`${how.name} needs a real folder with ${how.tool} installed (Sessions › Open Folder).`);
      setLayout({ panel: true, panelTab: "output" });
      runner.start(path, files, note);
    };
    const place = placeOf(path);
    if (!place || !local) return output(filesNow());
    try {
      if (dirty.has(path) && (await saveFile(path)) !== "saved") return notify("Save the file first.");
      if (!tools.current.has(how.tool)) {
        const found = await place.client.exec(place.at.root, `command -v ${how.tool}`, { timeoutMs: 10_000 });
        if (found.proc.status !== "done") {
          if (!how.where) return notify(`${how.tool} isn't installed on this computer, and ${how.name} can't run any other way.`);
          // Its neighbours, so imports work.
          const dir = place.at.path.includes("/") ? place.at.path.slice(0, place.at.path.lastIndexOf("/")) : "";
          const near = (await place.client.list(place.at.root, dir)).filter((x) => x.kind === "file" && x.size < 200_000 && !x.name.startsWith(".") && (runnerFor(x.name)?.name === how.name || /\.(h|hpp|txt|csv|json)$/i.test(x.name))).slice(0, 40);
          const texts = await Promise.all(near.map((x) => place.client.read(place.at.root, x.path).then((f) => [x.path, f.content ?? ""] as const, () => [x.path, ""] as const)));
          return output({ ...Object.fromEntries(texts), [path]: text }, `${how.tool} isn't installed on this computer, so this runs ${how.where === "browser" ? "in the browser" : "on a free service"}.`);
        }
        tools.current.add(how.tool);
      }
      const base = splitKey(path) ? extras.find((f) => f.rootId === place.at.root)?.path : folder?.path;
      runInTerminal(runCommand(`${base}/${place.at.path}`)!);
    } catch (e) { notify((e as Error).message); }
  };
  /** The agent wrote these files: they open as tabs, the last one in front. Deleted or refused ones are left out. */
  const openWritten = useCallback((paths: string[]) => {
    void (async () => {
      for (const path of paths.slice(0, -1)) if (!editors.tab(path) && (await backend.read(path).then(() => true, () => false))) await editors.open(path, undefined, true);
      const last = paths.at(-1);
      if (last) openRef.current(last);
    })();
  }, [editors, backend]);
  const runRef = useRef({ run: runFile, live: goLive });
  useEffect(() => { runRef.current = { run: runFile, live: goLive }; });

  // ---------------------------------------------------------------- marks beside changed lines

  const [bases, setBases] = useState<Record<string, string | null>>({}); // real folders: staged or committed text, per open file
  const shownPaths = [snap.active, ...groups.splits.map((g) => g.active)].filter((x): x is string => !!x);
  const shownKey = shownPaths.join("\n");
  useEffect(() => {
    if (!local || !git.status?.repo) return;
    let live = true;
    for (const path of shownKey.split("\n").filter(Boolean)) {
      if (splitKey(path)) continue; // added folders have their own repositories
      void local.client.gitShow(local.root, path, "index").then((text) => { if (live) setBases((b) => (b[path] === text ? b : { ...b, [path]: text })); }, () => {});
    }
    return () => { live = false; };
  }, [local, git.status, shownKey]);
  const { gitBase } = p;
  useEffect(() => {
    [snap.active, ...groups.splits.map((g) => g.active)].forEach((path, i) => {
      const v = views[i];
      const field = v?.state.field(changesField, false);
      if (!v || !path || !field) return;
      const base = gitBase ? gitBase(path) : (bases[path] ?? null);
      if (field.base !== base) v.dispatch({ effects: setBase.of(base) });
    });
  }, [views, snap, groups, bases, gitBase]);

  // ---------------------------------------------------------------- keyboard shortcuts

  const keysRef = useRef<(e: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    keysRef.current = (e: KeyboardEvent) => {
      if (!local && e.key === "F5" && !e.metaKey && !e.altKey) { // no debugger in a browser session: F5 runs
        e.preventDefault();
        return void runFile();
      }
      const debugKey = local && !e.metaKey && !e.ctrlKey && !e.altKey ? debugKeys[`${e.shiftKey ? "Shift+" : ""}${e.key}`] : undefined;
      if (debugKey) {
        e.preventDefault();
        return debugKey();
      }
      if ((e.target as Element | null)?.closest?.("[data-terminal]") && (e.metaKey || e.ctrlKey) && (e.key.toLowerCase() === "f" || e.key === "ArrowUp" || e.key === "ArrowDown")) return; // the terminal has its own find
      const hit = matcher.press(e);
      if (!hit) return;
      if (EDITOR_KEYS.has(hit) && !(e.target as Element | null)?.closest?.(".cm-editor")) return; // F2 in the Explorer renames the file
      e.preventDefault();
      e.stopPropagation();
      if (hit !== "pending") commands.find((c) => c.id === hit)?.run(); // "pending": the first half of a chord
    };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "F1") {
        e.preventDefault();
        setPalette(">");
        return;
      }
      keysRef.current(e);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // Folders that can't be watched: re-check open files every few seconds.
  useEffect(() => {
    if (!local) return;
    const t = setInterval(() => void editors.recheck(), 5000);
    return () => clearInterval(t);
  }, [local, editors]);

  const replaceAll = useCallback(async (changes: ReplaceChange[]) => {
    let saved = 0;
    const conflicts: string[] = [];
    const errors: string[] = [];
    for (const c of changes) {
      const wasOpen = !!editors.state(c.path);
      await editors.open(c.path);
      editors.setText(c.path, c.after);
      const res = await editors.save(c.path);
      if (res === "saved") {
        saved++;
        if (!wasOpen) editors.close(c.path, true);
      } else if (res === "conflict") {
        conflicts.push(displayPath(c.path));
      } else if (res === "error") {
        errors.push(displayPath(c.path));
      }
    }
    if (conflicts.length || errors.length) {
      notify(`Replaced in ${saved} file(s).${conflicts.length ? ` Conflicts in: ${conflicts.join(", ")}.` : ""}${errors.length ? ` Errors in: ${errors.join(", ")}.` : ""}`);
    } else {
      notify(`Replaced in ${saved} file${saved === 1 ? "" : "s"}.`);
    }
    return { saved, conflicts, errors };
  }, [editors]);

  const search: SearchFn = useCallback(async (pattern, { caseSensitive, include, exclude: mine }) => {
    const exclude = [mine, ...project.skipSearch].filter(Boolean).join(",");
    // Hits look like "path:line: text". Files in added folders are shown, and matched, as "folder/path".
    const covered = (hit: string) => inScope(displayPath(hit.slice(0, hit.search(/:\d+: /))), include, exclude);
    if (!local) {
      const re = new RegExp(pattern, caseSensitive ? "u" : "iu");
      const hits: string[] = [];
      for (const [path, saved] of Object.entries(p.ws.files).sort()) {
        if (!inScope(path, include, exclude)) continue;
        const text = editors.state(path)?.doc.toString() ?? saved; // unsaved edits count
        text.split("\n").forEach((line, i) => { if (hits.length < SEARCH_MAX && re.test(line)) hits.push(`${path}:${i + 1}: ${line.trim().slice(0, 200)}`); });
      }
      return { hits, truncated: hits.length >= SEARCH_MAX };
    }
    // The service looks everywhere (it knows the ignored folders); one plain folder is passed on so big projects stay quick.
    const one = include.trim().replace(/^\.?\/*|\/+$/g, "");
    const only = one && !/[*?,]/.test(one) ? one : "";
    const all = await Promise.all([{ rootId: local.root, name: null as string | null }, ...extras].map(async (f) => {
      const path = !only ? "" : f.name === null ? only : only === f.name ? "" : only.startsWith(`${f.name}/`) ? only.slice(f.name.length + 1) : null;
      if (path === null) return { hits: [], truncated: false };
      let r = await local.client.search(f.rootId, pattern, path, { caseSensitive, max: 1000 }).catch(() => ({ hits: [] as string[], truncated: false }));
      if (path && !r.hits.length) r = await local.client.search(f.rootId, pattern, "", { caseSensitive, max: 1000 }); // it was a file, not a folder
      return { hits: f.name === null ? r.hits : r.hits.map((h) => extraKey(f.name!, h)), truncated: r.truncated };
    }));
    const hits = all.flatMap((r) => r.hits).filter(covered);
    return { hits: hits.slice(0, SEARCH_MAX), truncated: hits.length > SEARCH_MAX || all.some((r) => r.truncated) };
  }, [local, extras, p.ws.files, editors, project]);

  // ---------------------------------------------------------------- render

  const savedText = active ? editors.savedText(active) : null;
  const enc = active ? editors.encodingOf(active) : undefined;
  const activeState = active ? editors.state(active) : undefined;
  const indent = activeState ? activeState.facet(indentUnit) : "  ";
  const errors = problems.filter((x) => x.severity === "error").length;
  const warnings = problems.length - errors;
  const title = local ? local.name : p.ws.title;

  const hasPreview = previewOpen && !!(local || p.preview);
  const fit = fitPanels(width, { side: layout.side, agent: layout.agentW, preview: layout.previewW }, { side: !!layout.view, agent: layout.agent, preview: hasPreview, zen: layout.zen });
  const { agentDocked } = fit;
  const agentVisible = agentDocked || sheet;
  const toggleAgent = () => (fit.agentFits ? setLayout({ agent: !layout.agent }) : setSheet((v) => !v));
  useEffect(() => {
    toggleAgentRef.current = toggleAgent;
  });
  const agentBody = (
    <>
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line px-3">
        <p className="flex-1 text-[11px] text-muted">DevSpace Agent</p>
        <button onClick={() => (agentDocked ? setLayout({ agent: false }) : setSheet(false))} aria-label="Close agent" title="Close" className="text-muted hover:text-fg"><Icon name="x" className="size-4" /></button>
      </div>
      {dirty.size > 0 && (
        <p className="flex items-center gap-2 border-b border-line bg-surface px-3 py-1.5 text-xs text-muted">
          <span className="min-w-0 flex-1">Unsaved: {[...dirty].map((x) => x.split("/").pop()).join(", ")}. The agent sees the saved versions.</span>
          <button onClick={() => void saveAll()} className="shrink-0 text-nv-text hover:underline">Save All</button>
        </p>
      )}
      {p.agent}
    </>
  );

  return (
    <div ref={rootRef} style={{ ...themeStyle(ideTheme), "--ed-font": settings.fontFamily, "--ed-font-size": `${settings.fontSize}px`, "--ed-line-height": String(settings.lineHeight) } as React.CSSProperties} className="ide-in relative flex min-h-0 flex-1 flex-col text-[13px]">
      <div className="flex min-h-0 flex-1">
        {/* Activity bar */}
        {!layout.zen && <nav aria-label="Views" className="flex w-12 shrink-0 flex-col items-center gap-1 border-r border-line bg-side py-1.5">
          {([["explorer", "file", `Explorer (${MOD}⇧E)`], ["search", "search", `Search (${MOD}⇧F)`], ["scm", "branch", "Source Control"], ...(local ? [["tasks", "terminal", "Tasks, Tests & Debug"] as const] : []), ["sessions", "list", "Sessions"]] as const).map(([v, icon, label]) => (
            <button key={v} onClick={() => showView(v)} aria-label={label} title={label} aria-pressed={layout.view === v} className={`relative grid size-11 place-items-center transition-colors ${layout.view === v ? "text-fg before:absolute before:inset-y-1.5 before:left-[-4px] before:w-0.5 before:bg-nv" : "text-faint hover:text-fg"}`}>
              <Icon name={icon} className="size-[22px]" />
              {v === "explorer" && dirty.size > 0 && <span className="absolute bottom-1.5 right-1.5 grid h-4 min-w-4 place-items-center rounded-full bg-nv px-1 text-[10px] font-bold text-on-nv">{dirty.size}</span>}
            </button>
          ))}
          <div className="flex-1" />
          <button onClick={toggleAgent} aria-label="Toggle agent" title={`Agent (${mac ? "⌃⌘I" : "Ctrl+Alt+I"})`} aria-pressed={agentDocked || sheet} className={`grid size-11 place-items-center ${agentDocked || sheet ? "text-nv-text" : "text-faint hover:text-fg"}`}><Icon name="chat" className="size-[22px]" /></button>
          <button onClick={() => setPalette(">")} aria-label="Command palette" title={`Command Palette (${MOD}⇧P)`} className="grid size-11 place-items-center text-faint hover:text-fg"><Icon name="sliders" className="size-[22px]" /></button>
        </nav>}

        {/* Side bar */}
        {layout.view && !layout.zen && (
          <>
            <aside aria-label="Side bar" style={{ width: fit.side }} className="flex min-h-0 shrink-0 flex-col bg-side">
              <p className="flex h-9 shrink-0 items-center px-3 text-[11px] text-muted">{{ explorer: "Explorer", search: "Search", scm: "Source Control", tasks: "Tasks & Debug", sessions: "Sessions" }[layout.view]}</p>
              {layout.view === "explorer" && (
                <>
                  <OpenEditors tabs={snap.tabs} active={active} onOpen={(x) => open(x)} onClose={closeTab} />
                  <div className={extraTrees.length ? "flex min-h-0 flex-1 flex-col overflow-y-auto" : "contents"}>
                  <FileTree stacked={extraTrees.length > 0} tree={tree} title={title} active={active} dirty={dirty} decor={decor} onOpen={open} onRenamed={renamed} onDeleted={(x) => editors.removed(x)} onNote={notify} onOpenSide={(x) => { void editors.open(x); setGroups((g) => split(g, x, "row")); }} />
                  {extraTrees.map(({ f, tree: t }) => {
                    const mine = (k: string | null) => (k && splitKey(k)?.name === f.name ? splitKey(k)!.rel : null);
                    return (
                      <FileTree
                        key={f.rootId}
                        tree={t}
                        title={f.name}
                        active={mine(active)}
                        dirty={new Set([...dirty].map(mine).filter((x): x is string => !!x))}
                        onOpen={(x) => open(extraKey(f.name, x))}
                        onRenamed={(a, b) => renamed(extraKey(f.name, a), extraKey(f.name, b))}
                        onDeleted={(x) => editors.removed(extraKey(f.name, x))}
                        onNote={notify}
                        onOpenSide={(x) => { void editors.open(extraKey(f.name, x)); setGroups((g) => split(g, extraKey(f.name, x), "row")); }}
                        onRemove={() => removeFromWorkspace(f.name)}
                        stacked
                      />
                    );
                  })}
                  </div>
                  <Outline state={activeState} head={view?.state.selection.main.head ?? 0} onGo={goToOffset} />
                  {local && git.status?.repo && <Timeline client={local.client} root={local.root} path={active && !splitKey(active) ? active : null} head={git.status.head} onCompare={setDiff} />}
                </>
              )}
              {layout.view === "search" && <SearchView search={search} readFile={readForSearch} onReplaceAll={replaceAll} focusSeq={searchSeq} onOpen={(x, line) => open(x, line)} />}
              {layout.view === "scm" && (local ? (
                <MultiSourceControl
                  client={local.client}
                  folders={[{ rootId: local.root, name: local.name, extraName: null }, ...extras.map((f) => ({ rootId: f.rootId, name: f.name, extraName: f.name }))]}
                  primaryGit={git}
                  onOpen={(x) => { setDiff(null); open(x); }}
                  onCompare={setDiff}
                  onNote={notify}
                />
              ) : p.git?.({ onCompare: setDiff, onOpen: (x) => { setDiff(null); open(x); } }))}
              {layout.view === "tasks" && local && (
                <TasksTests
                  tab={tasksTab}
                  onTab={setTasksTab}
                  client={local.client}
                  root={local.root}
                  folder={p.ws.local?.path ?? ""}
                  activeFile={active}
                  breakpoints={breakpoints}
                  dbg={dbg}
                  onDebug={debugStart}
                  editPoint={editPoint}
                  onEditPoint={setEditPoint}
                  onPoint={changePoint}
                  onLaunchFile={() => void openOrCreate(".vscode/launch.json", NEW_LAUNCH)}
                  context={taskContext}
                  onRunShell={runInTerminal}
                  onTasksFile={() => void openOrCreate(TASKS_FILE, NEW_TASKS)}
                  onOpen={jump}
                />
              )}
              {layout.view === "sessions" && <Sessions current={p.ws.id} guard={(then) => guard(snap.tabs.map((t) => t.path), then)} onOpenFolder={() => setFolderOpen(true)} />}
            </aside>
            <Splitter onDrag={(d) => setLayout({ side: clamp(fit.side + d, SIDE_MIN, 600) })} />
          </>
        )}

        {/* Editor group and panel */}
        <section className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex h-9 shrink-0 items-stretch border-b border-line bg-side">
          <div
            className="flex min-w-0 flex-1 items-stretch overflow-x-auto"
            role="tablist"
            aria-label="Open editors"
            onDragOver={(e) => { if (e.dataTransfer.types.includes("application/x-devspace-tab")) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; } }}
            onDrop={(e) => {
              const raw = e.dataTransfer.getData("application/x-devspace-tab");
              if (!raw) return;
              e.preventDefault();
              const { path, fromGroup } = JSON.parse(raw) as { path: string; fromGroup: number };
              if (fromGroup !== 0) {
                editors.activate(path);
                setGroups((g) => moveTab(reconcile(g, openPaths), fromGroup, 0, path));
              }
            }}
          >
            {snap.tabs.map((t) => (
              <div
                key={t.path}
                role="tab"
                aria-selected={t.path === snap.active}
                draggable
                onDragStart={(e) => { e.dataTransfer.setData("application/x-devspace-tab", JSON.stringify({ path: t.path, fromGroup: 0 })); e.dataTransfer.effectAllowed = "move"; }}
                onContextMenu={(e) => menu.open(e, tabMenu(t.path))}
                onMouseDown={(e) => { if (e.button === 1) { e.preventDefault(); closeTab(t.path); } }}
                className={`group flex shrink-0 items-center gap-1.5 border-r border-line pl-3 pr-1 ${t.path === snap.active ? `bg-bg text-fg ${groups.focus === 0 ? "shadow-[inset_0_1px_0_var(--nv)]" : ""}` : "text-muted hover:text-fg"}`}
              >
                <button onClick={() => { editors.activate(t.path); setGroups((g) => focus(g, 0)); }} title={t.path} className={`flex items-center gap-1.5 ${t.deleted ? "line-through" : ""} ${t.conflict ? "text-warn" : ""}`}>
                  <FileIcon path={t.path} className="min-w-3" />
                  {t.path.split("/").pop()}
                  {t.conflict && <span title="Changed on disk"><Icon name="warning" className="size-3.5" /></span>}
                </button>
                <button onClick={() => (t.pinned ? editors.pin(t.path, false) : guard([t.path], () => editors.close(t.path, true)))} aria-label={t.pinned ? `Unpin ${t.path}` : `Close ${t.path}`} title={t.pinned ? "Unpin" : `Close (${mac ? "⌃W" : "Alt+W"})`} className="grid size-5 place-items-center rounded hover:bg-surface-2">
                  {t.pinned && !t.dirty ? <Icon name="pin" className="size-3.5" /> : t.dirty ? <><span className="size-2 rounded-full bg-fg group-hover:hidden" /><Icon name="x" className="hidden size-3.5 group-hover:block" /></> : <Icon name="x" className={`size-3.5 ${t.path === snap.active ? "" : "opacity-0 group-hover:opacity-100"}`} />}
                </button>
              </div>
            ))}
          </div>
          <div role="toolbar" aria-label="Run" className="flex shrink-0 items-center gap-1 border-l border-line px-1.5 text-xs">
            {runner.busy ? (
              <button onClick={runner.stop} title="Stop the program" className="flex h-7 items-center gap-1.5 rounded-md border border-line px-2.5 text-danger hover:border-danger"><Icon name="stop" className="size-3.5" />Stop</button>
            ) : (
              <button onClick={() => void runFile()} disabled={!canRun} title={canRun ? `Run ${active!.split("/").pop()} (${keyOf("run") ?? ""})` : "Open a file with code to run it"} className="flex h-7 items-center gap-1.5 rounded-md bg-nv px-2.5 font-medium text-on-nv hover:bg-nv-hover disabled:opacity-40"><Icon name="play" className="size-3.5" />Run</button>
            )}
            <button onClick={() => void goLive()} aria-pressed={isLive} title={isLive ? "Stop showing the page" : "Show the page and refresh it as you work"} className={`flex h-7 items-center gap-1.5 rounded-md px-2 ${isLive ? "text-nv-text" : "text-muted hover:text-fg"}`}><Icon name="live" className="size-4" />{isLive ? "Live" : "Go Live"}</button>
            <button onClick={() => void format()} disabled={!active} aria-label="Format the file" title={`Format the file: spaces, indentation and line breaks (${keyOf("format") ?? ""})`} className="grid size-7 place-items-center rounded-md text-muted hover:text-fg disabled:opacity-40"><Icon name="tidy" className="size-4" /></button>
            <button onClick={() => setLayout({ preview: !previewOpen })} aria-pressed={previewOpen} aria-label="Preview beside the editor" title="Preview beside the editor" className={`grid size-7 place-items-center rounded-md ${previewOpen ? "text-nv-text" : "text-muted hover:text-fg"}`}><Icon name="eye" className="size-4" /></button>
          </div>
          </div>
          {activeTab && (
            <div className="relative flex h-6 shrink-0 items-center gap-1 px-3 text-xs text-muted">
              {displayPath(activeTab.path).split("/").map((seg, i, all) => (
                <span key={i} className="flex items-center gap-1">{i > 0 && <Icon name="chevronRight" className="size-3" />}<span className={i === all.length - 1 ? "text-fg" : ""}>{seg}</span></span>
              ))}
              {/* The class, method or function around the cursor; click to go to it. */}
              {crumbs.map((c) => (
                <span key={c.from} className="flex items-center gap-1">
                  <Icon name="chevronRight" className="size-3" />
                  <button onClick={() => { if (view) { view.dispatch({ selection: { anchor: c.from }, scrollIntoView: true }); view.focus(); } }} title={`Go to ${c.kind} ${c.name}`} className="rounded px-0.5 hover:bg-surface hover:text-fg">
                    <span className="mr-1 text-[10px] text-nv-text">{c.kind === "class" ? "C" : c.kind === "method" ? "M" : "ƒ"}</span>{c.name}
                  </button>
                </span>
              ))}
              <div className="flex-1" />
              {HAS_PREVIEW.test(activeTab.path) && (
                <button onClick={() => togglePreview(groups.focus, activeTab.path)} aria-pressed={previewing.has(`${groups.focus}:${activeTab.path}`)} className="rounded px-1.5 text-muted hover:bg-surface hover:text-fg">{previewing.has(`${groups.focus}:${activeTab.path}`) ? "Edit" : "Preview"}</button>
              )}
              {!activeTab.binary && (
                <button onClick={() => setAiMenu((v) => !v)} aria-expanded={aiMenu} title="AI help for the selection (or the function at the cursor)" className="flex items-center gap-1 rounded px-1.5 text-nv-text hover:bg-surface">
                  <Icon name="layers" className="size-3.5" /> AI
                </button>
              )}
              {aiMenu && (
                <div className="absolute right-2 top-6 z-30 w-56 rounded border border-line bg-surface py-1 shadow-lg" onMouseLeave={() => setAiMenu(false)}>
                  {(["fix", "improve", "optimize", "simplify", "document"] as const).map((k) => (
                    <button key={k} onClick={() => improve(k)} className="block w-full px-3 py-1 text-left text-fg hover:bg-surface-2">{IMPROVE[k].label}{k === "optimize" ? " for performance" : ""}</button>
                  ))}
                  <p className="border-t border-line px-3 pt-1 text-[11px] text-faint">{model ? `Model: ${model.label}` : "No model connected"}</p>
                </div>
              )}
            </div>
          )}
          {local && activeTab?.path.endsWith(".code-workspace") && !splitKey(activeTab.path) && (
            <Banner tone="warn">
              <span className="min-w-0 flex-1">This file lists the folders of a workspace.</span>
              <button onClick={() => void openWorkspaceFile(activeTab.path)} className="rounded bg-nv px-2 py-0.5 text-on-nv">Open its folders</button>
            </Banner>
          )}
          {activeTab?.conflict && (
            <Banner tone="warn">
              <span className="min-w-0 flex-1">{activeTab.path} changed on disk (by the agent or another program) while you had unsaved changes.</span>
              <button onClick={() => setCompare(compare ? null : activeTab.path)} className="rounded border border-line px-2 py-0.5 hover:border-nv">{compare ? "Hide" : "Compare"}</button>
              <button onClick={() => { setCompare(null); void editors.reload(activeTab.path); }} className="rounded border border-line px-2 py-0.5 hover:border-nv">Use the disk version</button>
              <button onClick={() => { setCompare(null); void editors.overwrite(activeTab.path); }} className="rounded bg-nv px-2 py-0.5 text-on-nv">Keep mine</button>
            </Banner>
          )}
          {activeTab?.conflict && compare === activeTab.path && <CompareView backend={backend} path={activeTab.path} mine={editors.state(activeTab.path)?.doc.toString() ?? ""} />}
          {activeTab?.deleted && !activeTab.conflict && <Banner tone="warn"><span>{activeTab.path} was deleted on disk. Save ({MOD}S) to create it again, or close the tab.</span></Banner>}
          {activeTab?.error && <Banner tone="error"><span>{activeTab.error}</span></Banner>}
          {activeTab && !activeTab.binary && showMerge && (() => {
            const docText = editors.state(activeTab.path)?.doc.toString() ?? "";
            if (!parseConflicts(docText).length) return null;
            return <MergeEditor text={docText} onResolve={(nextText) => editors.setText(activeTab.path, nextText)} onClose={() => setShowMerge(false)} />;
          })()}
          {blameLines && (
            <div className="max-h-40 overflow-y-auto border-b border-line bg-surface px-3 py-1.5 text-xs">
              <div className="mb-1 flex items-center justify-between">
                <span className="font-medium text-fg">Git Blame ({blameLines.length} lines)</span>
                <button onClick={() => setBlameLines(null)} className="text-muted hover:text-fg">Close</button>
              </div>
              {blameLines.slice(0, 100).map((b) => (
                <button key={b.line} onClick={() => view && revealLine(view, b.line)} className="flex w-full gap-2 rounded px-1 py-0.5 text-left font-mono hover:bg-surface-2">
                  <span className="w-8 shrink-0 text-faint">{b.line}</span>
                  <span className="w-16 shrink-0 text-nv-text">{b.commit}</span>
                  <span className="w-28 shrink-0 truncate text-fg">{b.author}</span>
                  <span className="truncate text-muted">{b.summary}</span>
                </button>
              ))}
            </div>
          )}

          <div className={`flex min-h-0 flex-1 ${fit.previewBelow ? "flex-col" : ""}`}>
            <div ref={groupsBoxRef} className={`flex min-h-0 min-w-0 flex-1 ${groups.dir === "row" ? "flex-row" : "flex-col"}`}>
            {(() => {
              const total = 1 + groups.splits.length;
              const flexOf = (idx: number) => (splitSizes.length === total ? splitSizes[idx] : 1);
              const resizePair = (leftIdx: number, deltaPx: number) => {
                const el = groupsBoxRef.current;
                const span = el ? (groups.dir === "row" ? el.clientWidth : el.clientHeight) : 800;
                const base = splitSizes.length === total ? [...splitSizes] : Array.from({ length: total }, () => 1);
                const sum = base.reduce((a, b) => a + b, 0);
                const d = (deltaPx / Math.max(span, 200)) * sum;
                const minRatio = 0.15 * (sum / total);
                const a = base[leftIdx] + d;
                const b = base[leftIdx + 1] - d;
                if (a >= minRatio && b >= minRatio) {
                  base[leftIdx] = a;
                  base[leftIdx + 1] = b;
                  setSplitSizes(base);
                }
              };
              const v0 = views[0] ?? null;
              return (
                <>
                  <div
                    style={hasSplits ? { flexGrow: flexOf(0), flexBasis: 0 } : undefined}
                    onContextMenu={(e) => { if (firstTab && !firstTab.binary) { if (groups.focus !== 0) setGroups((g) => focus(g, 0)); menu.open(e, gutterMenu(e, views[0] ?? null, snap.active) ?? editorMenu()); } }}
                    className={`relative flex min-h-0 min-w-0 flex-1 flex-col ${hasSplits && groups.focus === 0 ? "ring-1 ring-inset ring-nv/30" : ""}`}
                  >
                    <EditorPane minimap={!!layout.minimap} editors={editors} sink={sink} snapshot={snap} onCursor={groups.focus === 0 ? setCursor : noop} onView={(v) => setGroupView(0, v)} settings={settings} active={snap.active} focused={groups.focus === 0} onFocus={() => { if (groups.focus !== 0) setGroups((g) => focus(g, 0)); }} />
                    {diff && <DiffPane key={`${diff.path} ${diff.note}`} compare={diff} onOpen={() => { setDiff(null); open(diff.path); }} onClose={() => setDiff(null)} />}
                    {find && groups.focus === 0 && v0 && firstTab && !firstTab.binary && <FindWidget key={find.seq} view={v0} replaceOpen={find.replace} active={snap.active} onClose={() => setFind(null)} />}
                    {firstTab && <FileLooks path={firstTab.path} binary={firstTab.binary} editors={editors} snapshot={snap} id={`0:${firstTab.path}`} previewing={previewing} load={loadMedia} onOpen={open} />}
                    {firstTab?.loading && <Overlay>Opening…</Overlay>}
                    {review && <AiReview review={review} onAccept={acceptReview} onDiscard={() => { reviewCtrl.current?.abort(); setReview(null); }} onStop={() => reviewCtrl.current?.abort()} />}
                    {peek && <Peek key={peek.seq} request={peek} read={readForSearch} onOpen={(x) => { setPeek(null); jump(x.path, x.line, x.col); }} onClose={() => { setPeek(null); view?.focus(); }} />}
                    <LiveWriter live={p.live} busy={p.agentBusy} pending={p.pending} read={readForSearch} onOpen={openWritten} onDecide={p.onDecide} onDirect={p.onDirect} />
                    {!firstTab && <Welcome title={title} onOpen={() => { void loadFiles(); setPalette(""); }} onPalette={() => setPalette(">")} />}
                  </div>
                  {groups.splits.map((sp, sIdx) => {
                    const gIdx = sIdx + 1;
                    const gTab = snap.tabs.find((t) => t.path === sp.active) ?? null;
                    const gv = views[gIdx] ?? null;
                    return (
                      <div key={gIdx} className="contents">
                        <Splitter vertical={groups.dir === "column"} onDrag={(d) => resizePair(gIdx - 1, d)} />
                        <div
                          style={{ flexGrow: flexOf(gIdx), flexBasis: 0 }}
                          onContextMenu={(e) => { if (gTab && !gTab.binary) { if (groups.focus !== gIdx) setGroups((g) => focus(reconcile(g, openPaths), gIdx)); menu.open(e, gutterMenu(e, gv, sp.active) ?? editorMenu()); } }}
                          className={`relative flex min-h-0 min-w-0 flex-1 flex-col ${groups.focus === gIdx ? "ring-1 ring-inset ring-nv/30" : ""}`}
                        >
                          <div
                            className="flex h-8 shrink-0 items-stretch overflow-x-auto border-b border-line bg-side"
                            role="tablist"
                            aria-label={`Editor group ${gIdx + 1}`}
                            onDragOver={(e) => { if (e.dataTransfer.types.includes("application/x-devspace-tab")) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; } }}
                            onDrop={(e) => {
                              const raw = e.dataTransfer.getData("application/x-devspace-tab");
                              if (!raw) return;
                              e.preventDefault();
                              const { path, fromGroup } = JSON.parse(raw) as { path: string; fromGroup: number };
                              if (fromGroup !== gIdx) setGroups((g) => moveTab(reconcile(g, openPaths), fromGroup, gIdx, path));
                            }}
                          >
                            {sp.tabs.map((path) => {
                              const t = snap.tabs.find((x) => x.path === path);
                              return (
                                <div
                                  key={path}
                                  role="tab"
                                  aria-selected={path === sp.active}
                                  draggable
                                  onDragStart={(e) => { e.dataTransfer.setData("application/x-devspace-tab", JSON.stringify({ path, fromGroup: gIdx })); e.dataTransfer.effectAllowed = "move"; }}
                                  className={`group flex shrink-0 items-center gap-1.5 border-r border-line pl-3 pr-1 ${path === sp.active ? `bg-bg text-fg ${groups.focus === gIdx ? "shadow-[inset_0_1px_0_var(--nv)]" : ""}` : "text-muted hover:text-fg"}`}
                                >
                                  <button onClick={() => setGroups((g) => activateInGroup(reconcile(g, openPaths), gIdx, path))} title={displayPath(path)}>{path.split("/").pop()}</button>
                                  {t?.dirty && <span title="Unsaved" className="size-2 shrink-0 rounded-full bg-fg" />}
                                  <button onClick={() => setGroups((g) => closeInGroup(reconcile(g, openPaths), gIdx, path))} aria-label={`Close ${path} in group ${gIdx + 1}`} className="grid size-5 place-items-center rounded hover:bg-surface-2"><Icon name="x" className="size-3.5" /></button>
                                </div>
                              );
                            })}
                            <div className="flex-1" />
                            <button onClick={() => setGroups((g) => closeGroup(g, gIdx))} aria-label={`Close editor group ${gIdx + 1}`} title="Close Editor Group" className="grid w-8 shrink-0 place-items-center text-muted hover:text-fg"><Icon name="x" className="size-3.5" /></button>
                          </div>
                          <EditorPane minimap={!!layout.minimap} editors={editors} sink={sink} snapshot={snap} onCursor={groups.focus === gIdx ? setCursor : noop} onView={(v) => setGroupView(gIdx, v)} settings={settings} active={sp.active} focused={groups.focus === gIdx} onFocus={() => { if (groups.focus !== gIdx) setGroups((g) => focus(reconcile(g, openPaths), gIdx)); }} />
                          {find && groups.focus === gIdx && gv && gTab && !gTab.binary && <FindWidget key={find.seq} view={gv} replaceOpen={find.replace} active={sp.active} onClose={() => setFind(null)} />}
                          {gTab && <FileLooks path={gTab.path} binary={gTab.binary} editors={editors} snapshot={snap} id={`${gIdx}:${gTab.path}`} previewing={previewing} load={loadMedia} onOpen={open} />}
                        </div>
                      </div>
                    );
                  })}
                </>
              );
            })()}
            </div>
            {hasPreview && !fit.previewBelow && <Splitter onDrag={(d) => setLayout({ previewW: clamp(fit.preview - d, PREVIEW_MIN, 1600) })} />}
            {hasPreview && (
              <div style={fit.previewBelow ? undefined : { width: fit.preview }} className={`flex min-h-0 min-w-0 flex-col ${fit.previewBelow ? "flex-1 border-t border-line" : "shrink-0"}`}>
                {local ? <LivePreview client={local.client} root={local.root} dev={dev} page={livePage} onShowTerminal={() => setLayout({ panel: true, panelTab: "terminal" })} /> : p.preview?.(nowFiles, livePage?.path && p.ws.files[livePage.path] !== undefined ? livePage.path : "index.html")}
              </div>
            )}
          </div>

          {layout.panel && !layout.zen && (
            <>
              <Splitter vertical onDrag={(d) => setLayout({ panelH: clamp(layout.panelH - d, 100, 700) })} />
              <div style={{ height: layout.panelH }} className="flex shrink-0 flex-col border-t border-line">
                <div className="flex h-8 shrink-0 items-center gap-4 px-3 text-[11px]">
                  {(local ? (["problems", "output", "terminal", "changes", "activity"] as const) : (["problems", "output", "terminal", "changes"] as const)).map((t) => (
                    <button key={t} onClick={() => setLayout({ panelTab: t })} className={`flex h-full items-center gap-1.5 border-b ${layout.panelTab === t ? "border-nv text-fg" : "border-transparent text-muted hover:text-fg"}`}>
                      <span className="capitalize">{t}</span>
                      {t === "problems" && problems.length > 0 && <span className="rounded-full bg-surface-2 px-1.5">{problems.length}</span>}
                      {t === "changes" && p.changesCount > 0 && <span className="rounded-full bg-nv px-1.5 text-on-nv">{p.changesCount}</span>}
                    </button>
                  ))}
                  <div className="flex-1" />
                  <button onClick={() => setLayout({ panel: false })} aria-label="Close panel" title={`Close Panel (${MOD}J)`} className="text-muted hover:text-fg"><Icon name="x" className="size-4" /></button>
                </div>
                <div className="flex min-h-0 flex-1 flex-col">
                  {layout.panelTab === "output" && (
                    <OutputPanel
                      run={runner.run}
                      onAgain={() => void runFile(runner.run?.path)}
                      onStop={runner.stop}
                      onSend={runner.send}
                      onAgree={runner.agree}
                      onOpen={jump}
                      onExplain={p.onAskAi ? (text) => p.onAskAi!(`I ran ${runner.run?.path} and got this. Explain it simply and fix it:\n\n\`\`\`\n${text}\n\`\`\``) : null}
                    />
                  )}
                  {layout.panelTab === "terminal" && p.browserTerminal}
                  {layout.panelTab === "changes" && p.changes}
                  {layout.panelTab === "activity" && local && <ActivityLog client={local.client} root={local.root} />}
                  {layout.panelTab === "problems" && (
                    <ul className="min-h-0 flex-1 overflow-y-auto py-1">
                      {problems.length === 0 && <li className="px-3 text-muted">No problems have been detected in the open files.</li>}
                      {problems.map((x, i) => (
                        <li key={i} className="flex items-center gap-2 px-3 py-0.5 hover:bg-surface">
                          <button onClick={() => open(x.path, x.line)} className="flex min-w-0 flex-1 items-center gap-2 text-left">
                            <span className={x.severity === "error" ? "text-danger" : "text-warn"}><Icon name={x.severity === "error" ? "error" : "warning"} className="size-3.5" /></span>
                            <span className="truncate">{x.message}</span>
                            <span className="shrink-0 text-xs text-faint">{displayPath(x.path)} [Ln {x.line}]</span>
                          </button>
                          {p.onAskAi && (
                            <button
                              onClick={() => {
                                const doc = editors.state(x.path)?.doc;
                                const snippet = doc ? doc.sliceString(doc.line(Math.max(1, x.line - 2)).from, doc.line(Math.min(doc.lines, x.line + 2)).to) : "";
                                p.onAskAi!(`Explain this ${x.severity} in ${displayPath(x.path)} line ${x.line}: "${x.message}"\n\n\`\`\`\n${snippet}\n\`\`\``);
                              }}
                              className="shrink-0 rounded border border-line px-1.5 py-0.5 text-[11px] text-muted hover:border-nv hover:text-fg"
                            >
                              Explain
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </>
          )}
        </section>

        {/* Agent: docked beside the editor when it fits, otherwise a sheet over it */}
        {agentDocked && (
          <>
            <Splitter onDrag={(d) => setLayout({ agentW: clamp(fit.agent - d, AGENT_MIN, 760) })} />
            <aside aria-label="Agent" style={{ width: fit.agent }} className="flex min-h-0 shrink-0 flex-col border-l border-line">{agentBody}</aside>
          </>
        )}
        {menu.element}
        {prefs && <IdePrefs page={prefs} onPage={setPrefs} onClose={() => setPrefs(null)} settings={mySettings} project={project.editor} mine={myKeys} commands={commands} mac={mac} />}
        {!agentDocked && sheet && (
          <aside aria-label="Agent" className="panel-in absolute bottom-6 right-0 top-0 z-30 flex w-[min(420px,92%)] flex-col border-l border-line bg-bg shadow-2xl shadow-black/40">{agentBody}</aside>
        )}
      </div>

      {/* Status bar */}
      {layout.zen && <button onClick={() => setLayout({ zen: false })} className="absolute right-3 top-2 z-20 rounded-md border border-line bg-surface px-2 py-1 text-xs text-muted opacity-0 transition-opacity hover:text-fg hover:opacity-100 focus-visible:opacity-100">Exit Zen Mode</button>}
      {!layout.zen && <footer className="flex h-6 shrink-0 items-center gap-3 border-t border-line bg-side px-2 text-xs text-muted">
        <span className="flex items-center gap-1" title={local ? p.ws.local?.path : "Files live in this browser"}><Icon name={local ? "folder" : "layers"} className="size-3.5" />{local ? local.name : "Browser session"}</span>
        <button onClick={() => openPanel("problems")} className="flex items-center gap-2 hover:text-fg" title="Problems">
          <span className="flex items-center gap-1"><Icon name="error" className="size-3.5" />{errors}</span><span className="flex items-center gap-1"><Icon name="warning" className="size-3.5" />{warnings}</span>
        </button>
        {git.status?.repo && (
          <button onClick={() => setLayout({ view: "scm" })} className="flex items-center gap-1 hover:text-fg" title="Source Control">
            <Icon name="branch" className="size-3.5" />{git.status.branch ?? "detached"}{git.status.files.length ? "*" : ""}
            {(git.status.ahead > 0 || git.status.behind > 0) && <span>↑{git.status.ahead} ↓{git.status.behind}</span>}
          </button>
        )}
        {dev.state && dev.state.state !== "idle" && (
          <button onClick={() => setLayout({ preview: true })} className={`flex items-center gap-1 hover:text-fg ${dev.state.state === "failed" ? "text-danger" : ""}`} title={dev.state.command ?? ""}>
            <span className={`size-1.5 rounded-full ${dev.state.state === "running" ? "bg-nv" : dev.state.state === "starting" ? "breathe bg-nv" : "bg-faint"}`} />
            {dev.state.state === "running" && dev.state.url ? dev.state.url.replace(/^http:\/\//, "").replace(/\/$/, "") : dev.state.state === "starting" ? "Starting dev server" : dev.state.state === "failed" ? "Dev server failed" : "Dev server stopped"}
          </button>
        )}
        {p.agentBusy && <span className="flex items-center gap-1 text-nv-text"><span className="breathe size-1.5 rounded-full bg-nv" />Agent working</span>}
        <div className="flex-1" />
        {activeTab && !activeTab.binary && (
          <>
            <button onClick={() => setPalette(":")} className="hover:text-fg">Ln {cursor.line}, Col {cursor.col}{cursor.selected ? ` (${cursor.selected} selected)` : ""}</button>
            <span>{indent === "\t" ? "Tab Size: 4" : `Spaces: ${indent.length}`}</span>
            <span>{enc?.encoding === "utf16le" ? "UTF-16 LE" : enc?.encoding === "utf16be" ? "UTF-16 BE" : enc?.encoding === "latin1" ? "ISO 8859-1" : "UTF-8"}{enc?.bom ? " with BOM" : ""}</span>
            <span>{savedText !== null ? detectEol(savedText) : "LF"}</span>
            <span>{languageName(activeTab.path, activeTab.language)}</span>
          </>
        )}
        {corrected && <span className="text-nv-text" title="Autocorrect (undo with Ctrl/Cmd+Z)">Corrected {corrected}</span>}
        <button onClick={() => setLayout({ aiInline: !layout.aiInline })} title={model && p.assistDown ? `${model.label}: ${p.assistDown}` : model ? `Inline suggestions with ${model.label}. Tab accepts, Esc dismisses, ${mac ? "⌥" : "Alt+"}\\ asks now.` : "Connect a model in Settings for AI suggestions"} className={`hover:text-fg ${model && layout.aiInline && !p.assistDown ? "text-nv-text" : ""}`}>
          AI: {!model ? "no model" : !layout.aiInline ? "off" : p.assistDown ? "unavailable" : model.label}
        </button>
        <button onClick={() => setLayout({ autoSave: !layout.autoSave })} title="File: Toggle Auto Save" className="hover:text-fg">Auto Save: {layout.autoSave ? "On" : "Off"}</button>
        <button onClick={leave} title="Leave the IDE layout" className="flex items-center gap-1 hover:text-fg"><Icon name="ide" className="size-3.5" /></button>
      </footer>}

      {(notice || (p.message && !agentVisible)) && (
        <div role="status" style={{ right: fit.agent + 12 }} className="popover raised absolute bottom-8 z-40 flex max-w-sm items-start gap-3 rounded-xl border border-line px-3.5 py-2.5 text-[13px] shadow-pop">
          <span className="min-w-0 flex-1 break-words">{notice ?? p.message}</span>
          {notice
            ? <button onClick={() => notify(null)} aria-label="Dismiss" className="mt-0.5 text-faint hover:text-fg"><Icon name="x" className="size-3.5" /></button>
            : <button onClick={toggleAgent} className="shrink-0 font-medium text-nv-text hover:underline">Show agent</button>}
        </div>
      )}
      {palette !== null && (
        <Palette
          key={palette} // a command that opens another kind of list starts it fresh
          initial={palette}
          files={files}
          recent={recent}
          commands={commands}
          shortcutOf={shortcutOf}
          symbols={symbolsOfFile}
          findSymbols={findSymbols}
          onPlace={jump}
          onFiles={loadFiles}
          onSymbol={goToOffset}
          lines={cursor.lines}
          onOpen={(x) => open(x)}
          onGoto={(line, col) => { if (view) revealLine(view, line, col); }}
          onClose={() => { setPalette(null); view?.focus(); }}
        />
      )}
      {closing && (
        <UnsavedDialog
          paths={closing.paths}
          onCancel={() => setClosing(null)}
          onDiscard={() => { const then = closing.then; setClosing(null); closing.paths.forEach((x) => editors.close(x, true)); then?.(); }}
          onSave={async () => {
            const failed: string[] = [];
            for (const x of closing.paths) if ((await editors.save(x)) !== "saved") failed.push(x);
            const then = closing.then;
            setClosing(null);
            if (failed.length) notify(`Not saved: ${failed.join(", ")}. Nothing was closed.`);
            else then?.();
          }}
        />
      )}
      {folderOpen && <OpenFolder onClose={() => setFolderOpen(false)} onNote={notify} />}
      {addFolder && <OpenFolder onClose={() => setAddFolder(false)} onNote={notify} onPick={addToWorkspace} />}
    </div>
  );

}
