// What helps you see the structure of code: brackets coloured by depth, indent guides, and the lines you are inside kept
// at the top while you scroll. All of it looks only at the part on screen.
import { indentUnit, syntaxTree } from "@codemirror/language";
import { RangeSetBuilder, type EditorState, type Extension, type Text } from "@codemirror/state";
import { Decoration, ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from "@codemirror/view";
import { highlightTree, type Highlighter } from "@lezer/highlight";
import type { SyntaxNode } from "@lezer/common";

// ---------------------------------------------------------------- brackets

const OPEN = new Set(["(", "[", "{"]);
const CLOSE = new Set([")", "]", "}"]);
const COLORS = 3;

function hasBracket(node: SyntaxNode): boolean {
  for (let c = node.firstChild, i = 0; c && i < 12; c = c.nextSibling, i++) if (OPEN.has(c.name)) return true;
  return false;
}

/** The brackets in a range with how deeply they are nested. Works for languages whose parser knows brackets. */
export function bracketDepths(state: EditorState, from: number, to: number): { from: number; depth: number }[] {
  const out: { from: number; depth: number }[] = [];
  const depthOf = new Map<string, number>(); // by the node that owns the brackets
  syntaxTree(state).iterate({
    from,
    to,
    enter: (n) => {
      if (!OPEN.has(n.name) && !CLOSE.has(n.name)) return;
      const owner = n.node.parent;
      if (!owner) return;
      const key = `${owner.name}:${owner.from}:${owner.to}`;
      let depth = depthOf.get(key);
      if (depth === undefined) {
        depth = 0;
        for (let p = owner.parent; p; p = p.parent) if (hasBracket(p)) depth++;
        depthOf.set(key, depth);
      }
      out.push({ from: n.from, depth });
    },
  });
  return out;
}

const bracketMarks = Array.from({ length: COLORS }, (_, i) => Decoration.mark({ class: `cm-bracket-${i}` }));

const onScreen = (build: (view: EditorView) => DecorationSet) => ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) {
    this.decorations = build(view);
  }
  update(u: ViewUpdate) {
    if (u.docChanged || u.viewportChanged || syntaxTree(u.state) !== syntaxTree(u.startState) || u.state.facet(indentUnit) !== u.startState.facet(indentUnit)) this.decorations = build(u.view);
  }
}, { decorations: (p) => p.decorations });

export const bracketColors: Extension = onScreen((view) => {
  const b = new RangeSetBuilder<Decoration>();
  let last = -1;
  for (const { from, to } of view.visibleRanges) {
    for (const x of bracketDepths(view.state, from, to)) {
      if (x.from <= last) continue; // ranges can touch
      last = x.from;
      b.add(x.from, x.from + 1, bracketMarks[x.depth % COLORS]);
    }
  }
  return b.finish();
});

// ---------------------------------------------------------------- indentation

/** Width of the white space a line starts with, in columns; null for a blank line. */
export function indentOf(text: string, tabSize: number): number | null {
  let n = 0;
  for (const ch of text) {
    if (ch === " ") n++;
    else if (ch === "\t") n += tabSize - (n % tabSize);
    else return n;
  }
  return null;
}

const LOOK = 200; // lines to look past blank ones

/** A blank line shows the guides of the block it is in: the smaller indent of the text above and below. */
export function guideWidth(doc: Text, line: number, tabSize: number): number {
  const own = indentOf(doc.line(line).text, tabSize);
  if (own !== null) return own;
  const near = (step: 1 | -1) => {
    for (let n = line + step, i = 0; n >= 1 && n <= doc.lines && i < LOOK; n += step, i++) {
      const w = indentOf(doc.line(n).text, tabSize);
      if (w !== null) return w;
    }
    return 0;
  };
  return Math.min(near(-1), near(1));
}

export const indentGuides: Extension = onScreen((view) => {
  const b = new RangeSetBuilder<Decoration>();
  const { state } = view;
  const unit = state.facet(indentUnit);
  const step = unit[0] === "\t" ? state.tabSize : unit.length;
  let last = 0;
  for (const { from, to } of view.visibleRanges) {
    for (let n = Math.max(last + 1, state.doc.lineAt(from).number); n <= state.doc.lineAt(to).number; n++) {
      last = n;
      const width = Math.ceil(guideWidth(state.doc, n, state.tabSize) / step) * step;
      if (width) b.add(state.doc.line(n).from, state.doc.line(n).from, Decoration.line({ class: "cm-guides", attributes: { style: `--guide-step:${step}ch;--guide-width:${width}ch` } }));
    }
  }
  return b.finish();
});

// ---------------------------------------------------------------- sticky scroll

const STICKY_MAX = 5;
const STICKY_LOOK = 3000; // lines upwards

