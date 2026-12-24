// Editing commands VS Code has and CodeMirror doesn't: sort, join and tidy lines, change case, grow and shrink the selection.
import { selectParentSyntax } from "@codemirror/commands";
import { EditorSelection, type EditorState, type StateCommand, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

/** The whole lines each selection touches; the whole file when nothing is selected. */
function blocks(state: EditorState): { from: number; to: number }[] {
  const picked = state.selection.ranges.filter((r) => !r.empty);
  if (!picked.length) return [{ from: 0, to: state.doc.length }];
  const out: { from: number; to: number }[] = [];
  for (const r of picked) {
    const from = state.doc.lineAt(r.from).from;
    const last = state.doc.lineAt(r.to);
    const to = last.from === r.to && r.to > r.from ? last.from - 1 : last.to; // a selection ending at a line's start leaves that line out
    if (out.length && from <= out[out.length - 1].to) out[out.length - 1].to = Math.max(to, out[out.length - 1].to);
    else out.push({ from, to });
  }
  return out;
}

const onLines = (change: (lines: string[]) => string[]): StateCommand => ({ state, dispatch }) => {
  const changes = blocks(state).flatMap(({ from, to }) => {
    let text = state.sliceDoc(from, to);
    const tail = to === state.doc.length && text.endsWith("\n") ? "\n" : ""; // the empty last line stays last
    if (tail) text = text.slice(0, -1);
    const next = change(text.split("\n")).join("\n") + tail;
    return next === text + tail ? [] : [{ from, to, insert: next }];
  });
  if (!changes.length) return false;
  const set = state.changes(changes);
  const selection = state.selection.main.empty ? undefined : EditorSelection.create(blocks(state).map((b) => EditorSelection.range(set.mapPos(b.from, -1), set.mapPos(b.to, 1))));
  dispatch(state.update({ changes: set, selection, scrollIntoView: true, userEvent: "input" }));
  return true;
};

const compare = new Intl.Collator(undefined, { numeric: true }).compare;
export const sortAscending = onLines((l) => [...l].sort(compare));
export const sortDescending = onLines((l) => [...l].sort((a, b) => compare(b, a)));
export const removeDuplicates = onLines((l) => [...new Set(l)]);
export const trimLines = onLines((l) => l.map((x) => x.replace(/[ \t]+$/, "")));

/** Joins the selected lines, or the current line with the next, with one space between them. */
export const joinLines: StateCommand = ({ state, dispatch }) => {
  const spec: TransactionSpec = state.changeByRange((r) => {
    const first = state.doc.lineAt(r.from).number;
    const last = Math.min(state.doc.lines, Math.max(first + 1, state.doc.lineAt(r.to).number));
    const start = state.doc.line(first);
    const parts = Array.from({ length: last - first }, (_, i) => state.doc.line(first + 1 + i).text.trim()).filter(Boolean);
    const from = start.from + start.text.trimEnd().length;
    const changes = last > first ? { from, to: state.doc.line(last).to, insert: (from > start.from ? parts.map((x) => ` ${x}`) : parts).join(from > start.from ? "" : " ") } : [];
    const set = state.changes(changes);
    return { changes: set, range: r.empty ? EditorSelection.cursor(from) : EditorSelection.range(start.from, set.mapPos(r.to, 1)) };
  });
  const tr = state.update(spec, { userEvent: "input", scrollIntoView: true });
  if (!tr.docChanged) return false;
  dispatch(tr);
  return true;
};

export type Case = "upper" | "lower" | "title" | "camel" | "snake" | "kebab";
const words = (s: string) => s.replace(/([\p{Ll}\d])(\p{Lu})/gu, "$1 $2").replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2").split(/[\s_-]+/).filter(Boolean);
const capital = (w: string) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();

export function changeCase(text: string, to: Case): string {
  switch (to) {
    case "upper": return text.toUpperCase();
    case "lower": return text.toLowerCase();
    case "title": return text.replace(/[\p{L}\p{N}']+/gu, capital);
    // Names: each line is one name, so its indentation and line breaks stay.
    case "camel": case "snake": case "kebab":
      return text.replace(/[^\s](?:[^\n]*[^\s])?/g, (name) => (to === "camel" ? words(name).map((w, i) => (i ? capital(w) : w.toLowerCase())).join("") : words(name).map((w) => w.toLowerCase()).join(to === "snake" ? "_" : "-")));
  }
}

/** Changes the case of the selection, or of the word at each cursor. */
export const caseCommand = (to: Case): StateCommand => ({ state, dispatch }) => {
  const spec = state.changeByRange((r) => {
    const at = r.empty ? state.wordAt(r.head) : r;
    if (!at) return { range: r };
    const insert = changeCase(state.sliceDoc(at.from, at.to), to);
    return { changes: { from: at.from, to: at.to, insert }, range: r.empty ? EditorSelection.cursor(Math.min(r.head, at.from + insert.length)) : EditorSelection.range(at.from, at.from + insert.length) };
  });
  dispatch(state.update(spec, { userEvent: "input" }));
  return true;
};

// Selections before each growth, so shrinking goes back the way it came.
const grown = new WeakMap<EditorView, { before: EditorSelection; after: EditorSelection; doc: unknown }[]>();

export function expandSelection(view: EditorView): boolean {
  const before = view.state.selection;
  const word = before.main.empty ? view.state.wordAt(before.main.head) : null;
  if (word) view.dispatch({ selection: EditorSelection.create([word]) });
  else if (!selectParentSyntax(view)) {
    if (before.main.from === 0 && before.main.to === view.state.doc.length) return false;
    view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
  }
  const list = grown.get(view) ?? [];
  const linked = list.length > 0 && list[list.length - 1].after.eq(before) && list[list.length - 1].doc === view.state.doc;
  grown.set(view, [...(linked ? list : []), { before, after: view.state.selection, doc: view.state.doc }]);
  return true;
}

export function shrinkSelection(view: EditorView): boolean {
  const last = grown.get(view)?.pop();
  if (!last || last.doc !== view.state.doc || !last.after.eq(view.state.selection)) return false;
  view.dispatch({ selection: last.before, scrollIntoView: true });
  return true;
}
