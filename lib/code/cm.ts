// CodeMirror setup for the IDE: one EditorState per open file (undo history, selection and folds survive tab
// switches), language support, instant local diagnostics and completions, and find highlighting.
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { css, cssLanguage } from "@codemirror/lang-css";
import { autoCloseTags, html, htmlLanguage } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { bracketMatching, ensureSyntaxTree, foldGutter, foldKeymap, HighlightStyle, indentOnInput, indentUnit, syntaxHighlighting } from "@codemirror/language";
import { linter, lintGutter, lintKeymap, type Diagnostic } from "@codemirror/lint";
import { Annotation, Compartment, EditorState, Facet, Prec, StateEffect, StateField, type Extension, type Range } from "@codemirror/state";
import { debugExtensions } from "./breakpoints";
import { lineMarks, type LineMark } from "./changes";
import { Decoration, gutter, GutterMarker, drawSelection, dropCursor, EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, highlightWhitespace, keymap, lineNumbers, rectangularSelection, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import type { StateAdapter } from "./editors";
import { SERVED, serviceErrors, serviceExtensions, type ServiceRef } from "./service";
import { assistExtensions, type AssistHooks } from "./ghost";
import { selectAllMatches, selectNextMatch } from "./multi";
import { bracketColors, indentGuides, stickyScroll } from "./scenery";
import { emmetCompletions, webCompletions, webDiagnostics, webHoverBox } from "./web-editor";
import { webLanguage } from "./weblang";
import { languageName, lateLanguage, pythonLibrary, serverKnows } from "./languages";
import { readEditorSettings } from "./editor-settings";
import { autoSpacing } from "./spacing";
import { snippetSource } from "./snippets";
import { detectIndent, detectLanguage, findMatches, type FindQuery, type LanguageId } from "./text";

const theme = EditorView.theme({
  "&": { height: "100%", backgroundColor: "var(--bg)", color: "var(--fg)", fontSize: "var(--ed-font-size, 13.5px)" },
  ".cm-scroller": { fontFamily: "var(--ed-font, var(--font-mono))", lineHeight: "var(--ed-line-height, 1.6)", overflow: "auto" },
  ".cm-content": { caretColor: "var(--nv-text)", padding: "8px 0" },
  ".cm-cursor": { borderLeftColor: "var(--nv-text)" },
  ".cm-gutters": { backgroundColor: "var(--bg)", color: "var(--faint)", border: "none" },
  // See-through, because the selection is drawn behind the text; and selected code keeps its own colours.
  ".cm-activeLine": { backgroundColor: "color-mix(in srgb, var(--fg) 5%, transparent)" },
  ".cm-line::selection, .cm-line ::selection": { color: "inherit !important", backgroundColor: "transparent !important" },
  ".cm-activeLineGutter": { backgroundColor: "var(--surface)", color: "var(--fg)" },
  "&.cm-focused": { outline: "none" },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": { backgroundColor: "rgba(118,185,0,0.28) !important" },
  ".cm-breakpoint-gutter": { width: "16px", cursor: "pointer" },
  ".cm-breakpoint-gutter .cm-gutterElement:hover": { background: "radial-gradient(circle, color-mix(in srgb, var(--danger) 45%, transparent) 4px, transparent 5px)" },
  ".cm-breakpoint": { background: "radial-gradient(circle, var(--danger) 4.5px, transparent 5.5px) !important" },
  ".cm-breakpoint-if": { background: "radial-gradient(circle, var(--bg) 1.5px, var(--danger) 2px 4.5px, transparent 5.5px) !important" },
  ".cm-breakpoint-log": { background: "linear-gradient(45deg, transparent 34%, var(--danger) 34% 66%, transparent 66%) center / 11px 11px no-repeat !important" },
  ".cm-breakpoint-off": { background: "radial-gradient(circle, transparent 3px, var(--faint) 3.5px 4.5px, transparent 5.5px) !important" },
  ".cm-stopped-line": { backgroundColor: "rgba(250, 200, 40, 0.22) !important" },
  ".cm-change-gutter": { width: "3px", marginLeft: "4px" },
  ".cm-change-gutter .cm-gutterElement": { padding: "0" },
  ".cm-change-added": { backgroundColor: "var(--nv)" },
  ".cm-change-changed": { backgroundColor: "#3b82f6" },
  ".cm-change-deleted": { borderBottom: "3px solid var(--danger)" },
  ".cm-foldGutter span": { color: "var(--faint)" },
  ".cm-find-match": { backgroundColor: "rgba(250, 200, 40, 0.25)", borderRadius: "2px" },
  ".cm-find-current": { backgroundColor: "rgba(250, 160, 20, 0.55)", outline: "1px solid rgba(250,160,20,0.9)" },
  ".cm-tooltip": { backgroundColor: "var(--surface)", border: "1px solid var(--line)", color: "var(--fg)", borderRadius: "8px" },
  ".cm-tooltip-autocomplete ul li[aria-selected]": { backgroundColor: "var(--surface-2)", color: "var(--fg)" },
  ".cm-diagnostic-error": { borderLeftColor: "#ef4444" },
  ".cm-lintRange-error": { backgroundImage: "none", textDecoration: "underline wavy #ef4444", textUnderlineOffset: "3px" },
  ".cm-hover-info": { maxWidth: "36rem", maxHeight: "16rem", overflow: "auto", padding: "8px 10px", fontSize: "12.5px", lineHeight: "1.5" },
  ".cm-hover-info code": { whiteSpace: "pre-wrap", fontFamily: "var(--ed-font, var(--font-mono))" },
  ".cm-hover-info p": { marginTop: "6px", color: "var(--muted)", whiteSpace: "pre-wrap" },
  ".cm-completionInfo": { maxWidth: "24rem", overflowWrap: "anywhere", whiteSpace: "pre-wrap", padding: "8px 10px", fontSize: "12.5px" },
  ".cm-hover-info b": { color: "var(--nv-text)" },
  ".cm-bracket-0, .cm-bracket-0 *": { color: "var(--syn-str)" },
  ".cm-bracket-1, .cm-bracket-1 *": { color: "var(--syn-type)" },
  ".cm-bracket-2, .cm-bracket-2 *": { color: "var(--syn-fn)" },
  ".cm-agent-line": { backgroundColor: "color-mix(in srgb, var(--nv) 9%, transparent)" },
  ".cm-agent-caret": { display: "inline-block", width: "2px", height: "1.15em", marginLeft: "1px", verticalAlign: "text-bottom", backgroundColor: "var(--nv)" },
  ".cm-looked-at": { backgroundColor: "color-mix(in srgb, var(--nv) 18%, transparent)" },
  ".cm-guides": { backgroundImage: "repeating-linear-gradient(to right, var(--line) 0 1px, transparent 1px var(--guide-step))", backgroundSize: "var(--guide-width) 100%", backgroundPosition: "6px 0", backgroundRepeat: "no-repeat" },
  ".cm-sticky": { position: "absolute", top: "0", left: "0", right: "0", zIndex: "5", backgroundColor: "var(--bg)", borderBottom: "1px solid var(--line)", boxShadow: "0 4px 8px -6px rgba(0,0,0,0.5)", fontFamily: "var(--ed-font, var(--font-mono))", lineHeight: "var(--ed-line-height, 1.6)", overflow: "hidden" },
  ".cm-sticky-line": { display: "flex", cursor: "pointer", whiteSpace: "pre", tabSize: "inherit" },
  ".cm-sticky-line:hover": { backgroundColor: "var(--surface)" },
  ".cm-sticky-number": { flexShrink: "0", textAlign: "right", paddingRight: "28px", boxSizing: "border-box", color: "var(--faint)" },
  ".cm-sticky-code": { flex: "1", overflow: "hidden", paddingLeft: "6px" },
  ".cm-ghost": { color: "var(--faint)", opacity: "0.75", whiteSpace: "pre", fontStyle: "italic" },
  ".cm-diagnosticAction": { backgroundColor: "var(--nv)", color: "#000", borderRadius: "4px", padding: "1px 6px", marginLeft: "8px" },
});

const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.operatorKeyword, t.modifier, t.controlKeyword], color: "var(--syn-kw)" },
  { tag: [t.string, t.special(t.string), t.regexp], color: "var(--syn-str)" },
  { tag: [t.number, t.bool, t.null, t.atom], color: "var(--syn-num)" },
  { tag: [t.comment, t.lineComment, t.blockComment], color: "var(--faint)", fontStyle: "italic" },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.definition(t.function(t.variableName))], color: "var(--syn-fn)" },
  { tag: [t.typeName, t.className, t.tagName, t.heading], color: "var(--syn-type)" },
  { tag: [t.attributeName, t.propertyName], color: "var(--syn-attr)" },
]);