/** The lines that open the blocks around `line`, outermost first: the ones above it with less and less indentation. */
export function enclosingLines(doc: Text, line: number, tabSize: number): number[] {
  if (line > doc.lines) return [];
  let width = guideWidth(doc, line, tabSize);
  const out: number[] = [];
  for (let n = line - 1; n >= 1 && width > 0 && line - n < STICKY_LOOK; n--) {
    const text = doc.line(n).text;
    const w = indentOf(text, tabSize);
    if (w === null || w > width || (w === width && !out.length)) continue;
    // ") {" ends a heading that began higher up at the same indentation: that line says more.
    if (w === width) {
      if (/^\s*[)\]]/.test(doc.line(out[0]).text) && !/^\s*[)\]}]/.test(text)) out[0] = n;
      continue;
    }
    if (/^\s*(\/\/|#(?!\w)|\*|\/\*|<!--)/.test(text)) continue; // comments are not blocks
    out.unshift(n);
    width = w;
  }
  return out;
}

/** The heading lines to keep on screen when `lineAt(i)` is the line drawn i rows below the top edge. */
export function stickyLines(doc: Text, lineAt: (row: number) => number, tabSize: number, max = STICKY_MAX): number[] {
  let shown: number[] = [];
  for (let row = 0; row < max; row++) {
    const top = lineAt(row);
    const around = enclosingLines(doc, top, tabSize).filter((n) => n < top);
    if (around.length <= row) break;
    shown = around.slice(0, row + 1);
  }
  return shown;
}

export function stickyScroll(highlighter: Highlighter): Extension {
  return ViewPlugin.fromClass(class {
    dom: HTMLElement;
    lines = "";
    view: EditorView;
    scrolled = () => this.measure();
    constructor(view: EditorView) {
      this.view = view;
      this.dom = document.createElement("div");
      this.dom.className = "cm-sticky";
      this.dom.setAttribute("aria-hidden", "true"); // the same lines are in the text
      view.dom.appendChild(this.dom);
      view.scrollDOM.addEventListener("scroll", this.scrolled, { passive: true });
      this.measure();
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.geometryChanged || syntaxTree(u.state) !== syntaxTree(u.startState)) {
        this.lines = "";
        this.measure();
      }
    }
    measure() {
      this.view.requestMeasure({
        key: this,
        read: (view) => {
          const { doc, tabSize } = view.state;
          const top = view.scrollDOM.scrollTop - view.documentPadding.top;
          const gutters = view.dom.querySelector<HTMLElement>(".cm-gutters")?.offsetWidth ?? 0;
          const lines = top <= 0 ? [] : stickyLines(doc, (row) => doc.lineAt(view.lineBlockAtHeight(top + (row + 0.5) * view.defaultLineHeight).from).number, tabSize);
          return { lines, gutters, left: view.scrollDOM.scrollLeft };
        },
        write: ({ lines, gutters, left }, view) => {
          const key = `${lines.join()}|${gutters}|${left}`;
          if (key === this.lines) return;
          this.lines = key;
          this.dom.replaceChildren(...lines.map((n) => this.row(view, n, gutters, left)));
          this.dom.style.display = lines.length ? "" : "none";
        },
      });
    }
    row(view: EditorView, n: number, gutters: number, left: number): HTMLElement {
      const line = view.state.doc.line(n);
      const row = document.createElement("div");
      row.className = "cm-sticky-line";
      const num = row.appendChild(document.createElement("span"));
      num.className = "cm-sticky-number";
      num.style.width = `${gutters}px`;
      num.textContent = String(n);
      const code = row.appendChild(document.createElement("span"));
      code.className = "cm-sticky-code";
      const text = code.appendChild(document.createElement("span"));
      text.style.marginLeft = `${-left}px`;
      const end = Math.min(line.to, line.from + 400);
      let at = line.from;
      highlightTree(syntaxTree(view.state), highlighter, (from, to, classes) => {
        if (from > at) text.append(view.state.sliceDoc(at, from));
        const span = text.appendChild(document.createElement("span"));
        span.className = classes;
        span.textContent = view.state.sliceDoc(Math.max(from, at), to);
        at = to;
      }, line.from, end);
      if (at < end) text.append(view.state.sliceDoc(at, end));
      row.addEventListener("mousedown", (e) => {
        e.preventDefault();
        const around = enclosingLines(view.state.doc, n, view.state.tabSize).length;
        view.dispatch({ selection: { anchor: line.from + (indentOf(line.text, 1) ?? 0) } });
        view.scrollDOM.scrollTop = view.lineBlockAt(line.from).top + view.documentPadding.top - around * view.defaultLineHeight;
        view.focus();
      });
      return row;
    }
    destroy() {
      this.view.scrollDOM.removeEventListener("scroll", this.scrolled);
      this.dom.remove();
    }
  });
}
