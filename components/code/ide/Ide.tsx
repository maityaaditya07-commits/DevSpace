"use client";
import type { EditorState } from "@codemirror/state";
import { indentUnit } from "@codemirror/language";
import { forEachDiagnostic } from "@codemirror/lint";
import type { EditorView } from "@codemirror/view";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useBareLayout, useShell } from "@/components/AppShell";
import { Icon } from "@/components/Icons";
import { syntaxTree } from "@codemirror/language";
import type { SyntaxNode } from "@lezer/common";
import { IMPROVE, mayAssist, rewritePrompt, type ImproveKind } from "@/lib/code/assist";
import { createSink, editorAdapter, type Sink } from "@/lib/code/cm";
import { createAssist, suggestNow } from "@/lib/code/ghost";
import type { ApiMsg } from "@/lib/stream";
import { Editors, localBackend, memoryBackend } from "@/lib/code/editors";
import { detectEol, detectLanguage, formatBuiltIn, LANGUAGE_LABEL } from "@/lib/code/text";
import { localTree, memoryTree } from "@/lib/code/tree";
import type { LocalClient } from "@/lib/local/client";
import { setUserString, useUserJson, useUserString } from "@/lib/store";
import { formatKeys, KeyMatcher, resolveBindings, type Bindings } from "@/lib/code/keybindings";
import { setEditorSettings, useEditorSettings } from "@/lib/code/editor-settings";
import IdePrefs, { type PrefsPage } from "./IdePrefs";
import { useUserCommands } from "@/lib/code/commands";
import { useExtensions } from "@/lib/code/extensions";
import MergeEditor, { parseConflicts } from "./MergeEditor";
import TasksTests from "./TasksTests";
import { displayPath, extraKey, extraName, multiBackend, recordRecent, splitKey, useRecent, type Recent } from "@/lib/code/folders";
import { resolveRecent } from "@/lib/code/recent-open";
import { openRootSession } from "../OpenFolder";
import { updateWorkspace, useWorkspaces } from "@/lib/workspace";
import type { RootInfo } from "@/local/protocol";
import { useContextMenu, type MenuItem } from "./ContextMenu";
import { symbolPath } from "@/lib/code/symbols";
import { activateInGroup, closeGroup, closeInGroup, focus, focusedPath, moveTab, NO_SPLIT, openInFocused, reconcile, split, splitNew, type Groups } from "@/lib/code/groups";
import type { Workspace } from "@/lib/workspace";
import OpenFolder from "../OpenFolder";
import EditorPane, { FindWidget, revealLine, type Cursor, type FindRequest } from "./EditorPane";
import FileTree from "./FileTree";
import Palette, { type Command } from "./Palette";
import { ActivityLog, Banner, clamp, CompareView, GitDiff, OpenEditors, Overlay, Sessions, Splitter, UnsavedDialog, Welcome } from "./parts";
import AiReview, { type ReviewState } from "./AiReview";
import LivePreview, { useDevServer } from "./LivePreview";
import SearchView, { type ReplaceChange, type SearchFn } from "./SearchView";
import { decorations, MultiSourceControl, useGitStatus } from "./SourceControl";
import { joinChunk } from "@/lib/restart";

type View = "explorer" | "search" | "scm" | "tasks" | "sessions";
type PanelTab = "problems" | "terminal" | "changes" | "activity";
type Layout = { view: View | null; side: number; agent: boolean; agentW: number; panel: boolean; panelTab: PanelTab; panelH: number; autoSave: boolean; preview: boolean; aiInline: boolean; aiAutocorrect: boolean; zen: boolean; minimap?: boolean };
const ACTIVITY_W = 48; // the activity bar
const EDITOR_MIN = 360; // the editor never gets narrower than this
const SIDE_MIN = 170;
const AGENT_MIN = 280;
const NO_KEYS: Bindings = {};
const noop = () => {};
const DEFAULT_LAYOUT: Layout = { view: "explorer", side: 250, agent: true, agentW: 400, panel: true, panelTab: "terminal", panelH: 220, autoSave: false, preview: false, aiInline: true, aiAutocorrect: true, zen: false };

/** The model for editor help (suggestions, fixes, improvements). null when none is connected. */
export type AssistModel = { label: string; stream: (messages: ApiMsg[], signal: AbortSignal) => AsyncIterable<string>; choices: { id: string; label: string; current: boolean }[]; choose: (id: string) => void } | null;
const AUTO_SAVE_MS = 1000;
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
  git: React.ReactNode | null;
  preview: React.ReactNode | null;
  commands: Command[];
  request: { path: string; seq: number } | null; // open this file (from the agent's chat, /open, the terminal)
  onActiveFile: (path: string | null) => void;
  onNote: (note: string) => void;
  onExit: () => void;
  assist: AssistModel;
  onRunShell?: (cmd: string) => void;
  onAskAi?: (prompt: string) => void;
};

type Problem = { path: string; line: number; message: string; severity: string };

