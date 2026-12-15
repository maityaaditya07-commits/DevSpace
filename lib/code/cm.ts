// CodeMirror setup for the IDE: one EditorState per open file (undo history, selection and folds survive tab
// switches), language support, instant local diagnostics and completions, and find highlighting.
import { autocompletion, closeBrackets, closeBracketsKeymap, completeFromList, completionKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { json, jsonParseLinter } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { bracketMatching, ensureSyntaxTree, foldGutter, foldKeymap, HighlightStyle, indentOnInput, indentUnit, syntaxHighlighting } from "@codemirror/language";
import { linter, lintGutter, lintKeymap, type Diagnostic } from "@codemirror/lint";
import { Annotation, Compartment, EditorState, Facet, Prec, StateEffect, StateField, type Extension, type Range } from "@codemirror/state";
import { crosshairCursor, Decoration, drawSelection, dropCursor, EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, highlightWhitespace, keymap, lineNumbers, rectangularSelection, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import type { StateAdapter } from "./editors";
import { assistExtensions, type AssistHooks } from "./ghost";
import { cLang, cppLang, goLang, javaLang, rustLang } from "./langs";
import { snippetsFor } from "./snippets";
import { detectIndent, detectLanguage, findMatches, type FindQuery, type LanguageId } from "./text";

const theme = EditorView.theme({
  "&": { height: "100%", backgroundColor: "var(--bg)", color: "var(--fg)", fontSize: "var(--ed-font-size, 13.5px)" },
  ".cm-scroller": { fontFamily: "var(--ed-font, var(--font-mono))", lineHeight: "var(--ed-line-height, 1.6)", overflow: "auto" },
  ".cm-content": { caretColor: "var(--nv-text)", padding: "8px 0" },
  ".cm-cursor": { borderLeftColor: "var(--nv-text)" },
  ".cm-gutters": { backgroundColor: "var(--bg)", color: "var(--faint)", border: "none" },
  ".cm-activeLine": { backgroundColor: "var(--surface)" },
  ".cm-activeLineGutter": { backgroundColor: "var(--surface)", color: "var(--fg)" },
  "&.cm-focused": { outline: "none" },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": { backgroundColor: "rgba(118,185,0,0.28) !important" },
  ".cm-foldGutter span": { color: "var(--faint)" },
  ".cm-find-match": { backgroundColor: "rgba(250, 200, 40, 0.25)", borderRadius: "2px" },
  ".cm-find-current": { backgroundColor: "rgba(250, 160, 20, 0.55)", outline: "1px solid rgba(250,160,20,0.9)" },
  ".cm-tooltip": { backgroundColor: "var(--surface)", border: "1px solid var(--line)", color: "var(--fg)", borderRadius: "8px" },
  ".cm-tooltip-autocomplete ul li[aria-selected]": { backgroundColor: "var(--surface-2)", color: "var(--fg)" },
  ".cm-diagnostic-error": { borderLeftColor: "#ef4444" },
  ".cm-lintRange-error": { backgroundImage: "none", textDecoration: "underline wavy #ef4444", textUnderlineOffset: "3px" },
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

function languageSupport(lang: LanguageId): Extension[] {
  switch (lang) {
    case "javascript": return [javascript()];
    case "jsx": return [javascript({ jsx: true })];
    case "typescript": return [javascript({ typescript: true })];
    case "tsx": return [javascript({ jsx: true, typescript: true })];
    case "html": case "xml": return [html()];
    case "css": case "scss": return [css()];
    case "json": return [json()];
    case "markdown": return [markdown()];
    case "python": return [python()];
    case "c": return [cLang];
    case "cpp": return [cppLang];
    case "java": return [javaLang];
    case "rust": return [rustLang];
    case "go": return [goLang];
    default: return [];
  }
}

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

function diagnostics(lang: LanguageId, assist?: AssistHooks): Extension[] {
  // Each problem offers "Fix with AI" when the assistant is connected; the fix is shown as a diff to accept.
  const withFix = (list: Diagnostic[]) =>
    assist ? list.map((d) => ({ ...d, actions: [...(d.actions ?? []), { name: "Fix with AI", apply: (view: EditorView, from: number, to: number) => assist.fix(view, from, to, d.message) }] })) : list;
  if (lang === "json") {
    const json = jsonParseLinter();
    return [linter((view) => withFix(json(view)), { delay: 250 })];
  }
  return CHECKED.includes(lang) ? [linter((view) => withFix(syntaxErrors(view.state, lang)), { delay: 300 })] : [];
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

// ---------------------------------------------------------------- states

/** Where every view update goes; the active editor attaches its handler. */
export type Sink = { update: (u: ViewUpdate) => void; attach: (fn: (u: ViewUpdate) => void) => () => void };

export function createSink(): Sink {
  let handler: (u: ViewUpdate) => void = () => {};
  return {
    update: (u) => handler(u),
    attach(fn) {
      handler = fn;
      return () => {
        if (handler === fn) handler = () => {};
      };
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

export type ViewOptions = { wordWrap: boolean; whitespace: boolean; lineNumbers: boolean; tabSize: "auto" | 2 | 4 | 8 };
export const viewOptions = new Compartment();
let currentOptions: ViewOptions = { wordWrap: false, whitespace: false, lineNumbers: true, tabSize: "auto" };
let currentExt: Extension | null = null; // built once per settings change; states carrying it are up to date

export function optionsExtension(o: ViewOptions): Extension {
  return [
    o.lineNumbers ? lineNumbers() : [],
    o.wordWrap ? EditorView.lineWrapping : [],
    o.whitespace ? highlightWhitespace() : [],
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

export function editorAdapter(sink: Sink, assist?: AssistHooks): StateAdapter<EditorState> {
  const create = (path: string, content: string) => {
    const lang = detectLanguage(path, content.slice(0, 200).split("\n")[0]);
    const indent = detectIndent(content);
    return EditorState.create({
      doc: content,
      extensions: [
        viewOptions.of(optionsExt()),
        foldGutter(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        highlightSpecialChars(),
        drawSelection(),
        dropCursor(),
        rectangularSelection(),
        crosshairCursor(),
        history(),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        autocompletion({ activateOnTypingDelay: 50 }),
        EditorState.languageData.of(() => [{ autocomplete: completeFromList(snippetsFor(lang)) }]),
        syntaxHighlighting(highlight),
        lintGutter(),
        diagnostics(lang, assist),
        assist ? assistExtensions(path, lang, assist) : [],
        indentUnit.of(indent),
        EditorState.tabSize.of(indent === "\t" ? 4 : indent.length || 2),
        keymap.of([...closeBracketsKeymap, ...completionKeymap, ...lintKeymap, ...foldKeymap, ...historyKeymap, ...defaultKeymap, indentWithTab]),
        theme,
        findField,
        languageSupport(lang),
        EditorView.contentAttributes.of({ "aria-label": `Edit ${path}` }),
        filePath.of(path),
        EditorView.updateListener.of((u) => sink.update(u)),
      ],
    });
  };
  return {
    create,
    text: (s) => s.doc.toString(),
    equals: (s, content) => s.doc.length === content.length && s.doc.toString() === content,
    // Only the changed middle is replaced, so the cursor and undo history stay meaningful.
    replace(s, content) {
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