function languageSupport(path: string, lang: LanguageId): Extension[] {
  switch (lang) {
    case "javascript": return [javascript()];
    case "jsx": return [javascript({ jsx: true })];
    case "typescript": return [javascript({ typescript: true })];
    case "tsx": return [javascript({ jsx: true, typescript: true })];
    // Suggestions for these come from their language service (web-editor.ts); scripts and styles in a page keep their own.
    case "html": return [htmlLanguage, autoCloseTags, javascript().support, css().support];
    case "xml": return [html()];
    case "css": case "scss": return [cssLanguage];
    case "json": return [json()];
    case "markdown": return [markdown()];
    case "python": return [python()];
    default: return [lateLanguage(path, lang)];
  }
}

const sticky = stickyScroll(highlight);

const CHECKED: LanguageId[] = ["javascript", "jsx", "typescript", "tsx", "css", "scss", "python"];

/** Syntax errors the parser found, for languages whose parser reports them. Instant and local: no model, no network. */
export function syntaxErrors(state: EditorState, lang: LanguageId): Diagnostic[] {
  if (!CHECKED.includes(lang)) return [];
  const tree = ensureSyntaxTree(state, state.doc.length, 300);
  if (!tree) return [];
  const out: Diagnostic[] = [];
  tree.iterate({
    enter: (n) => {
      if (out.length >= 100 || !n.type.isError) return;
      const from = n.from;
      const to = Math.min(state.doc.length, Math.max(n.to, from + 1));
      const near = state.doc.sliceString(from, Math.min(to, from + 20)).trim();
      out.push({ from, to, severity: "error", source: "syntax", message: near ? `Syntax error near "${near}"` : `Syntax error at line ${state.doc.lineAt(from).number}` });
    },
  });
  return out;
}

