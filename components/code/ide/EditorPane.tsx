"use client";
import type { EditorState } from "@codemirror/state";
import { EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "@/components/Icons";
import { Transaction } from "@codemirror/state";
import { applyOptions, filePath, mirrored, setFind, setViewOptions, type Sink } from "@/lib/code/cm";
import type { EditorSettings } from "@/lib/code/editor-settings";
import type { Editors, Snapshot } from "@/lib/code/editors";
import { findMatches, replacementFor, type FindQuery } from "@/lib/code/text";

export type Cursor = { line: number; col: number; selected: number; lines: number };
export type FindRequest = { seq: number; replace: boolean };

type Props = {
  editors: Editors<EditorState>;
  sink: Sink;
  snapshot: Snapshot;
  onCursor: (c: Cursor) => void;
  onView: (v: EditorView | null) => void;
  settings: EditorSettings; // word wrap, whitespace, line numbers, tab size (fonts come in as CSS variables)
  active?: string | null; // the file this pane shows (default: the editor model's active tab)
  onFocus?: () => void; // this pane was clicked or focused (split editors)
  focused?: boolean; // only the focused pane takes keyboard focus when its tab changes
  minimap?: boolean;
};

export function revealLine(view: EditorView, line: number, column = 1) {
  const doc = view.state.doc;
  const l = doc.line(Math.min(Math.max(1, Math.floor(line)), doc.lines));
  const pos = Math.min(l.from + Math.max(0, column - 1), l.to);
  view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "center" }) });
  view.focus();
}

/** One CodeMirror view for the editor group. Each tab's EditorState is swapped in, so its undo history, selection and folds survive. */
export default function EditorPane({ editors, sink, snapshot, onCursor, onView, settings, active: shownPath, onFocus, focused = true, minimap = false }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const shown = useRef<string | null>(null);
  const revealed = useRef(0);
  const frame = useRef(0);
  const cursorCb = useRef(onCursor);
  const onViewCb = useRef(onView);
  useEffect(() => {
    cursorCb.current = onCursor;
  }, [onCursor]);
  useEffect(() => {
    onViewCb.current = onView;
  }, [onView]);

  useEffect(() => {
    const v = new EditorView({ parent: host.current! });
    view.current = v;
    onViewCb.current(v);
    const report = () => {
      if (frame.current) return;
      frame.current = requestAnimationFrame(() => {
        frame.current = 0;
        const s = v.state;
        const head = s.selection.main.head;
        const line = s.doc.lineAt(head);
        cursorCb.current({ line: line.number, col: head - line.from + 1, selected: s.selection.ranges.reduce((n, r) => n + r.to - r.from, 0), lines: s.doc.lines });
      });
    };
    const detach = sink.attach((u) => {
      const path = shown.current;
      if (!path) return;
      const copied = u.transactions.some((tr) => tr.annotation(mirrored));
      if (u.view !== v) {
        // Another pane edited: when it shows this same file, apply the same changes here (this pane keeps its own cursor).
        if (u.docChanged && !copied && u.state.facet(filePath) === path && u.startState.doc.eq(v.state.doc)) {
          v.dispatch({ changes: u.changes, annotations: [mirrored.of(true), Transaction.addToHistory.of(false)] });
        }
        return;
      }
      if (copied) return; // the other pane already stored this edit
      if (u.docChanged) editors.update(path, u.state);
      else if (u.state !== u.startState) editors.remember(path, u.state); // keep selection, diagnostics, folds
      if (u.docChanged || u.selectionSet || u.transactions.some((tr) => tr.effects.length)) report(); // edits, moves, new diagnostics
    });
    return () => {
      detach();
      cancelAnimationFrame(frame.current);
      onViewCb.current(null);
      v.destroy();
    };
  }, [editors, sink]);

  // Editor settings: new tabs get them at creation; the visible one is updated now.
  const { wordWrap, whitespace, lineNumbers, tabSize, stickyScroll, bracketColors, indentGuides } = settings;
  useLayoutEffect(() => {
    setViewOptions({ wordWrap, whitespace, lineNumbers, tabSize, stickyScroll, bracketColors, indentGuides });
    if (view.current && shown.current) applyOptions(view.current);
  }, [wordWrap, whitespace, lineNumbers, tabSize, stickyScroll, bracketColors, indentGuides]);

  // Show the active tab's state; remember the scroll position of the one we leave.
  useLayoutEffect(() => {
    const v = view.current;
    if (!v) return;
    const active = shownPath === undefined ? snapshot.active : shownPath;
    const state = active ? editors.state(active) : undefined;
    if (shown.current && shown.current !== active) editors.scroll.set(shown.current, { top: v.scrollDOM.scrollTop, left: v.scrollDOM.scrollLeft });
    if (!active || !state) {
      shown.current = null;
      return;
    }
    // Same file, same text (e.g. kept in step by mirroring from the other pane): keep this pane's own selection and scroll.
    if (v.state !== state && (shown.current !== active || !v.state.doc.eq(state.doc))) {
      const switched = shown.current !== active;
      v.setState(state);
      applyOptions(v); // a tab made before a settings change gets the current ones
      shown.current = active;
      if (switched) {
        const s = editors.scroll.get(active);
        v.scrollDOM.scrollTop = s?.top ?? 0;
        v.scrollDOM.scrollLeft = s?.left ?? 0;
        if (focused) v.focus();
      }
      const head = state.selection.main.head;
      const line = state.doc.lineAt(head);
      cursorCb.current({ line: line.number, col: head - line.from + 1, selected: 0, lines: state.doc.lines });
    }
    shown.current = active;
    const r = editors.reveal;
    if (r && r.path === active && r.seq !== revealed.current) {
      revealed.current = r.seq;
      revealLine(v, r.line, r.column);
    }
  });

  const currentPath = shownPath !== undefined ? shownPath : snapshot.active;
  return (
    <div className="relative flex min-h-0 flex-1" onFocusCapture={onFocus} onMouseDownCapture={onFocus}>
      <div className="relative min-h-0 flex-1">
        <div ref={host} className="absolute inset-0 overflow-hidden [&_.cm-editor]:h-full" />
      </div>
      {minimap && currentPath && <Minimap viewRef={view} active={currentPath} state={editors.state(currentPath)} />}
    </div>
  );
}