export default function Ide(p: IdeProps) {
  useBareLayout(true);
  const { openSettings } = useShell();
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
  const tree = useMemo(() => (local ? localTree(local.client, local.root) : memoryTree(wsId)), [local, wsId]);
  const assist = useMemo(() => createAssist(), []);
  const editors = useMemo(() => new Editors<EditorState>(backend, editorAdapter(sink, assist)), [backend, sink, assist]);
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

  const saved = useUserString("code:ide-layout");
  const layout: Layout = useMemo(() => ({ ...DEFAULT_LAYOUT, ...(saved ? (JSON.parse(saved) as Partial<Layout>) : {}) }), [saved]);
  const setLayout = useCallback((patch: Partial<Layout>) => setUserString("code:ide-layout", JSON.stringify({ ...layout, ...patch })), [layout]);
  useEffect(() => {
    editors.setAutoSave(layout.autoSave ? AUTO_SAVE_MS : 0);
  }, [editors, layout.autoSave]);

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
    if (!model) return p.onNote("Connect a model in Settings to use AI help.");
    if (!mayAssist(path)) return p.onNote(`${path} looks like a credential file, so it is never sent to a model.`);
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
  }, [editors, model, p]);
  const rewriteRef = useRef(rewrite);
  useEffect(() => {
    rewriteRef.current = rewrite;
  }, [rewrite]);
  const activeRef = useRef<string | null>(null);

  useEffect(() => {
    assist.configure({
      inline: layout.aiInline,
      autocorrect: layout.aiAutocorrect,
      stream: model?.stream ?? null,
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
  }, [assist, layout.aiInline, layout.aiAutocorrect, model]);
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
  const [find, setFind] = useState<FindRequest | null>(null);
  const [palette, setPalette] = useState<string | null>(null);
  const [prefs, setPrefs] = useState<PrefsPage | null>(null); // Preferences: editor settings, keyboard shortcuts, custom commands or extensions
  const userCmds = useUserCommands();
  const extensions = useExtensions();
  const [lspProblems, setLspProblems] = useState<Problem[]>([]);
  const [refs, setRefs] = useState<{ path: string; line: number; col: number; text?: string }[] | null>(null);
  const [blameLines, setBlameLines] = useState<{ line: number; commit: string; author: string; summary: string }[] | null>(null);
  const [showMerge, setShowMerge] = useState(true);
  const settings = useEditorSettings();
  const myKeys = useUserJson<Bindings>("ide-keybindings", NO_KEYS);
  const bindings = useMemo(() => resolveBindings(myKeys, mac), [myKeys]);
  const [files, setFiles] = useState<string[]>([]);
  const [recent, setRecent] = useState<string[]>([]);
  const [closing, setClosing] = useState<{ paths: string[]; then?: () => void } | null>(null);
  const [searchSeq, setSearchSeq] = useState(0);
  const [compare, setCompare] = useState<string | null>(null);
  const [folderOpen, setFolderOpen] = useState(false);
  const [addFolder, setAddFolder] = useState(false);
  const recentProjects = useRecent();
  const sessions = useWorkspaces();
  const [diff, setDiff] = useState<{ path: string; staged: boolean } | null>(null);
  const git = useGitStatus(local?.client ?? null, local?.root ?? null);
  const dev = useDevServer(local?.client ?? null, local?.root ?? null);
  const decor = useMemo(() => decorations(git.status), [git.status]);

  const { onActiveFile, request } = p;
  useEffect(() => {
    onActiveFile(active);
    activeRef.current = active;
  }, [active, onActiveFile]);
  useEffect(() => {
    if (request) void editors.open(request.path);
  }, [request, editors]);
  const previewOpen = layout.preview;

  const open = useCallback((path: string, line?: number) => {
    void editors.open(path, line ? { line } : undefined);
    setGroups((g) => openInFocused(g, path)); // the focused group shows it
    setRecent((r) => [path, ...r.filter((x) => x !== path)].slice(0, 20));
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

  const toggleFullscreen = useCallback(() => {
    if (typeof document === "undefined") return;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else void document.documentElement.requestFullscreen?.().catch(() => p.onNote("Full screen is not available here."));
  }, [p]);

  // ---------------------------------------------------------------- folders: add, remove, recent

  const addToWorkspace = useCallback((root: RootInfo) => {
    if (root.id === folder?.rootId || extras.some((f) => f.rootId === root.id)) return p.onNote(`${root.name} is already in this workspace.`);
    const name = extraName(root.name, [folder?.name ?? "", ...extras.map((f) => f.name)]);
    updateWorkspace(wsId, (w) => ({ ...w, folders: [...(w.folders ?? []), { rootId: root.id, name, path: root.path }] }));
    recordRecent({ rootId: root.id, name: root.name, path: root.path });
    p.onNote(`Added ${root.path}. Search, Git, the terminal and the agent still work in ${folder?.name ?? "the first folder"}.`);
  }, [folder, extras, wsId, p]);
  const removeFromWorkspace = useCallback((name: string) => {
    const mine = snap.tabs.map((t) => t.path).filter((k) => splitKey(k)?.name === name);
    guard(mine, () => {
      mine.forEach((k) => editors.close(k, true));
      updateWorkspace(wsId, (w) => ({ ...w, folders: (w.folders ?? []).filter((f) => f.name !== name) }));
    });
  }, [snap.tabs, guard, editors, wsId]);
  const reopen = useCallback(async (r: Recent) => {
    if (!p.client) return p.onNote("Connect the local service to open folders.");
    try {
      const root = await resolveRecent(p.client, r);
      guard(snap.tabs.map((t) => t.path), () => openRootSession(root, sessions));
    } catch (e) {
      p.onNote((e as Error).message);
    }
  }, [p, guard, snap.tabs, sessions]);

  // ---------------------------------------------------------------- problems (instant, local diagnostics)

  useEffect(() => {
    if (!local || !active || !activeTab || activeTab.binary) return;
    if (!/\.(ts|tsx|js|jsx|mts|cts|mjs|cjs|py|pyw|pyi)$/i.test(active)) return;
    const st = editors.state(active);
    if (!st) return;
    let live = true;
    const t = setTimeout(() => {
      const k = splitKey(active);
      const rId = k ? (extras.find((f) => f.name === k.name)?.rootId ?? local.root) : local.root;
      const rel = k ? k.rel : active;
      void local.client.lspDiagnostics(rId, rel, st.doc.toString()).then((diags) => {
        if (!live) return;
        setLspProblems(diags.map((d) => ({ path: active, line: d.line, message: d.message, severity: d.severity })));
      }, () => {});
    }, 500);
    return () => { live = false; clearTimeout(t); };
  }, [local, active, activeTab, editors, extras, cursor]);

  const problems = useMemo(() => {
    const out: Problem[] = [];
    void cursor; // recomputed as diagnostics land (reported through the cursor tick)
    for (const t of snap.tabs) {
      const s = editors.state(t.path);
      if (!s) continue;
      forEachDiagnostic(s, (d, from) => {
        if (out.length < 500) out.push({ path: t.path, line: s.doc.lineAt(Math.min(from, s.doc.length)).number, message: d.message, severity: d.severity });
      });
    }
    for (const lp of lspProblems) {
      if (out.length < 500 && !out.some((x) => x.path === lp.path && x.line === lp.line && x.message === lp.message)) out.push(lp);
    }
    return out;
  }, [snap, editors, cursor, lspProblems]);

  // ---------------------------------------------------------------- commands

  const save = useCallback(async (path = active) => {
    if (!path) return;
    const r = await editors.save(path);
    if (r === "conflict") p.onNote(`${path} changed on disk. Choose which version to keep.`);
  }, [editors, active, p]);
  const saveAll = useCallback(async () => {
    const failed = await editors.saveAll();
    if (failed.length) p.onNote(`Not saved: ${failed.join(", ")}`);
  }, [editors, p]);

  const format = useCallback(async () => {
    if (!active || !activeTab) return;
    const s = editors.state(active);
    if (!s) return;
    const built = formatBuiltIn(s.doc.toString(), activeTab.language);
    if (built && "text" in built) return editors.setText(active, built.text);
    if (built && "error" in built) return p.onNote(built.error);
    if (!local) return p.onNote(`No formatter for ${LANGUAGE_LABEL[activeTab.language]} in browser sessions.`);
    const k = splitKey(active);
    const fmtRoot = k ? (extras.find((f) => f.name === k.name)?.rootId ?? local.root) : local.root;
    const fmtPath = k ? k.rel : active;
    const quoted = `'${fmtPath.replace(/'/g, `'\\''`)}'`;
    const js = ["javascript", "jsx", "typescript", "tsx", "css", "scss", "html", "markdown", "json"].includes(activeTab.language);
    const command = js
      ? `test -x node_modules/.bin/prettier && node_modules/.bin/prettier --write -- ${quoted}`
      : activeTab.language === "python"
        ? `(command -v ruff >/dev/null && ruff format -- ${quoted}) || (command -v black >/dev/null && black -q -- ${quoted})`
        : "";
    if (!command) return p.onNote(`No formatter for ${LANGUAGE_LABEL[activeTab.language]}.`);
    if (dirty.has(active) && (await editors.save(active)) !== "saved") return p.onNote("Save the file first.");
    try {
      const r = await local.client.exec(fmtRoot, command, { mode: "auto", timeoutMs: 30_000 });
      if (r.proc.status !== "done") p.onNote(js ? "No formatter found: add Prettier to the project (npm i -D prettier) to format this file." : "No formatter found: install ruff or black to format Python.");
      else await editors.reload(active);
    } catch (e) {
      p.onNote((e as Error).message);
    }
  }, [active, activeTab, editors, local, extras, dirty, p]);

  const loadFiles = useCallback(async () => {
    if (!local) return setFiles(Object.keys(p.ws.files).sort());
    try {
      const [primaryRes, ...extraRes] = await Promise.all([
        local.client.files(local.root, "", 20_000),
        ...extras.map((f) => local.client.files(f.rootId, "", 20_000).then((r) => ({ name: f.name, paths: r.paths }))),
      ]);
      setFiles([
        ...primaryRes.paths.map((x) => x.path),
        ...extraRes.flatMap((e) => e.paths.map((x) => extraKey(e.name, x.path))),
      ]);
    } catch (e) {
      p.onNote((e as Error).message);
    }
  }, [local, extras, p]);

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
    if (!active || !t) return p.onNote("Select the code to work on first.");
    if (kind === "fix") {
      const st = view?.state;
      const here = problems.find((x) => x.path === active && st && Math.abs(x.line - st.doc.lineAt(st.selection.main.head).number) <= 3);
      return rewrite("fix", active, t.from, t.to, here?.message);
    }
    rewrite(kind, active, t.from, t.to);
  }, [improveTarget, active, rewrite, problems, view, p]);
  const acceptReview = useCallback((code: string) => {
    if (!review) return;
    const s = editors.state(review.path);
    if (!s) return setReview(null);
    const doc = s.doc.toString();
    let from = review.from;
    if (doc.slice(from, from + review.original.length) !== review.original) {
      // The file changed meanwhile: find the original once, or give up rather than guess.
      const at = doc.indexOf(review.original);
      if (at < 0 || doc.indexOf(review.original, at + 1) >= 0) return p.onNote("That code changed since the suggestion was made. Run it again.");
      from = at;
    }
    editors.setText(review.path, doc.slice(0, from) + code + doc.slice(from + review.original.length));
    editors.activate(review.path);
    setReview(null);
  }, [review, editors, p]);

  const commands: Command[] = useMemo(() => [
    { id: "palette", category: "General", label: "Show All Commands", run: () => setPalette(">") },
    ...(local ? [{ id: "addFolder", category: "File", label: "Add Folder to Workspace...", run: () => setAddFolder(true) }] : []),
    ...recentProjects.filter((r) => r.rootId !== folder?.rootId).map((r) => ({ id: `recent-${r.path}`, category: "File", label: `Open Recent: ${r.name} (${r.path})`, run: () => void reopen(r) })),
    { id: "splitRight", category: "View", label: "Split Editor Right", run: () => setGroups((g) => splitNew(reconcile(g, openPaths), active, "row")) },
    { id: "splitDown", category: "View", label: "Split Editor Down", run: () => setGroups((g) => splitNew(reconcile(g, openPaths), active, "column")) },
    { id: "closeGroup", category: "View", label: "Close Editor Group", run: () => setGroups((g) => closeGroup(g, g.focus >= 1 ? g.focus : g.splits.length)) },
    { id: "focusGroup1", category: "View", label: "Focus First Editor Group", run: () => { setGroups((g) => focus(g, 0)); views[0]?.focus(); } },
    { id: "focusGroup2", category: "View", label: "Focus Second Editor Group", run: () => { setGroups((g) => focus(reconcile(g, openPaths), 1)); views[1]?.focus(); } },
    { id: "zen", category: "View", label: "Toggle Zen Mode", run: () => setLayout({ zen: !layout.zen }) },
    { id: "fullscreen", category: "View", label: "Toggle Full Screen", keys: mac ? "⌃⌘F" : "F11", run: toggleFullscreen },
    { id: "editorSettings", category: "Preferences", label: "Editor Settings", run: () => setPrefs("editor") },
    { id: "keyboardShortcuts", category: "Preferences", label: "Keyboard Shortcuts", run: () => setPrefs("keys") },
    { id: "customCommands", category: "Preferences", label: "Custom Commands", run: () => setPrefs("commands") },
    { id: "extensions", category: "Preferences", label: "Extensions", run: () => setPrefs("extensions") },
    { id: "minimap", category: "View", label: `${layout.minimap ? "Hide" : "Show"} Minimap`, run: () => setLayout({ minimap: !layout.minimap }) },
    { id: "fontBigger", category: "View", label: "Increase Editor Font Size", run: () => setEditorSettings({ fontSize: settings.fontSize + 1 }) },
    { id: "fontSmaller", category: "View", label: "Decrease Editor Font Size", run: () => setEditorSettings({ fontSize: settings.fontSize - 1 }) },
    { id: "wordWrap", category: "View", label: "Toggle Word Wrap", run: () => setEditorSettings({ wordWrap: !settings.wordWrap }) },
    { id: "save", category: "File", label: "Save", keys: `${MOD}S`, run: () => void save() },
    { id: "saveAll", category: "File", label: "Save All", keys: `${MOD}${mac ? "⌥" : "Alt+"}S`, run: () => void saveAll() },
    { id: "close", category: "View", label: "Close Editor", keys: mac ? "⌃W" : "Alt+W", run: () => active && closeTab(active) },
    { id: "closeSaved", category: "View", label: "Close Saved Editors", run: () => editors.closeSaved() },
    { id: "closeAll", category: "View", label: "Close All Editors", run: () => guard(snap.tabs.map((t) => t.path), () => snap.tabs.forEach((t) => editors.close(t.path, true))) },
    { id: "format", category: "Edit", label: "Format Document", keys: mac ? "⇧⌥F" : "Shift+Alt+F", run: () => void format() },
    { id: "find", category: "Edit", label: "Find", keys: `${MOD}F`, run: () => setFind({ seq: Date.now(), replace: false }) },
    { id: "replace", category: "Edit", label: "Replace", keys: mac ? "⌥⌘F" : "Ctrl+H", run: () => setFind({ seq: Date.now(), replace: true }) },
    { id: "goto", category: "Go", label: "Go to Line/Column...", keys: "Ctrl+G", run: () => setPalette(":") },
    { id: "quickOpen", category: "Go", label: "Go to File...", keys: `${MOD}P`, run: () => { void loadFiles(); setPalette(""); } },
    { id: "searchFiles", category: "Search", label: "Find in Files", keys: `${MOD}⇧F`.replace("Ctrl+⇧", "Ctrl+Shift+"), run: () => { setLayout({ view: "search" }); setSearchSeq((n) => n + 1); } },
    { id: "explorer", category: "View", label: "Show Explorer", keys: `${MOD}⇧E`.replace("Ctrl+⇧", "Ctrl+Shift+"), run: () => setLayout({ view: "explorer" }) },
    { id: "scm", category: "View", label: "Show Source Control", run: () => setLayout({ view: "scm" }) },
    { id: "tasks", category: "View", label: "Show Tasks, Tests & Debug", run: () => setLayout({ view: "tasks" }) },
    { id: "sessions", category: "View", label: "Show Sessions", run: () => setLayout({ view: "sessions" }) },
    ...(local ? [
      {
        id: "lspDefinition",
        category: "Go",
        label: "Go to Definition",
        keys: "F12",
        run: async () => {
          if (!active || !view) return;
          const k = splitKey(active);
          const rId = k ? (extras.find((f) => f.name === k.name)?.rootId ?? local.root) : local.root;
          const rel = k ? k.rel : active;
          try {
            const locs = await local.client.lspDefinition(rId, rel, cursor.line, cursor.col, view.state.doc.toString());
            if (!locs.length) return p.onNote("No definition found.");
            const target = k ? extraKey(k.name, locs[0].path) : locs[0].path;
            open(target, locs[0].line);
          } catch (e) { p.onNote((e as Error).message); }
        },
      },
      {
        id: "lspReferences",
        category: "Go",
        label: "Find All References",
        keys: "Shift+F12",
        run: async () => {
          if (!active || !view) return;
          const k = splitKey(active);
          const rId = k ? (extras.find((f) => f.name === k.name)?.rootId ?? local.root) : local.root;
          const rel = k ? k.rel : active;
          try {
            const locs = await local.client.lspReferences(rId, rel, cursor.line, cursor.col, view.state.doc.toString());
            setRefs(locs.map((l) => ({ ...l, path: k ? extraKey(k.name, l.path) : l.path })));
          } catch (e) { p.onNote((e as Error).message); }
        },
      },
      {
        id: "lspRename",
        category: "Edit",
        label: "Rename Symbol",
        keys: "Shift+F2",
        run: async () => {
          if (!active || !view) return;
          const newName = window.prompt("New symbol name:");
          if (!newName?.trim()) return;
          const k = splitKey(active);
          const rId = k ? (extras.find((f) => f.name === k.name)?.rootId ?? local.root) : local.root;
          const rel = k ? k.rel : active;
          try {
            const edits = await local.client.lspRename(rId, rel, cursor.line, cursor.col, newName.trim(), view.state.doc.toString());
            const byFile = new Map<string, typeof edits>();
            for (const ed of edits) {
              const key = k ? extraKey(k.name, ed.path) : ed.path;
              byFile.set(key, [...(byFile.get(key) ?? []), ed]);
            }
            for (const [fPath, fileEdits] of byFile) {
              await editors.open(fPath);
              const st = editors.state(fPath);
              if (!st) continue;
              let txt = st.doc.toString();
              for (const ed of [...fileEdits].sort((a, b) => b.start - a.start)) {
                txt = txt.slice(0, ed.start) + ed.newText + txt.slice(ed.start + ed.length);
              }
              editors.setText(fPath, txt);
            }
            p.onNote(`Renamed symbol across ${byFile.size} file(s).`);
          } catch (e) { p.onNote((e as Error).message); }
        },
      },
      {
        id: "gitBlame",
        category: "Git",
        label: "Show Git Blame for File",
        run: async () => {
          if (!active) return;
          const k = splitKey(active);
          const rId = k ? (extras.find((f) => f.name === k.name)?.rootId ?? local.root) : local.root;
          const rel = k ? k.rel : active;
          try {
            const lines = await local.client.gitBlame(rId, rel);
            setBlameLines(lines.length ? lines : null);
            if (!lines.length) p.onNote("No blame information for this file.");
          } catch (e) { p.onNote((e as Error).message); }
        },
      },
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
    { id: "next", category: "View", label: "Open Next Editor", keys: "Ctrl+PageDown", run: () => editors.cycle(1) },
    { id: "prev", category: "View", label: "Open Previous Editor", keys: "Ctrl+PageUp", run: () => editors.cycle(-1) },
    { id: "openFolder", category: "File", label: "Open Folder...", run: () => setFolderOpen(true) },
    { id: "settings", category: "Preferences", label: "Open Settings", run: () => openSettings("local") },
    { id: "exit", category: "View", label: "Leave the IDE layout", run: () => guard(snap.tabs.map((t) => t.path), p.onExit) },
    { id: "ai-fix", category: "AI", label: "Fix This Code", run: () => improve("fix") },
    { id: "ai-improve", category: "AI", label: "Improve Selection", run: () => improve("improve") },
    { id: "ai-optimize", category: "AI", label: "Optimize Selection for Performance", run: () => improve("optimize") },
    { id: "ai-simplify", category: "AI", label: "Simplify Selection", run: () => improve("simplify") },
    { id: "ai-document", category: "AI", label: "Add Comments to Selection", run: () => improve("document") },
    { id: "ai-suggest", category: "AI", label: "Suggest Here", keys: mac ? "⌥\\" : "Alt+\\", run: () => { if (view && activeTab) void suggestNow(view, activeTab.path, activeTab.language, assist).then((r) => r === "none" && p.onNote("No suggestion here.")); } },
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
        else p.onNote(`Run in terminal: ${c.shell}`);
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
          else p.onNote(`Run in terminal: ${c.shell}`);
        },
      })),
    ),
    ...p.commands,
  ], [save, saveAll, active, activeTab, closeTab, editors, guard, snap.tabs, format, loadFiles, setLayout, layout, openPanel, openSettings, p, improve, view, assist, model, settings, callToggleAgent, openPaths, views, recentProjects, reopen, folder, local, extras, userCmds, extensions, toggleFullscreen, cursor, open]);
  // The palette shows the shortcuts in effect (yours, or the defaults), looked up when it renders.
  const shortcutOf = useCallback((c: Command) => (c.id in bindings ? (bindings[c.id] ? formatKeys(bindings[c.id], mac) : undefined) : c.keys), [bindings]);
  const matcher = useMemo(() => new KeyMatcher(bindings, mac), [bindings]);

  // ---------------------------------------------------------------- right-click menus
  const menu = useContextMenu();
  const keyOf = (id: string) => (bindings[id] ? formatKeys(bindings[id], mac) : undefined);
  const runCmd = (id: string) => commands.find((c) => c.id === id)?.run();
  const copyText = (text: string) => void navigator.clipboard.writeText(text).then(() => p.onNote("Copied."), () => p.onNote("The clipboard isn't available here."));
  const tabMenu = (path: string): MenuItem[] => {
    const i = snap.tabs.findIndex((t) => t.path === path);
    const others = snap.tabs.filter((t) => t.path !== path).map((t) => t.path);
    const right = snap.tabs.slice(i + 1).map((t) => t.path);
    return [
      { label: "Close", keys: keyOf("close"), run: () => guard([path], () => editors.close(path, true)) },
      { label: "Close Others", disabled: !others.length, run: () => guard(others, () => others.forEach((x) => editors.close(x, true))) },
      { label: "Close to the Right", disabled: !right.length, run: () => guard(right, () => right.forEach((x) => editors.close(x, true))) },
      { label: "Close Saved", run: () => editors.closeSaved() },
      "separator",
      { label: "Split Right", keys: keyOf("splitRight"), run: () => setGroups((g) => splitNew(reconcile(g, openPaths), path, "row")) },
      { label: "Split Down", keys: keyOf("splitDown"), run: () => setGroups((g) => splitNew(reconcile(g, openPaths), path, "column")) },
      "separator",
      { label: "Copy Relative Path", run: () => copyText(path) },
    ];
  };
  const editorMenu = (): MenuItem[] => [
    { label: "Go to Symbol in Breadcrumbs", disabled: !crumbs.length, run: () => { const c = crumbs[crumbs.length - 1]; if (c && view) { view.dispatch({ selection: { anchor: c.from }, scrollIntoView: true }); view.focus(); } } },
    { label: "Find", keys: keyOf("find"), run: () => runCmd("find") },
    { label: "Replace", keys: keyOf("replace"), run: () => runCmd("replace") },
    { label: "Format Document", keys: keyOf("format"), run: () => runCmd("format") },
    "separator",
    ...(["fix", "improve", "optimize", "simplify", "document"] as const).map((k) => ({ label: `AI: ${IMPROVE[k].label}`, run: () => improve(k) })),
    "separator",
    { label: "Split Right", keys: keyOf("splitRight"), run: () => runCmd("splitRight") },
    { label: "Split Down", keys: keyOf("splitDown"), run: () => runCmd("splitDown") },
    "separator",
    { label: "Command Palette...", keys: keyOf("palette"), run: () => setPalette(">") },
  ];

  // ---------------------------------------------------------------- keyboard shortcuts

  const keysRef = useRef<(e: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    keysRef.current = (e: KeyboardEvent) => {
      const hit = matcher.press(e);
      if (!hit) return;
      e.preventDefault();
      e.stopPropagation();
      if (hit !== "pending") commands.find((c) => c.id === hit)?.run(); // "pending": the first half of a chord
    };
  }, [commands, matcher]);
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
      p.onNote(`Replaced in ${saved} file(s).${conflicts.length ? ` Conflicts in: ${conflicts.join(", ")}.` : ""}${errors.length ? ` Errors in: ${errors.join(", ")}.` : ""}`);
    } else {
      p.onNote(`Replaced in ${saved} file${saved === 1 ? "" : "s"}.`);
    }
    return { saved, conflicts, errors };
  }, [editors, p]);

  const search: SearchFn = useCallback(async (pattern, opts) => {
    if (local) {
      if (!extras.length) return local.client.search(local.root, pattern, opts.path, { caseSensitive: opts.caseSensitive, max: 500 });
      const inc = opts.path;
      const targetExtra = inc ? extras.find((f) => inc === f.name || inc.startsWith(`${f.name}/`)) : undefined;
      if (targetExtra) {
        const sub = inc === targetExtra.name ? "" : inc.slice(targetExtra.name.length + 1);
        const r = await local.client.search(targetExtra.rootId, pattern, sub, { caseSensitive: opts.caseSensitive, max: 500 });
        return { hits: r.hits.map((h) => extraKey(targetExtra.name, h)), truncated: r.truncated };
      }
      const all = await Promise.all([
        local.client.search(local.root, pattern, inc, { caseSensitive: opts.caseSensitive, max: 500 }).then((r) => ({ name: null as string | null, ...r })),
        ...extras.map((f) => local.client.search(f.rootId, pattern, inc, { caseSensitive: opts.caseSensitive, max: 500 }).then((r) => ({ name: f.name, ...r }))),
      ]);
      const hits = all.flatMap((r) => (r.name ? r.hits.map((h) => extraKey(r.name!, h)) : r.hits));
      return { hits: hits.slice(0, 500), truncated: hits.length > 500 || all.some((r) => r.truncated) };
    }
    const re = new RegExp(pattern, opts.caseSensitive ? "u" : "iu");
    const hits: string[] = [];
    for (const [path, content] of Object.entries(p.ws.files).sort()) {
      if (opts.path && !path.startsWith(opts.path + "/") && path !== opts.path) continue;
      content.split("\n").forEach((line, i) => { if (hits.length < 500 && re.test(line)) hits.push(`${path}:${i + 1}: ${line.trim().slice(0, 200)}`); });
    }
    return { hits, truncated: hits.length >= 500 };
  }, [local, extras, p.ws.files]);

  // ---------------------------------------------------------------- render

  const savedText = active ? editors.savedText(active) : null;
  const enc = active ? editors.encodingOf(active) : undefined;
  const activeState = active ? editors.state(active) : undefined;
  const indent = activeState ? activeState.facet(indentUnit) : "  ";
  const errors = problems.filter((x) => x.severity === "error").length;
  const warnings = problems.length - errors;
  const title = local ? local.name : p.ws.title;

  // Panel widths follow the real width: the editor keeps EDITOR_MIN; the side bar and agent shrink first, and when the
  // agent can't fit beside them it opens as a sheet over the editor instead of crushing it.
  const room = width ? width - ACTIVITY_W - EDITOR_MIN : Infinity;
  const agentDocked = layout.agent && !layout.zen && room - (layout.view ? SIDE_MIN : 0) >= AGENT_MIN;
  const sideW = Math.max(SIDE_MIN, Math.min(layout.side, room - (agentDocked ? AGENT_MIN : 0)));
  const agentW = Math.max(AGENT_MIN, Math.min(layout.agentW, room - (layout.view ? sideW : 0)));
  const toggleAgent = () => (agentDocked || (!layout.agent && room - (layout.view ? SIDE_MIN : 0) >= AGENT_MIN) ? setLayout({ agent: !layout.agent }) : setSheet((v) => !v));
  useEffect(() => {
    toggleAgentRef.current = toggleAgent;
  });
  const agentBody = (
    <>
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line px-3">
        <p className="flex-1 text-[11px] uppercase tracking-wide text-muted">DevSpace Agent</p>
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
    <div ref={rootRef} style={{ "--ed-font": settings.fontFamily, "--ed-font-size": `${settings.fontSize}px`, "--ed-line-height": String(settings.lineHeight) } as React.CSSProperties} className="ide-in relative flex min-h-0 flex-1 flex-col text-[13px]">
      <div className="flex min-h-0 flex-1">
        {/* Activity bar */}
        {!layout.zen && <nav aria-label="Views" className="flex w-12 shrink-0 flex-col items-center gap-1 border-r border-line bg-side py-1.5">
          {([["explorer", "file", `Explorer (${MOD}⇧E)`], ["search", "search", `Search (${MOD}⇧F)`], ["scm", "branch", "Source Control"], ...(local ? [["tasks", "terminal", "Tasks, Tests & Debug"] as const] : []), ["sessions", "list", "Sessions"]] as const).map(([v, icon, label]) => (
            <button key={v} onClick={() => showView(v)} aria-label={label} title={label} aria-pressed={layout.view === v} className={`relative grid size-11 place-items-center transition-colors ${layout.view === v ? "text-fg before:absolute before:inset-y-1.5 before:left-[-4px] before:w-0.5 before:bg-nv" : "text-faint hover:text-fg"}`}>
              <Icon name={icon} className="size-[22px]" />
              {v === "explorer" && dirty.size > 0 && <span className="absolute bottom-1.5 right-1.5 grid h-4 min-w-4 place-items-center rounded-full bg-nv px-1 text-[10px] font-bold text-black">{dirty.size}</span>}
            </button>
          ))}
          <div className="flex-1" />
          <button onClick={toggleAgent} aria-label="Toggle agent" title={`Agent (${mac ? "⌃⌘I" : "Ctrl+Alt+I"})`} aria-pressed={agentDocked || sheet} className={`grid size-11 place-items-center ${agentDocked || sheet ? "text-nv-text" : "text-faint hover:text-fg"}`}><Icon name="chat" className="size-[22px]" /></button>
          <button onClick={() => setPalette(">")} aria-label="Command palette" title={`Command Palette (${MOD}⇧P)`} className="grid size-11 place-items-center text-faint hover:text-fg"><Icon name="sliders" className="size-[22px]" /></button>
        </nav>}

        {/* Side bar */}
        {layout.view && !layout.zen && (
          <>
            <aside aria-label="Side bar" style={{ width: sideW }} className="flex min-h-0 shrink-0 flex-col bg-side">
              <p className="flex h-9 shrink-0 items-center px-3 text-[11px] uppercase tracking-wide text-muted">{{ explorer: "Explorer", search: "Search", scm: "Source Control", tasks: "Tasks & Debug", sessions: "Sessions" }[layout.view]}</p>
              {layout.view === "explorer" && (
                <>
                  <OpenEditors tabs={snap.tabs} active={active} onOpen={(x) => editors.activate(x)} onClose={closeTab} />
                  <div className={extraTrees.length ? "flex min-h-0 flex-1 flex-col overflow-y-auto" : "contents"}>
                  <FileTree stacked={extraTrees.length > 0} tree={tree} title={title} active={active} dirty={dirty} decor={decor} onOpen={open} onRenamed={(a, b) => editors.renamed(a, b)} onDeleted={(x) => editors.removed(x)} onNote={p.onNote} onOpenSide={(x) => { void editors.open(x); setGroups((g) => split(g, x, "row")); }} />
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
                        onRenamed={(a, b) => editors.renamed(extraKey(f.name, a), extraKey(f.name, b))}
                        onDeleted={(x) => editors.removed(extraKey(f.name, x))}
                        onNote={p.onNote}
                        onOpenSide={(x) => { void editors.open(extraKey(f.name, x)); setGroups((g) => split(g, extraKey(f.name, x), "row")); }}
                        onRemove={() => removeFromWorkspace(f.name)}
                        stacked
                      />
                    );
                  })}
                  </div>
                </>
              )}
              {layout.view === "search" && <SearchView search={search} readFile={readForSearch} onReplaceAll={replaceAll} focusSeq={searchSeq} onOpen={(x, line) => open(x, line)} />}
              {layout.view === "scm" && (local ? (
                <MultiSourceControl
                  client={local.client}
                  folders={[{ rootId: local.root, name: local.name, extraName: null }, ...extras.map((f) => ({ rootId: f.rootId, name: f.name, extraName: f.name }))]}
                  primaryGit={git}
                  onOpen={(x) => { setDiff(null); open(x); }}
                  onDiff={(x, staged) => setDiff({ path: x, staged })}
                  onNote={p.onNote}
                />
              ) : p.git)}
              {layout.view === "tasks" && local && (
                <TasksTests
                  client={local.client}
                  root={local.root}
                  activeFile={active}
                  onRunShell={(cmd) => { setLayout({ panel: true, panelTab: "terminal" }); p.onRunShell?.(cmd); }}
                  onOpenLocation={(path, line) => open(path, line)}
                  onNote={p.onNote}
                />
              )}
              {layout.view === "sessions" && <Sessions current={p.ws.id} guard={(then) => guard(snap.tabs.map((t) => t.path), then)} onOpenFolder={() => setFolderOpen(true)} />}
            </aside>
            <Splitter onDrag={(d) => setLayout({ side: clamp(sideW + d, SIDE_MIN, 600) })} />
          </>
        )}

        {/* Editor group and panel */}
        <section className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div
            className="flex h-9 shrink-0 items-stretch overflow-x-auto border-b border-line bg-side"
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
                <button onClick={() => { editors.activate(t.path); setGroups((g) => focus(g, 0)); }} title={t.path} className={`flex items-center gap-1.5 ${t.deleted ? "line-through" : ""} ${t.conflict ? "text-yellow-500" : ""}`}>
                  <span className="text-[9px] font-bold text-nv-text">{t.language === "plaintext" ? "·" : LANGUAGE_LABEL[t.language].slice(0, 2).toUpperCase()}</span>
                  {t.path.split("/").pop()}
                  {t.conflict && <span title="Changed on disk">⚠</span>}
                </button>
                <button onClick={() => guard([t.path], () => editors.close(t.path, true))} aria-label={`Close ${t.path}`} title={`Close (${mac ? "⌃W" : "Alt+W"})`} className="grid size-5 place-items-center rounded hover:bg-surface-2">
                  {t.dirty ? <><span className="size-2 rounded-full bg-fg group-hover:hidden" /><Icon name="x" className="hidden size-3.5 group-hover:block" /></> : <Icon name="x" className={`size-3.5 ${t.path === snap.active ? "" : "opacity-0 group-hover:opacity-100"}`} />}
                </button>
              </div>
            ))}
            <div className="flex-1" />
            {local && (
              <button
                onClick={() => { if (dev.state?.state === "running" || dev.state?.state === "starting") void dev.stop(); else { void dev.start(); setLayout({ preview: true }); } }}
                disabled={!dev.project?.suggested && dev.state?.state !== "running"}
                title={dev.state?.state === "running" || dev.state?.state === "starting" ? "Stop the dev server" : dev.project?.suggested ? `Run: ${dev.project.suggested}` : "No start command found in this project"}
                aria-label="Run or stop the dev server"
                className="grid w-9 shrink-0 place-items-center text-muted hover:text-fg disabled:opacity-40"
              >
                {dev.state?.state === "running" || dev.state?.state === "starting" ? <span className="size-2.5 rounded-sm bg-red-500" /> : <Icon name="arrowUp" className="size-4 rotate-90 text-nv-text" />}
              </button>
            )}
            <button onClick={() => setLayout({ preview: !previewOpen })} aria-pressed={previewOpen} title="Open Preview to the Side" className={`grid w-9 shrink-0 place-items-center ${previewOpen ? "text-nv-text" : "text-muted hover:text-fg"}`}><Icon name="eye" className="size-4" /></button>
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
          {activeTab?.conflict && (
            <Banner tone="warn">
              <span className="min-w-0 flex-1">{activeTab.path} changed on disk (by the agent or another program) while you had unsaved changes.</span>
              <button onClick={() => setCompare(compare ? null : activeTab.path)} className="rounded border border-line px-2 py-0.5 hover:border-nv">{compare ? "Hide" : "Compare"}</button>
              <button onClick={() => { setCompare(null); void editors.reload(activeTab.path); }} className="rounded border border-line px-2 py-0.5 hover:border-nv">Use the disk version</button>
              <button onClick={() => { setCompare(null); void editors.overwrite(activeTab.path); }} className="rounded bg-nv px-2 py-0.5 text-black">Keep mine</button>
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
          {refs && (
            <div className="max-h-40 overflow-y-auto border-b border-line bg-surface px-3 py-1.5 text-xs">
              <div className="mb-1 flex items-center justify-between">
                <span className="font-medium text-fg">References ({refs.length})</span>
                <button onClick={() => setRefs(null)} className="text-muted hover:text-fg">Close</button>
              </div>
              {refs.length === 0 ? <p className="text-faint">No references found.</p> : refs.map((r, i) => (
                <button key={i} onClick={() => open(r.path, r.line)} className="flex w-full gap-2 rounded px-1 py-0.5 text-left hover:bg-surface-2">
                  <span className="shrink-0 font-mono text-nv-text">{displayPath(r.path)}:{r.line}</span>
                  <span className="truncate text-muted">{r.text}</span>
                </button>
              ))}
            </div>
          )}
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

          <div className="flex min-h-0 flex-1">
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
                    onContextMenu={(e) => { if (firstTab && !firstTab.binary) { if (groups.focus !== 0) setGroups((g) => focus(g, 0)); menu.open(e, editorMenu()); } }}
                    className={`relative flex min-h-0 min-w-0 flex-1 flex-col ${hasSplits && groups.focus === 0 ? "ring-1 ring-inset ring-nv/30" : ""}`}
                  >
                    <EditorPane minimap={!!layout.minimap} editors={editors} sink={sink} snapshot={snap} onCursor={groups.focus === 0 ? setCursor : noop} onView={(v) => setGroupView(0, v)} settings={settings} active={snap.active} focused={groups.focus === 0} onFocus={() => { if (groups.focus !== 0) setGroups((g) => focus(g, 0)); }} />
                    {diff && local && (() => {
                      const k = splitKey(diff.path);
                      const diffRoot = k ? (extras.find((f) => f.name === k.name)?.rootId ?? local.root) : local.root;
                      const diffPath = k ? k.rel : diff.path;
                      return <GitDiff client={local.client} root={diffRoot} path={diffPath} staged={diff.staged} onOpen={() => { setDiff(null); open(diff.path); }} onClose={() => setDiff(null)} />;
                    })()}
                    {find && groups.focus === 0 && v0 && firstTab && !firstTab.binary && <FindWidget key={find.seq} view={v0} replaceOpen={find.replace} active={snap.active} onClose={() => setFind(null)} />}
                    {firstTab?.binary && <Overlay>{firstTab.path} is a binary file and can&apos;t be shown in the editor.</Overlay>}
                    {firstTab?.loading && <Overlay>Opening…</Overlay>}
                    {review && <AiReview review={review} onAccept={acceptReview} onDiscard={() => { reviewCtrl.current?.abort(); setReview(null); }} onStop={() => reviewCtrl.current?.abort()} />}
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
                          onContextMenu={(e) => { if (gTab && !gTab.binary) { if (groups.focus !== gIdx) setGroups((g) => focus(reconcile(g, openPaths), gIdx)); menu.open(e, editorMenu()); } }}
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
                                  <button onClick={() => setGroups((g) => activateInGroup(reconcile(g, openPaths), gIdx, path))} title={displayPath(path)}>{path.split("/").pop()}{t?.dirty ? " ●" : ""}</button>
                                  <button onClick={() => setGroups((g) => closeInGroup(reconcile(g, openPaths), gIdx, path))} aria-label={`Close ${path} in group ${gIdx + 1}`} className="grid size-5 place-items-center rounded hover:bg-surface-2"><Icon name="x" className="size-3.5" /></button>
                                </div>
                              );
                            })}
                            <div className="flex-1" />
                            <button onClick={() => setGroups((g) => closeGroup(g, gIdx))} aria-label={`Close editor group ${gIdx + 1}`} title="Close Editor Group" className="grid w-8 shrink-0 place-items-center text-muted hover:text-fg"><Icon name="x" className="size-3.5" /></button>
                          </div>
                          <EditorPane minimap={!!layout.minimap} editors={editors} sink={sink} snapshot={snap} onCursor={groups.focus === gIdx ? setCursor : noop} onView={(v) => setGroupView(gIdx, v)} settings={settings} active={sp.active} focused={groups.focus === gIdx} onFocus={() => { if (groups.focus !== gIdx) setGroups((g) => focus(reconcile(g, openPaths), gIdx)); }} />
                          {find && groups.focus === gIdx && gv && gTab && !gTab.binary && <FindWidget key={find.seq} view={gv} replaceOpen={find.replace} active={sp.active} onClose={() => setFind(null)} />}
                          {gTab?.binary && <Overlay>{gTab.path} is a binary file and can&apos;t be shown in the editor.</Overlay>}
                        </div>
                      </div>
                    );
                  })}
                </>
              );
            })()}
            </div>
            {previewOpen && (local || p.preview) && (
              <div className="flex w-1/2 min-w-0 flex-col border-l border-line">
                {local ? <LivePreview client={local.client} root={local.root} dev={dev} onShowTerminal={() => setLayout({ panel: true, panelTab: "terminal" })} /> : p.preview}
              </div>
            )}
          </div>

          {layout.panel && !layout.zen && (
            <>
              <Splitter vertical onDrag={(d) => setLayout({ panelH: clamp(layout.panelH - d, 100, 700) })} />
              <div style={{ height: layout.panelH }} className="flex shrink-0 flex-col border-t border-line">
                <div className="flex h-8 shrink-0 items-center gap-4 px-3 text-[11px] uppercase tracking-wide">
                  {(local ? (["problems", "terminal", "changes", "activity"] as const) : (["problems", "terminal", "changes"] as const)).map((t) => (
                    <button key={t} onClick={() => setLayout({ panelTab: t })} className={`flex h-full items-center gap-1.5 border-b ${layout.panelTab === t ? "border-nv text-fg" : "border-transparent text-muted hover:text-fg"}`}>
                      {t}
                      {t === "problems" && problems.length > 0 && <span className="rounded-full bg-surface-2 px-1.5 normal-case">{problems.length}</span>}
                      {t === "changes" && p.changesCount > 0 && <span className="rounded-full bg-nv px-1.5 text-black">{p.changesCount}</span>}
                    </button>
                  ))}
                  <div className="flex-1" />
                  <button onClick={() => setLayout({ panel: false })} aria-label="Close panel" title={`Close Panel (${MOD}J)`} className="text-muted hover:text-fg"><Icon name="x" className="size-4" /></button>
                </div>
                <div className="flex min-h-0 flex-1 flex-col">
                  {layout.panelTab === "terminal" && p.browserTerminal}
                  {layout.panelTab === "changes" && p.changes}
                  {layout.panelTab === "activity" && local && <ActivityLog client={local.client} root={local.root} />}
                  {layout.panelTab === "problems" && (
                    <ul className="min-h-0 flex-1 overflow-y-auto py-1">
                      {problems.length === 0 && <li className="px-3 text-muted">No problems have been detected in the open files.</li>}
                      {problems.map((x, i) => (
                        <li key={i} className="flex items-center gap-2 px-3 py-0.5 hover:bg-surface">
                          <button onClick={() => { editors.activate(x.path); if (view) setTimeout(() => revealLine(view, x.line), 0); }} className="flex min-w-0 flex-1 items-center gap-2 text-left">
                            <span className={x.severity === "error" ? "text-red-500" : "text-yellow-500"}>{x.severity === "error" ? "⊗" : "⚠"}</span>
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
            <Splitter onDrag={(d) => setLayout({ agentW: clamp(agentW - d, AGENT_MIN, 760) })} />
            <aside aria-label="Agent" style={{ width: agentW }} className="flex min-h-0 shrink-0 flex-col border-l border-line">{agentBody}</aside>
          </>
        )}
        {menu.element}
        {prefs && <IdePrefs page={prefs} onPage={setPrefs} onClose={() => setPrefs(null)} settings={settings} mine={myKeys} commands={commands} mac={mac} />}
        {!agentDocked && sheet && (
          <aside aria-label="Agent" className="panel-in absolute bottom-6 right-0 top-0 z-30 flex w-[min(420px,92%)] flex-col border-l border-line bg-bg shadow-2xl shadow-black/40">{agentBody}</aside>
        )}
      </div>

      {/* Status bar */}
      {layout.zen && <button onClick={() => setLayout({ zen: false })} className="absolute right-3 top-2 z-20 rounded-md border border-line bg-surface px-2 py-1 text-xs text-muted opacity-0 transition-opacity hover:text-fg hover:opacity-100 focus-visible:opacity-100">Exit Zen Mode</button>}
      {!layout.zen && <footer className="flex h-6 shrink-0 items-center gap-3 border-t border-line bg-side px-2 text-xs text-muted">
        <span className="flex items-center gap-1" title={local ? p.ws.local?.path : "Files live in this browser"}><Icon name={local ? "folder" : "layers"} className="size-3.5" />{local ? local.name : "Browser session"}</span>
        <button onClick={() => openPanel("problems")} className="flex items-center gap-2 hover:text-fg" title="Problems">
          <span>⊗ {errors}</span><span>⚠ {warnings}</span>
        </button>
        {git.status?.repo && (
          <button onClick={() => setLayout({ view: "scm" })} className="flex items-center gap-1 hover:text-fg" title="Source Control">
            <Icon name="branch" className="size-3.5" />{git.status.branch ?? "detached"}{git.status.files.length ? "*" : ""}
            {(git.status.ahead > 0 || git.status.behind > 0) && <span>↑{git.status.ahead} ↓{git.status.behind}</span>}
          </button>
        )}
        {dev.state && dev.state.state !== "idle" && (
          <button onClick={() => setLayout({ preview: true })} className={`flex items-center gap-1 hover:text-fg ${dev.state.state === "failed" ? "text-red-500" : ""}`} title={dev.state.command ?? ""}>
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
            <span>{LANGUAGE_LABEL[activeTab.language]}</span>
          </>
        )}
        {corrected && <span className="text-nv-text" title="Autocorrect (undo with Ctrl/Cmd+Z)">Corrected {corrected}</span>}
        <button onClick={() => setLayout({ aiInline: !layout.aiInline })} title={model ? `Inline suggestions with ${model.label}. Tab accepts, Esc dismisses, ${mac ? "⌥" : "Alt+"}\\ asks now.` : "Connect a model in Settings for AI suggestions"} className={`hover:text-fg ${model && layout.aiInline ? "text-nv-text" : ""}`}>
          AI: {!model ? "no model" : layout.aiInline ? model.label : "off"}
        </button>
        <button onClick={() => setLayout({ autoSave: !layout.autoSave })} title="File: Toggle Auto Save" className="hover:text-fg">Auto Save: {layout.autoSave ? "On" : "Off"}</button>
        <button onClick={() => guard(snap.tabs.map((t) => t.path), p.onExit)} title="Leave the IDE layout" className="flex items-center gap-1 hover:text-fg"><Icon name="ide" className="size-3.5" /></button>
      </footer>}

      {palette !== null && (
        <Palette
          initial={palette}
          files={files}
          recent={recent}
          commands={commands}
          shortcutOf={shortcutOf}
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
            if (failed.length) p.onNote(`Not saved: ${failed.join(", ")}. Nothing was closed.`);
            else then?.();
          }}
        />
      )}
      {folderOpen && <OpenFolder onClose={() => setFolderOpen(false)} onNote={p.onNote} />}
      {addFolder && <OpenFolder onClose={() => setAddFolder(false)} onNote={p.onNote} onPick={addToWorkspace} />}
    </div>
  );

}
