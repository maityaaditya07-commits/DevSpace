// Editor extensions for AI help: inline suggestions shown as ghost text, and instant local autocorrect.
// Nothing is inserted without the user: suggestions need Tab; autocorrect is local, small and undoable (Ctrl/Cmd+Z).
import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { EditorState, Prec, StateEffect, StateField, type Extension, type Transaction, type TransactionSpec } from "@codemirror/state";
import { Decoration, EditorView, keymap, ViewPlugin, WidgetType, type ViewUpdate } from "@codemirror/view";
import type { ApiMsg } from "../stream";
import { autocorrectWord, cacheKey, cleanCompletion, contextAround, inlinePrompt, Lru, MAX_SUGGESTION_LINES, mayAssist, shouldSuggest } from "./assist";
import type { LanguageId } from "./text";
import { joinChunk } from "../restart";

/** Settings and the model call, shared by every open editor and read at the moment they are needed. */
export type AssistHooks = {
  inline: boolean;
  autocorrect: boolean;
  /** Raw model text for an inline prompt, or "" (offline, no model). */
  complete: (req: { path: string; language: LanguageId; prefix: string; suffix: string }, signal: AbortSignal) => Promise<string>;
  /** "Fix with AI" on a diagnostic. */
  fix: (view: EditorView, from: number, to: number, message: string) => void;
  onAutocorrect?: (from: string, to: string) => void;
};

export const DEBOUNCE_MS = 350;

// ---------------------------------------------------------------- ghost text

type Ghost = { pos: number; text: string } | null;
export const setGhost = StateEffect.define<Ghost>();

class GhostWidget extends WidgetType {
  text: string;
  constructor(text: string) {
    super();
    this.text = text;
  }
  eq(other: GhostWidget) {
    return other.text === this.text;
  }
  toDOM() {
    const span = document.createElement("span");
    span.className = "cm-ghost";
    span.textContent = this.text;
    span.setAttribute("aria-hidden", "true");
    return span;
  }
  ignoreEvent() {
    return true;
  }
}

export const ghostField = StateField.define<Ghost>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setGhost)) return e.value;
    if (!value) return value;
    if (tr.docChanged) {
      // Typing exactly what the suggestion says keeps the rest of it.
      let typed = "";
      let straight = true;
      tr.changes.iterChanges((fromA, toA, _fromB, _toB, ins) => {
        if (fromA !== value.pos || toA !== fromA) straight = false;
        typed += ins.toString();
      });
      if (straight && typed && value.text.startsWith(typed)) {
        const rest = value.text.slice(typed.length);
        return rest ? { pos: value.pos + typed.length, text: rest } : null;
      }
      return null;
    }
    if (tr.selection && tr.newSelection.main.head !== value.pos) return null;
    return value;
  },
  provide: (f) => EditorView.decorations.from(f, (g) => (g ? Decoration.set([Decoration.widget({ widget: new GhostWidget(g.text), side: 1 }).range(g.pos)]) : Decoration.none)),
});

function accept(view: EditorView, part: "all" | "word"): boolean {
  const g = view.state.field(ghostField, false);
  if (!g) return false;
  const text = part === "all" ? g.text : (/^\s*[\w$]+|^\s*[^\w\s]+|^\s+/.exec(g.text)?.[0] ?? g.text);
  view.dispatch({ changes: { from: g.pos, insert: text }, selection: { anchor: g.pos + text.length }, userEvent: "input.complete" });
  return true;
}

const ghostKeys = Prec.highest(
  keymap.of([
    { key: "Tab", run: (v) => accept(v, "all") },
    { key: "Mod-ArrowRight", run: (v) => accept(v, "word") },
    { key: "Escape", run: (v) => (v.state.field(ghostField, false) ? (v.dispatch({ effects: setGhost.of(null) }), true) : false) },
  ]),
);

const cache = new Lru<string>(80);

/** Asks for a suggestion after typing pauses; cancels on the next keystroke; reuses recent answers. */
function suggester(path: string, language: LanguageId, hooks: AssistHooks) {
  return ViewPlugin.fromClass(
    class {
      timer: ReturnType<typeof setTimeout> | undefined;
      ctrl: AbortController | null = null;
      view: EditorView;
      constructor(view: EditorView) {
        this.view = view;
      }
      update(u: ViewUpdate) {
        if (!u.docChanged && !u.selectionSet) return;
        this.cancel();
        if (!hooks.inline || !mayAssist(path) || u.state.field(ghostField, false)) return;
        if (!u.transactions.some((tr) => tr.isUserEvent("input.type") || tr.isUserEvent("delete.backward"))) return;
        this.timer = setTimeout(() => void this.request(), DEBOUNCE_MS);
      }
      async request() {
        const view = this.view;
        const state = view.state;
        const sel = state.selection.main;
        if (!sel.empty) return;
        const line = state.doc.lineAt(sel.head);
        const doc = state.doc.toString();
        const { prefix, suffix } = contextAround(doc, sel.head);
        if (!shouldSuggest(state.sliceDoc(line.from, sel.head), state.sliceDoc(sel.head, line.to), prefix)) return;
        const key = cacheKey(path, prefix, suffix);
        let text = cache.get(key);
        if (text === undefined) {
          const ctrl = (this.ctrl = new AbortController());
          try {
            text = cleanCompletion(await hooks.complete({ path, language, prefix, suffix }, ctrl.signal), prefix, suffix);
          } catch {
            return; // cancelled, offline or rate limited: no suggestion, no error in the way of typing
          } finally {
            if (this.ctrl === ctrl) this.ctrl = null;
          }
          cache.set(key, text);
        }
        // Only if nothing moved while waiting.
        if (text && view.state.doc === state.doc && view.state.selection.main.head === sel.head) view.dispatch({ effects: setGhost.of({ pos: sel.head, text }) });
      }
      cancel() {
        clearTimeout(this.timer);
        this.ctrl?.abort();
        this.ctrl = null;
      }
      destroy() {
        this.cancel();
      }
    },
  );
}