function Minimap({ viewRef, active, state }: { viewRef: React.RefObject<EditorView | null>; active: string; state?: EditorState }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !state) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    const total = Math.min(state.doc.lines, 400);
    const step = Math.max(2, Math.floor(h / Math.max(total, 1)));
    ctx.fillStyle = "rgba(160, 160, 160, 0.35)";
    for (let i = 1; i <= total; i++) {
      const line = state.doc.line(i).text;
      const indent = line.search(/\S/);
      if (indent < 0) continue;
      const x = Math.min(w - 4, Math.floor(indent * 0.8));
      const len = Math.max(2, Math.min(w - x, Math.floor((line.length - indent) * 0.7)));
      ctx.fillRect(x, (i - 1) * Math.min(step, 3), len, 1.5);
    }
  }, [active, state]);

  const jump = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const v = viewRef.current;
    const c = canvasRef.current;
    if (!v || !c) return;
    const rect = c.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    v.scrollDOM.scrollTop = ratio * Math.max(0, v.scrollDOM.scrollHeight - v.scrollDOM.clientHeight);
  };

  return (
    <canvas
      ref={canvasRef}
      width={68}
      height={600}
      aria-label="Code minimap"
      onClick={jump}
      onMouseMove={(e) => e.buttons === 1 && jump(e)}
      className="h-full w-[68px] shrink-0 cursor-pointer border-l border-line bg-bg/60"
    />
  );
}