/** Everything wrong in a file: from the local service when it is there, else what the parser sees. */
export async function findProblems(state: EditorState, path: string, assist?: AssistHooks, service?: ServiceRef): Promise<Diagnostic[]> {
  const lang = detectLanguage(path, state.doc.line(1).text);
  const web = webLanguage(path, lang);
  const list = (web ? await webDiagnostics(state, path, web).catch(() => null) : await serviceErrors(state, path, service)) ?? syntaxErrors(state, lang);
  return withFix(list, assist);
}
// Each problem offers "Fix with AI" when the assistant is connected; the fix is shown as a diff to accept.
const withFix = (list: Diagnostic[], assist?: AssistHooks): Diagnostic[] =>
  assist ? list.map((d) => ({ ...d, actions: [...(d.actions ?? []), { name: "Fix with AI", apply: (view: EditorView, from: number, to: number) => assist.fix(view, from, to, d.message) }] })) : list;

function diagnostics(path: string, lang: LanguageId, assist?: AssistHooks, service?: ServiceRef): Extension[] {
  return CHECKED.includes(lang) || webLanguage(path, lang) || (service && SERVED.test(path)) ? [linter((view) => findProblems(view.state, path, assist, service), { delay: 300 })] : [];
}

// ---------------------------------------------------------------- find highlighting