// ---------------------------------------------------------------- autocorrect

const DELIMITER = /^[\s(.;,)[\]{}:=<>+\-*/!?&|]$/;
const IN_TEXT = /String|Comment|Template|Regexp|Docstring/i;

/** Corrects a mistyped keyword when the word is finished (space, bracket, dot ...), in the same keystroke. */
function autocorrect(language: LanguageId, hooks: AssistHooks): Extension {
  return EditorState.transactionFilter.of((tr: Transaction): Transaction | readonly (Transaction | TransactionSpec)[] => {
    if (!hooks.autocorrect || !tr.isUserEvent("input.type") || !tr.docChanged) return tr;
    let at = -1;
    let inserted = "";
    tr.changes.iterChanges((fromA, toA, _fb, _tb, ins) => {
      if (fromA === toA) {
        at = fromA;
        inserted = ins.toString();
      }
    });
    if (at < 1 || !DELIMITER.test(inserted)) return tr;
    const start = tr.startState;
    const line = start.doc.lineAt(at);
    const m = /[A-Za-z_$][\w$]*$/.exec(start.sliceDoc(line.from, at));
    if (!m) return tr;
    const from = at - m[0].length;
    const node = syntaxTree(start).resolveInner(from, 1);
    for (let n: typeof node | null = node; n; n = n.parent) if (IN_TEXT.test(n.name)) return tr;
    const fix = autocorrectWord(m[0], language, new Set());
    if (!fix) return tr;
    // A word that appears elsewhere in the file is one of your names, not a typo.
    const elsewhere = (start.doc.toString().match(new RegExp(`\\b${m[0].replace(/\$/g, "\\$")}\\b`, "g")) ?? []).length > 1;
    if (elsewhere) return tr;
    hooks.onAutocorrect?.(m[0], fix);
    // Its own undo step: Ctrl/Cmd+Z brings back exactly what was typed, not less.
    return [tr, { changes: { from, to: at, insert: fix }, sequential: true, userEvent: "input.autocorrect", annotations: isolateHistory.of("before") }];
  });
}

/** Everything the AI help adds to one file's editor. */
export function assistExtensions(path: string, language: LanguageId, hooks: AssistHooks): Extension[] {
  return [ghostField, ghostKeys, suggester(path, language, hooks), autocorrect(language, hooks)];
}

/** Ask for a suggestion right now, ignoring the pause (Alt+\). */
export async function suggestNow(view: EditorView, path: string, language: LanguageId, hooks: AssistHooks): Promise<"shown" | "none" | "skipped"> {
  const state = view.state;
  const sel = state.selection.main;
  if (!sel.empty || !mayAssist(path)) return "skipped";
  const { prefix, suffix } = contextAround(state.doc.toString(), sel.head);
  const text = cleanCompletion(await hooks.complete({ path, language, prefix, suffix }, new AbortController().signal), prefix, suffix);
  if (!text || view.state.doc !== state.doc) return "none";
  view.dispatch({ effects: setGhost.of({ pos: sel.head, text }) });
  return "shown";
}

export type AssistConfig = {
  inline: boolean;
  autocorrect: boolean;
  /** Streams model text for messages; null when no model is connected. */
  stream: ((messages: ApiMsg[], signal: AbortSignal) => AsyncIterable<string>) | null;
  onFix: (view: EditorView, from: number, to: number, message: string) => void;
  onAutocorrect?: (from: string, to: string) => void;
};

/** Hooks whose settings can change at any time without rebuilding editors. */
export function createAssist(): AssistHooks & { configure: (c: Partial<AssistConfig>) => void } {
  const cfg: AssistConfig = { inline: true, autocorrect: true, stream: null, onFix: () => {} };
  return {
    get inline() {
      return cfg.inline && !!cfg.stream;
    },
    get autocorrect() {
      return cfg.autocorrect;
    },
    configure(c) {
      Object.assign(cfg, c);
    },
    async complete(req, signal) {
      if (!cfg.stream) return "";
      let out = "";
      // Stop reading as soon as there is enough for a suggestion: less waiting, fewer tokens.
      for await (const chunk of cfg.stream(inlinePrompt(req.path, req.language, req.prefix, req.suffix), signal)) {
        out = joinChunk(out, chunk);
        if (out.split("\n").length > MAX_SUGGESTION_LINES + 2) break;
      }
      return out;
    },
    fix: (view, from, to, message) => cfg.onFix(view, from, to, message),
    onAutocorrect: (from, to) => cfg.onAutocorrect?.(from, to),
  };
}