/** VS Code-style find and replace over the active editor. */
export function FindWidget({ view, replaceOpen, active, onClose }: { view: EditorView; replaceOpen: boolean; active: string | null; onClose: () => void }) {
  const sel = view.state.selection.main;
  const initial = sel.empty ? "" : view.state.sliceDoc(sel.from, sel.to).split("\n")[0].slice(0, 200);
  const [text, setText] = useState(initial);
  const [replace, setReplace] = useState("");
  const [showReplace, setShowReplace] = useState(replaceOpen);
  const [flags, setFlags] = useState({ caseSensitive: false, regex: false, wholeWord: false });
  const [current, setCurrent] = useState(-1);
  const [info, setInfo] = useState<{ count: number; error?: string }>({ count: 0 });
  const input = useRef<HTMLInputElement>(null);
  const query: FindQuery = { text, ...flags };

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  /** Highlight all matches and move to the one at or after `from` (or `index`). */
  function go(q: FindQuery, opts: { from?: number; index?: number; select?: boolean }) {
    const { matches, error } = findMatches(view.state.doc.toString(), q, 5000);
    let i = -1;
    if (matches.length) {
      if (opts.index !== undefined) i = (opts.index + matches.length) % matches.length;
      else {
        i = matches.findIndex((m) => m.from >= (opts.from ?? 0));
        if (i < 0) i = 0;
      }
    }
    const m = matches[i];
    view.dispatch({
      effects: [setFind.of({ query: q, current: i }), ...(m ? [EditorView.scrollIntoView(m.from, { y: "center" })] : [])],
      selection: m && opts.select ? EditorSelection.single(m.from, m.to) : undefined,
    });
    setCurrent(i);
    setInfo({ count: matches.length, error });
    return matches;
  }

  // Re-apply when the query, flags or tab change.
  useEffect(() => {
    const id = requestAnimationFrame(() => go(query, { from: view.state.selection.main.from, select: true }));
    return () => cancelAnimationFrame(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, flags.caseSensitive, flags.regex, flags.wholeWord, active]);

  useEffect(() => () => { view.dispatch({ effects: setFind.of(null) }); }, [view]);

  const step = (dir: 1 | -1) => go(query, { index: current + dir, select: true });

  function replaceOne() {
    const { matches } = findMatches(view.state.doc.toString(), query, 5000);
    const m = matches[current];
    if (!m) return;
    const insert = replacementFor(view.state.sliceDoc(m.from, m.to), query, replace);
    view.dispatch({ changes: { from: m.from, to: m.to, insert }, userEvent: "input.replace" });
    go(query, { from: m.from + insert.length, select: true });
  }

  function replaceAll() {
    const { matches } = findMatches(view.state.doc.toString(), query, 50_000);
    if (!matches.length) return;
    view.dispatch({ changes: matches.map((m) => ({ from: m.from, to: m.to, insert: replacementFor(view.state.sliceDoc(m.from, m.to), query, replace) })), userEvent: "input.replace.all" });
    go(query, { from: 0 });
  }

  const close = () => {
    view.dispatch({ effects: setFind.of(null) });
    onClose();
    view.focus();
  };
  const toggle = (k: keyof typeof flags, label: string, title: string) => (
    <button onClick={() => setFlags((f) => ({ ...f, [k]: !f[k] }))} aria-pressed={flags[k]} title={title} className={`grid h-5 min-w-5 place-items-center rounded px-0.5 font-mono text-[11px] ${flags[k] ? "bg-nv/30 text-fg outline outline-1 outline-nv" : "text-muted hover:bg-surface-2"}`}>{label}</button>
  );
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); close(); }
    else if (e.key === "Enter" && e.target === input.current) { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
  };

  return (
    <div role="search" onKeyDown={keys} className="absolute right-4 top-0 z-10 flex gap-1 rounded-b-md border border-t-0 border-line bg-surface p-1 shadow-lg">
      <button onClick={() => setShowReplace((s) => !s)} aria-label="Toggle replace" title="Toggle Replace" className="grid w-5 place-items-start pt-1 text-muted hover:text-fg"><Icon name="chevronRight" className={`size-3.5 transition-transform ${showReplace ? "rotate-90" : ""}`} /></button>
      <div className="space-y-1">
        <div className="flex items-center gap-1">
          <div className="flex h-6 w-56 items-center rounded border border-line bg-bg pr-1 focus-within:border-nv">
            <input ref={input} value={text} onChange={(e) => setText(e.target.value)} placeholder="Find" aria-label="Find" className="min-w-0 flex-1 bg-transparent px-1.5 text-[13px] outline-none" />
            {toggle("caseSensitive", "Aa", "Match Case")}
            {toggle("wholeWord", "ab", "Match Whole Word")}
            {toggle("regex", ".*", "Use Regular Expression")}
          </div>
          <span className={`w-20 shrink-0 text-xs ${info.error || (text && !info.count) ? "text-danger" : "text-muted"}`} title={info.error}>
            {info.error ? "Invalid" : !text ? "" : info.count ? `${current + 1} of ${info.count}${info.count >= 5000 ? "+" : ""}` : "No results"}
          </span>
          <button onClick={() => step(-1)} disabled={!info.count} aria-label="Previous match" title="Previous Match (Shift+Enter)" className="grid size-5 place-items-center rounded text-muted hover:bg-surface-2 disabled:opacity-40"><Icon name="arrowUp" className="size-3.5" /></button>
          <button onClick={() => step(1)} disabled={!info.count} aria-label="Next match" title="Next Match (Enter)" className="grid size-5 place-items-center rounded text-muted hover:bg-surface-2 disabled:opacity-40"><Icon name="arrowUp" className="size-3.5 rotate-180" /></button>
          <button onClick={close} aria-label="Close find" title="Close (Escape)" className="grid size-5 place-items-center rounded text-muted hover:bg-surface-2"><Icon name="x" className="size-3.5" /></button>
        </div>
        {showReplace && (
          <div className="flex items-center gap-1">
            <input value={replace} onChange={(e) => setReplace(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (e.metaKey || e.ctrlKey) replaceAll(); else replaceOne(); } }} placeholder="Replace" aria-label="Replace" className="h-6 w-56 rounded border border-line bg-bg px-1.5 text-[13px] outline-none focus:border-nv" />
            <button onClick={replaceOne} disabled={!info.count} title="Replace (Enter)" className="rounded px-1.5 text-xs text-muted hover:bg-surface-2 disabled:opacity-40">Replace</button>
            <button onClick={replaceAll} disabled={!info.count} title="Replace All (Ctrl/Cmd+Enter)" className="rounded px-1.5 text-xs text-muted hover:bg-surface-2 disabled:opacity-40">All</button>
          </div>
        )}
      </div>
    </div>
  );
}