export const setFind = StateEffect.define<{ query: FindQuery; current: number } | null>();
const matchMark = Decoration.mark({ class: "cm-find-match" });
const currentMark = Decoration.mark({ class: "cm-find-current" });

type FindState = { query: FindQuery | null; current: number; deco: DecorationSet; count: number; error?: string };

function decorate(state: EditorState, query: FindQuery | null, current: number): FindState {
  if (!query?.text) return { query, current, deco: Decoration.none, count: 0 };
  const { matches, error } = findMatches(state.doc.toString(), query, 5000);
  const ranges: Range<Decoration>[] = matches.map((m, i) => (i === current ? currentMark : matchMark).range(m.from, m.to));
  return { query, current, deco: Decoration.set(ranges), count: matches.length, error };
}

export const findField = StateField.define<FindState>({
  create: () => ({ query: null, current: -1, deco: Decoration.none, count: 0 }),
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setFind)) return e.value ? decorate(tr.state, e.value.query, e.value.current) : decorate(tr.state, null, -1);
    return tr.docChanged && value.query ? decorate(tr.state, value.query, value.current) : value;
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
});

// ---------------------------------------------------------------- marks for lines that differ from the last commit

/** The version to compare with (the staged or committed text), or null for none. */
export const setBase = StateEffect.define<string | null>();
const MARKS_MAX = 300_000; // characters; larger files go without marks so typing stays quick
class ChangeMarker extends GutterMarker {
  readonly elementClass: string;
  constructor(kind: LineMark) {
    super();
    this.elementClass = `cm-change cm-change-${kind}`;
  }
}
const MARKER = { added: new ChangeMarker("added"), changed: new ChangeMarker("changed"), deleted: new ChangeMarker("deleted") };
const marksFor = (base: string | null, state: EditorState) => (base === null || state.doc.length > MARKS_MAX || base.length > MARKS_MAX ? new Map<number, LineMark>() : lineMarks(base, state.doc.toString()));
export const changesField = StateField.define<{ base: string | null; marks: Map<number, LineMark> }>({
  create: () => ({ base: null, marks: new Map() }),
  update(v, tr) {
    let base = v.base;
    for (const e of tr.effects) if (e.is(setBase)) base = e.value;
    return base === v.base && !tr.docChanged ? v : { base, marks: marksFor(base, tr.state) };
  },
});
const changeGutter = gutter({
  class: "cm-change-gutter",
  lineMarker(view, block) {
    const { marks } = view.state.field(changesField);
    if (!marks.size) return null;
    const n = view.state.doc.lineAt(block.from).number;
    const kind = marks.get(n) ?? (n === 1 && marks.has(0) ? "deleted" : undefined);
    return kind ? MARKER[kind] : null;
  },
  lineMarkerChange: (u) => u.startState.field(changesField) !== u.state.field(changesField),
});

// ---------------------------------------------------------------- states

/** Where every view update goes. Every open editor attaches a handler (split editors: one per group). */
export type Sink = { update: (u: ViewUpdate) => void; attach: (fn: (u: ViewUpdate) => void) => () => void };

export function createSink(): Sink {
  const handlers = new Set<(u: ViewUpdate) => void>();
  return {
    update: (u) => [...handlers].forEach((fn) => fn(u)),
    attach(fn) {
      handlers.add(fn);
      return () => void handlers.delete(fn);
    },
  };
}

/**
 * Builds the per-file state factory. `sink` receives every view update (the active editor reports through it);
 * `assist` adds AI suggestions, fixes and autocorrect (its settings are read live, so toggles apply at once).
 */
// ---------------------------------------------------------------- editor settings that change extensions

/** The file a state belongs to (split editors mirror edits between views of the same file). */
export const filePath = Facet.define<string, string>({ combine: (v) => v[0] ?? "" });
/** Marks edits copied from another view of the same file, so they are never copied back. */
export const mirrored = Annotation.define<boolean>();

