// Several cursors at once: add the next match of the selection (Cmd/Ctrl+D) or all of them (Cmd/Ctrl+Shift+L).
import { EditorSelection, type EditorState, type StateCommand } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

/** With only cursors, the first press selects the words they are in. null when there is no word. */
function words(state: EditorState): EditorSelection | null {
  if (!state.selection.ranges.some((r) => r.empty)) return null;
  const ranges = state.selection.ranges.map((r) => (r.empty ? (state.wordAt(r.head) ?? r) : r));
  return ranges.every((r) => r.empty) ? null : EditorSelection.create(ranges, state.selection.mainIndex);
}

const scroll = (pos: number) => EditorView.scrollIntoView(pos, { yMargin: 40 });

export const selectNextMatch: StateCommand = ({ state, dispatch }) => {
  const first = words(state);
  if (first) {
    dispatch(state.update({ selection: first }));
    return true;
  }
  const text = state.sliceDoc(state.selection.main.from, state.selection.main.to);
  if (!text) return false;
  const doc = state.doc.toString();
  const taken = new Set(state.selection.ranges.map((r) => r.from));
  // From the end of the newest selection onwards, then around from the top.
  let at = doc.indexOf(text, state.selection.main.to);
  for (let i = 0; i <= taken.size; i++) {
    if (at < 0) at = doc.indexOf(text);
    if (!taken.has(at)) {
      dispatch(state.update({ selection: state.selection.addRange(EditorSelection.range(at, at + text.length)), effects: scroll(at) }));
      return true;
    }
    at = doc.indexOf(text, at + text.length);
  }
  return false; // every match is selected
};

export const selectAllMatches: StateCommand = ({ state, dispatch }) => {
  const main = (words(state) ?? state.selection).main;
  const text = state.sliceDoc(main.from, main.to);
  if (!text) return false;
  const doc = state.doc.toString();
  const ranges = [];
  let mainIndex = 0;
  for (let at = doc.indexOf(text); at >= 0 && ranges.length < 5000; at = doc.indexOf(text, at + text.length)) {
    if (at === main.from) mainIndex = ranges.length;
    ranges.push(EditorSelection.range(at, at + text.length));
  }
  dispatch(state.update({ selection: EditorSelection.create(ranges, mainIndex) }));
  return true;
};
