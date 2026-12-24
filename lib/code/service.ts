// Code help in the editor from the local service: errors as you type, hover information, suggestions and Cmd/Ctrl+click.
// The IDE fills in `current` for a real folder; without it the editor falls back to its own syntax checks.
import { pickedCompletion, type Completion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import type { Diagnostic } from "@codemirror/lint";
import type { EditorState, Extension, Text } from "@codemirror/state";
import { EditorView, hoverTooltip } from "@codemirror/view";
import type { LspCompletions, LspDiagnostic, LspEdit, LspHover, LspSignature } from "@/local/lsp";

import { signatureHints } from "./signature";

/** Each call is about the file as the editor has it now, saved or not. */
export type CodeService = {
  check: (path: string) => Promise<LspDiagnostic[]>;
  hover: (path: string, line: number, col: number) => Promise<LspHover | null>;
  complete: (path: string, line: number, col: number) => Promise<LspCompletions | null>;
  signature: (path: string, line: number, col: number) => Promise<LspSignature | null>;
  define: (path: string) => void; // go to the definition of what the cursor is on
  apply: (path: string, edits: LspEdit[]) => void;
};
/** `knows`: files whose suggestions come from the service, so the built-in lists stay quiet. */
export type ServiceRef = { current: CodeService | null; connect: (service: CodeService | null) => void; knows: Set<string> };
export function createService(): ServiceRef {
  const ref: ServiceRef = { current: null, connect: (s) => { ref.current = s; ref.knows.clear(); }, knows: new Set() };
  return ref;
}

/** Languages the service can understand: JavaScript and TypeScript always, the others when their language server is installed (local/servers.ts). */
export const SERVED = /\.(ts|tsx|js|jsx|mts|cts|mjs|cjs|py|pyw|pyi|c|h|cc|cpp|cxx|hpp|hh|hxx|m|mm|go|rs|swift|rb|php|dart|lua|zig|cs|java|kts?|hs|mli?|exs?|sh|bash)$/i;
const TYPED = /\.(ts|tsx|js|jsx|mts|cts|mjs|cjs)$/i;

export const offsetAt = (doc: Text, line: number, col: number) => {
  const l = doc.line(Math.max(1, Math.min(line, doc.lines)));
  return Math.min(l.to, l.from + Math.max(0, col - 1));
};
const placeAt = (doc: Text, pos: number): [line: number, col: number] => {
  const l = doc.lineAt(pos);
  return [l.number, pos - l.from + 1];
};

/** The service's findings as editor diagnostics, each with the fixes it offers. */
export function toDiagnostics(doc: Text, list: LspDiagnostic[], apply: (edits: LspEdit[]) => void): Diagnostic[] {
  return list.map((d) => {
    const from = offsetAt(doc, d.line, d.col);
    return {
      from,
      to: Math.max(from, offsetAt(doc, d.endLine, d.endCol)),
      severity: d.severity,
      message: d.message,
      source: "service",
      actions: (d.fixes ?? []).map((f) => ({ name: f.title, apply: () => apply(f.edits) })),
    };
  });
}

const asked = new WeakMap<CodeService, Set<string>>();
/** What the service finds, or null when it isn't there or doesn't answer. */
export async function serviceErrors(state: EditorState, path: string, ref: ServiceRef | undefined): Promise<Diagnostic[] | null> {
  const service = ref?.current;
  if (!service || !SERVED.test(path)) return null;
  // Asked once per file, early: with a language server there, the built-in lists stay quiet from the first letter on.
  if (!TYPED.test(path) && !asked.has(service)) asked.set(service, new Set());
  if (!TYPED.test(path) && !asked.get(service)!.has(path)) {
    asked.get(service)!.add(path);
    void service.complete(path, 1, 1).then((r) => { if (r) ref.knows.add(path); }, () => {});
  }
  try {
    return toDiagnostics(state.doc, await service.check(path), (edits) => service.apply(path, edits));
  } catch {
    return null;
  }
}

const KIND: Record<string, Completion["type"]> = { function: "function", "local function": "function", method: "method", class: "class", interface: "interface", type: "type", enum: "enum", "enum member": "constant", property: "property", getter: "property", module: "namespace", keyword: "keyword", const: "constant", let: "variable", var: "variable", parameter: "variable", alias: "variable" };

async function suggestions(ctx: CompletionContext, path: string, ref: ServiceRef): Promise<CompletionResult | null> {
  const service = ref.current;
  const word = ctx.matchBefore(/[\w$]*/);
  const before = ctx.state.sliceDoc(Math.max(0, (word?.from ?? ctx.pos) - 1), word?.from ?? ctx.pos);
  if (!service || (!ctx.explicit && before !== "." && !word?.text && !/(::|->)$/.test(ctx.state.sliceDoc(Math.max(0, ctx.pos - 2), ctx.pos)))) return null;
  const [line, col] = placeAt(ctx.state.doc, ctx.pos);
  const found = await service.complete(path, line, col).catch(() => null);
  if (found?.options.length) ref.knows.add(path);
  if (!found?.options.length || ctx.aborted) return null;
  const from = word?.from ?? ctx.pos;
  return {
    from,
    options: found.options.map((o, i): Completion => {
      const edits = (o.edits ?? []).filter((e) => e.start + e.length <= from);
      return {
        label: o.label,
        type: KIND[o.kind] ?? "text",
        // A language server lists the likeliest first; TypeScript marks what is near.
        boost: TYPED.test(path) ? (o.near ? 10 : 0) : Math.max(-50, 20 - i / 4),
        ...(edits.length ? { apply: (view: EditorView, c: Completion, a: number, b: number) => {
          const moved = edits.reduce((n, e) => n + e.newText.length - e.length, 0);
          view.dispatch({ changes: [...edits.map((e) => ({ from: e.start, to: e.start + e.length, insert: e.newText })), { from: a, to: b, insert: o.label }], selection: { anchor: a + moved + o.label.length }, userEvent: "input.complete", annotations: pickedCompletion.of(c) });
        } } : {}),
      };
    }),
    validFor: /^[\w$]*$/,
  };
}

export function serviceExtensions(path: string, ref: ServiceRef): { extensions: Extension[]; complete: ((ctx: CompletionContext) => Promise<CompletionResult | null>) | null } {
  if (!SERVED.test(path)) return { extensions: [], complete: null };
  return {
    complete: (ctx) => suggestions(ctx, path, ref),
    extensions: [
      signatureHints(path, ref),
      hoverTooltip(async (view, pos) => {
        const [line, col] = placeAt(view.state.doc, pos);
        const h = await ref.current?.hover(path, line, col).catch(() => null);
        if (!h) return null;
        return {
          pos: offsetAt(view.state.doc, h.line, h.col),
          end: offsetAt(view.state.doc, h.endLine, h.endCol),
          above: true,
          create: () => {
            const dom = document.createElement("div");
            dom.className = "cm-hover-info";
            const code = dom.appendChild(document.createElement("code"));
            code.textContent = h.text;
            if (h.docs) dom.appendChild(document.createElement("p")).textContent = h.docs;
            return { dom };
          },
        };
      }, { hoverTime: 400 }),
      EditorView.domEventHandlers({
        mousedown(e, view) {
          if (!ref.current || e.button !== 0 || !(e.metaKey || e.ctrlKey) || e.altKey) return false;
          const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
          if (pos === null) return false;
          view.dispatch({ selection: { anchor: pos } });
          ref.current.define(path);
          return true;
        },
      }),
    ],
  };
}