/** A file to look at, not to change, with one line marked. */
export function readOnlyState(path: string, content: string, line: number): EditorState {
  const doc = EditorState.create({ doc: content }).doc;
  const at = doc.line(Math.max(1, Math.min(line, doc.lines))).from;
  return EditorState.create({
    doc,
    extensions: [EditorState.readOnly.of(true), EditorView.editable.of(false), lineNumbers(), syntaxHighlighting(highlight), languageSupport(path, detectLanguage(path, content.slice(0, 200).split("\n")[0])), theme, EditorView.decorations.of(Decoration.set(Decoration.line({ class: "cm-looked-at" }).range(at)))],
  });
}

/** What the agent has written so far in a file shown while it works: that part is tinted, with a mark where it writes. */
export const setWritten = StateEffect.define<{ from: number; to: number; caret: boolean }>();
class Caret extends WidgetType {
  toDOM() {
    const el = document.createElement("span");
    el.className = "cm-agent-caret";
    return el;
  }
}
const writtenLine = Decoration.line({ class: "cm-agent-line" });
const caretMark = Decoration.widget({ widget: new Caret(), side: 1 });
const writtenField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(set, tr) {
    for (const e of tr.effects) {
      if (!e.is(setWritten)) continue;
      const { doc } = tr.state;
      const [from, to] = [Math.min(e.value.from, doc.length), Math.min(e.value.to, doc.length)];
      const marks: Range<Decoration>[] = [];
      if (to > from) for (let n = doc.lineAt(from).number; n <= doc.lineAt(to).number; n++) marks.push(writtenLine.range(doc.line(n).from));
      if (e.value.caret) marks.push(caretMark.range(to));
      return Decoration.set(marks, true);
    }
    return set.map(tr.changes);
  },
  provide: (f) => EditorView.decorations.from(f),
});
export function liveState(path: string, content: string): EditorState {
  return EditorState.create({ doc: content, extensions: [EditorState.readOnly.of(true), EditorView.editable.of(false), lineNumbers(), bracketColors, indentGuides, syntaxHighlighting(highlight), languageSupport(path, detectLanguage(path)), theme, writtenField, EditorView.contentAttributes.of({ "aria-label": `The agent is writing ${path}` })] });
}

export type ViewOptions = { wordWrap: boolean; whitespace: boolean; lineNumbers: boolean; tabSize: "auto" | 2 | 4 | 8; stickyScroll: boolean; bracketColors: boolean; indentGuides: boolean };
export const viewOptions = new Compartment();
let currentOptions: ViewOptions = { wordWrap: false, whitespace: false, lineNumbers: true, tabSize: "auto", stickyScroll: true, bracketColors: true, indentGuides: true };
let currentExt: Extension | null = null; // built once per settings change; states carrying it are up to date

export function optionsExtension(o: ViewOptions): Extension {
  return [
    o.lineNumbers ? lineNumbers() : [],
    o.wordWrap ? EditorView.lineWrapping : [],
    o.whitespace ? highlightWhitespace() : [],
    o.bracketColors ? bracketColors : [],
    o.indentGuides ? indentGuides : [],
    o.stickyScroll ? sticky : [],
    // A fixed tab size wins over the one detected from the file.
    o.tabSize === "auto" ? [] : Prec.highest([EditorState.tabSize.of(o.tabSize), indentUnit.of(" ".repeat(o.tabSize))]),
  ];
}

/** New states get these options; call applyOptions on a view to bring the state it shows up to date. */
export function setViewOptions(o: ViewOptions) {
  if (JSON.stringify(o) === JSON.stringify(currentOptions) && currentExt) return;
  currentOptions = o;
  currentExt = optionsExtension(o);
}
const optionsExt = () => (currentExt ??= optionsExtension(currentOptions));

/** Brings the state a view shows up to date with the current options (each tab keeps the ones it was last shown with). */
export function applyOptions(view: EditorView) {
  const ext = optionsExt();
  if (viewOptions.get(view.state) === ext) return;
  view.dispatch({ effects: viewOptions.reconfigure(ext) });
}

