// Breakpoints beside the line numbers (click to add or remove) and the line the debugger is stopped at.
import { RangeSet, StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import type { Point } from "@/local/debug";
import { Decoration, EditorView, gutter, GutterMarker } from "@codemirror/view";

/** What a breakpoint does besides stopping: only when a condition holds, from the nth time on, or print instead. */
export type PointInfo = Omit<Point, "line">;
class Dot extends GutterMarker {
  readonly elementClass: string;
  readonly info: PointInfo;
  constructor(info: PointInfo) {
    super();
    this.info = info;
    this.elementClass = `cm-breakpoint${info.off ? " cm-breakpoint-off" : info.log ? " cm-breakpoint-log" : info.condition || info.hits ? " cm-breakpoint-if" : ""}`;
  }
  eq(other: Dot) {
    return JSON.stringify(this.info) === JSON.stringify(other.info);
  }
  toDOM() {
    const dot = document.createElement("span");
    dot.title = pointTitle(this.info);
    return dot;
  }
}
const DOT = new Dot({});
export const pointTitle = (i: PointInfo) => [i.off ? "Turned off" : i.log ? `Prints: ${i.log}` : "Stops here", i.condition && `when ${i.condition}`, i.hits && `from time ${i.hits} on`].filter(Boolean).join(" ");

/** Stored breakpoints made safe. Older ones were just line numbers. */
export function cleanPoints(raw: unknown): Point[] {
  return (Array.isArray(raw) ? raw : []).flatMap((x: unknown): Point[] => {
    if (typeof x === "number") return Number.isInteger(x) && x > 0 ? [{ line: x }] : [];
    const p = x as Partial<Point> | null;
    if (!p || !Number.isInteger(p.line) || p.line! < 1) return [];
    const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 1000) : undefined);
    const out: Point = { line: p.line!, condition: text(p.condition), log: text(p.log), hits: Number.isInteger(p.hits) && p.hits! > 1 ? p.hits : undefined, off: p.off === true || undefined };
    return [JSON.parse(JSON.stringify(out)) as Point]; // without the empty ones
  });
}

const toggle = StateEffect.define<number>({ map: (pos, m) => m.mapPos(pos) }); // the start of a line
/** Sets what the breakpoint at the start of a line does; null removes it. */
const put = StateEffect.define<{ pos: number; info: PointInfo | null }>({ map: (v, m) => ({ ...v, pos: m.mapPos(v.pos) }) });
export const putBreakpoint = (state: EditorState, line: number, info: PointInfo | null) => put.of({ pos: state.doc.line(Math.max(1, Math.min(line, state.doc.lines))).from, info });
export const setBreakpoints = StateEffect.define<number[]>(); // line numbers
/** The line the program is stopped at, or null. */
export const setStopped = StateEffect.define<number | null>();

const lineStart = (state: EditorState, n: number) => (n >= 1 && n <= state.doc.lines ? state.doc.line(n).from : null);

export const breakpointField = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(set, tr) {
    // Breakpoints move with their lines and go with a deleted line; lines joined together keep one.
    let next = set;
    if (tr.docChanged && set.size) next = marks(points(set).flatMap(({ pos, info }) => {
      const { to } = tr.startState.doc.lineAt(pos);
      let gone = false;
      tr.changes.iterChangedRanges((a, b) => { if (a <= pos && b >= to && b > a) gone = true; }); // the whole line was deleted
      return gone && to > pos ? [] : [{ pos: tr.state.doc.lineAt(tr.changes.mapPos(pos, 1)).from, info }];
    }));
    for (const e of tr.effects) {
      if (e.is(setBreakpoints)) next = marks(e.value.flatMap((n) => { const pos = lineStart(tr.state, n); return pos === null ? [] : [{ pos, info: {} }]; }));
      if (e.is(toggle)) {
        const all = points(next);
        next = marks(all.some((p) => p.pos === e.value) ? all.filter((p) => p.pos !== e.value) : [...all, { pos: e.value, info: {} }]);
      }
      if (e.is(put)) next = marks([...points(next).filter((p) => p.pos !== e.value.pos), ...(e.value.info ? [{ pos: e.value.pos, info: e.value.info }] : [])]);
    }
    return next;
  },
});
type Placed = { pos: number; info: PointInfo };
const points = (set: RangeSet<GutterMarker>): Placed[] => {
  const out: Placed[] = [];
  for (const it = set.iter(); it.value; it.next()) out.push({ pos: it.from, info: (it.value as Dot).info });
  return out;
};
const marks = (list: Placed[]) => RangeSet.of([...new Map(list.map((p) => [p.pos, p])).values()].sort((a, b) => a.pos - b.pos).map((p) => new Dot(p.info).range(p.pos)));

export const breakpointsIn = (state: EditorState): Point[] => points(state.field(breakpointField, false) ?? RangeSet.empty).map((p) => ({ line: state.doc.lineAt(p.pos).number, ...p.info }));
export const breakpointLines = (state: EditorState): number[] => breakpointsIn(state).map((p) => p.line);
export const toggleBreakpoint = (view: EditorView, line = view.state.doc.lineAt(view.state.selection.main.head)) => view.dispatch({ effects: toggle.of(line.from) });

const STOPPED = Decoration.line({ class: "cm-stopped-line" });
const stoppedField = StateField.define<number | null>({
  create: () => null,
  update: (v, tr) => tr.effects.reduce((n, e) => (e.is(setStopped) ? e.value : n), v),
  provide: (f) => EditorView.decorations.from(f, (n) => (view) => {
    const at = n === null ? null : lineStart(view.state, n);
    return at === null ? Decoration.none : Decoration.set([STOPPED.range(at)]);
  }),
});

/** For files the debugger can run. */
export const CAN_DEBUG = /\.(js|mjs|cjs|ts|mts)$/i;
/** `saved`: the breakpoints this file already has. */
export const debugExtensions = (path: string, saved: unknown = []): Extension[] => (!CAN_DEBUG.test(path) ? [] : [
  breakpointField.init((state) => marks(cleanPoints(saved).flatMap(({ line, ...info }) => { const pos = lineStart(state, line); return pos === null ? [] : [{ pos, info }]; }))),
  stoppedField,
  gutter({
    class: "cm-breakpoint-gutter",
    markers: (v) => v.state.field(breakpointField),
    initialSpacer: () => DOT,
    domEventHandlers: { mousedown: (view, line, e) => (e as MouseEvent).button === 0 && (toggleBreakpoint(view, view.state.doc.lineAt(line.from)), true) },
  }),
]);
