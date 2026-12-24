// The editor side of weblang.ts and emmet.ts: problems, suggestions and hover boxes for HTML, CSS and JSON.
import { pickedCompletion, snippet, startCompletion, type Completion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { syntaxTree } from "@codemirror/language";
import type { Diagnostic } from "@codemirror/lint";
import type { EditorState, Extension } from "@codemirror/state";
import { hoverTooltip, type EditorView } from "@codemirror/view";
import { expandAbbreviation } from "./emmet";
import { bodyFromVsCode } from "./snippets";
import type { LanguageId } from "./text";
import { webComplete, webHover, webProblems, type WebLanguage } from "./weblang";

export const webDiagnostics = async (state: EditorState, path: string, lang: WebLanguage): Promise<Diagnostic[]> =>
  (await webProblems(path, lang, state.doc.toString())).map((d) => ({ ...d, to: Math.max(d.to, d.from), source: lang }));

const WORD: Record<string, RegExp> = { html: /[\w:-]*$/, css: /[@$\w-]*$/, json: /[\w$.-]*$/ }; // a JSON key without its quote, which the labels leave out too
const ASKS: Record<string, RegExp> = { html: /[<"' =&]$/, css: /[:@ ]$/, json: /["\s:]$/ }; // signs that start a list by themselves

export function webCompletions(path: string, lang: WebLanguage) {
  const family = lang === "html" ? "html" : lang === "json" || lang === "jsonc" ? "json" : "css";
  return async (ctx: CompletionContext): Promise<CompletionResult | null> => {
    const line = ctx.state.doc.lineAt(ctx.pos);
    const before = line.text.slice(0, ctx.pos - line.from);
    const word = WORD[family].exec(before)?.[0] ?? "";
    if (!ctx.explicit && !word && !ASKS[family].test(before)) return null;
    if (family === "html" && !ctx.explicit && !/<[^>]*$/.test(ctx.state.sliceDoc(Math.max(0, ctx.pos - 2000), ctx.pos))) return null; // plain text on a page
    const list = await webComplete(path, lang, ctx.state.doc.toString(), ctx.pos).catch(() => []);
    if (ctx.aborted || !list.length) return null;
    const from = ctx.pos - word.length;
    const sorted = [...list].sort((a, b) => a.order.localeCompare(b.order));
    const options = sorted.map((o, i): Completion => ({
      label: o.label,
      displayLabel: o.label,
      detail: o.detail && o.detail !== o.label ? o.detail.slice(0, 60) : undefined,
      info: o.docs || undefined,
      type: o.kind,
      boost: Math.max(-50, 20 - i / 10),
      apply: (view: EditorView, c: Completion, _from: number, to: number) => {
        // The service may replace more than the word, such as the quotes around a JSON key.
        const end = Math.max(to, o.to + (to - ctx.pos));
        const start = Math.min(o.from, from);
        const kept = view.state.sliceDoc(start, o.from);
        if (o.snippet) snippet(kept + bodyFromVsCode(o.insert))(view, c, start, end);
        else view.dispatch({ changes: { from: start, to: end, insert: kept + o.insert }, selection: { anchor: start + kept.length + o.insert.length }, userEvent: "input.complete", annotations: pickedCompletion.of(c) });
        if (o.again) startCompletion(view);
      },
    }));
    return { from, options, validFor: family === "html" ? /^[\w:-]*$/ : family === "json" ? /^[\w$.-]*$/ : /^[@$\w-]*$/ };
  };
}

export const webHoverBox = (path: string, lang: WebLanguage): Extension => hoverTooltip(async (view, pos) => {
  const h = await webHover(path, lang, view.state.doc.toString(), pos).catch(() => null);
  if (!h) return null;
  return {
    pos: Math.min(h.from, pos), end: h.to, above: true,
    create: () => {
      const dom = document.createElement("div");
      dom.className = "cm-hover-info";
      dom.appendChild(document.createElement("p")).textContent = h.text;
      return { dom };
    },
  };
}, { hoverTime: 400 });

/** Where an abbreviation makes sense: page text, JSX markup, or inside a style rule. */
function emmetPlace(state: EditorState, pos: number, language: LanguageId): boolean {
  let node = syntaxTree(state).resolveInner(pos, -1);
  if (/Comment|String/.test(node.name)) return false;
  if (language === "html" || language === "css" || language === "scss") {
    const before = state.sliceDoc(Math.max(0, pos - 2000), pos);
    if (language === "html") return !/<[^>]*$/.test(before) && !/<(script|style)\b[^>]*>(?![\s\S]*<\/\1>)/i.test(before);
    return before.lastIndexOf("{") > before.lastIndexOf("}");
  }
  for (;;) {
    if (/^JSX(Element|Fragment|Text)/.test(node.name)) return true;
    if (/^JSX(OpenTag|SelfClosingTag|CloseTag|Escape)|Block|Statement/.test(node.name) || !node.parent) return false;
    node = node.parent;
  }
}

const EMMET: LanguageId[] = ["html", "css", "scss", "jsx", "tsx"];
export function emmetCompletions(language: LanguageId): ((ctx: CompletionContext) => Promise<CompletionResult | null>) | null {
  if (!EMMET.includes(language)) return null;
  return async (ctx) => {
    if (!emmetPlace(ctx.state, ctx.pos, language)) return null;
    const line = ctx.state.doc.lineAt(ctx.pos);
    const a = await expandAbbreviation(line.text.slice(0, ctx.pos - line.from), line.from, language).catch(() => null);
    if (!a || ctx.aborted) return null;
    return { from: a.from, filter: false, options: [{ label: a.text, detail: "Emmet", type: "snippet", info: a.insert.replace(/\$\{\d+(?::([^}]*))?\}/g, "$1"), apply: snippet(a.insert) }] };
  };
}