/** Files with Windows line endings keep them: the editor works with \n and puts \r\n back when the text is read. */
const crlf = Facet.define<boolean, boolean>({ combine: (v) => v[0] ?? false });
const plain = (text: string) => text.replace(/\r\n/g, "\n");

export function editorAdapter(sink: Sink, assist?: AssistHooks, service?: ServiceRef, breakpointsOf?: (path: string) => unknown): StateAdapter<EditorState> {
  const create = (path: string, content: string) => {
    const lang = detectLanguage(path, content.slice(0, 200).split("\n")[0]);
    const indent = detectIndent(content);
    const web = webLanguage(path, lang);
    const suggest = web ? webCompletions(path, web) : null;
    const emmet = emmetCompletions(lang);
    const help = service ? serviceExtensions(path, service) : null;
    return EditorState.create({
      doc: content,
      extensions: [
        debugExtensions(path, breakpointsOf?.(path)), // first, so breakpoints sit left of the line numbers
        viewOptions.of(optionsExt()),
        changesField,
        changeGutter,
        foldGutter(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        highlightSpecialChars(),
        drawSelection(),
        dropCursor(),
        EditorState.allowMultipleSelections.of(true),
        // As in VS Code: Alt+click adds a cursor, Shift+Alt+drag selects a column, Cmd/Ctrl+click goes to a definition.
        EditorView.clickAddsSelectionRange.of((e) => e.altKey && !e.shiftKey),
        rectangularSelection({ eventFilter: (e) => e.altKey && e.shiftKey && e.button === 0 }),
        history(),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        autocompletion({ activateOnTypingDelay: 50 }),
        EditorState.languageData.of(() => [{ autocomplete: snippetSource(lang) }]),
        syntaxHighlighting(highlight),
        lintGutter(),
        diagnostics(path, lang, assist, service),
        help?.extensions ?? [],
        service ? serverKnows.of(() => service.knows.has(path)) : [],
        help?.complete ? EditorState.languageData.of(() => [{ autocomplete: help.complete }]) : [],
        suggest ? EditorState.languageData.of(() => [{ autocomplete: suggest }]) : [],
        emmet ? EditorState.languageData.of(() => [{ autocomplete: emmet }]) : [],
        web ? webHoverBox(path, web) : [],
        lang === "python" ? pythonLibrary : [],
        autoSpacing(languageName(path, lang), () => readEditorSettings().autoSpacing),
        crlf.of(content.includes("\r\n")),
        assist ? assistExtensions(path, lang, assist) : [],
        indentUnit.of(indent),
        EditorState.tabSize.of(indent === "\t" ? 4 : indent.length || 2),
        keymap.of([{ key: "Mod-d", run: selectNextMatch, preventDefault: true }, { key: "Mod-Shift-l", run: selectAllMatches, preventDefault: true }, ...closeBracketsKeymap, ...completionKeymap, ...lintKeymap, ...foldKeymap, ...historyKeymap, ...defaultKeymap, indentWithTab]),
        theme,
        findField,
        languageSupport(path, lang),
        EditorView.contentAttributes.of({ "aria-label": `Edit ${path}` }),
        filePath.of(path),
        EditorView.updateListener.of((u) => sink.update(u)),
      ],
    });
  };
  return {
    create,
    text: (s) => (s.facet(crlf) ? s.doc.toString().replace(/\n/g, "\r\n") : s.doc.toString()),
    equals: (s, content) => s.doc.toString() === plain(content),
    // Only the changed middle is replaced, so the cursor and undo history stay meaningful.
    replace(s, next) {
      const content = plain(next);
      const old = s.doc.toString();
      if (old === content) return s;
      let start = 0;
      while (start < old.length && start < content.length && old[start] === content[start]) start++;
      let endOld = old.length;
      let endNew = content.length;
      while (endOld > start && endNew > start && old[endOld - 1] === content[endNew - 1]) { endOld--; endNew--; }
      return s.update({ changes: { from: start, to: endOld, insert: content.slice(start, endNew) } }).state;
    },
  };
}
