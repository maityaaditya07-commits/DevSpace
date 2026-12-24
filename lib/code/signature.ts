// Parameter hints: while you type a call, a small box shows the function's parameters with the current one in bold.
import { Prec, StateEffect, StateField, type Extension } from "@codemirror/state";
import { EditorView, keymap, showTooltip, ViewPlugin, type Tooltip, type ViewUpdate } from "@codemirror/view";
import type { LspSignature } from "@/local/lsp";
import type { ServiceRef } from "./service";

const setHint = StateEffect.define<Tooltip | null>();
const hintField = StateField.define<Tooltip | null>({
  create: () => null,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setHint)) return e.value;
    return v && tr.docChanged ? { ...v, pos: tr.changes.mapPos(v.pos) } : v;
  },
  provide: (f) => showTooltip.from(f),
});

function render(s: LspSignature): HTMLElement {
  const dom = document.createElement("div");
  dom.className = "cm-hover-info";
  const code = dom.appendChild(document.createElement("code"));
  code.append(s.prefix);
  s.params.forEach((p, i) => {
    if (i) code.append(", ");
    const part = code.appendChild(document.createElement(i === s.active ? "b" : "span"));
    part.textContent = p.label;
  });
  code.append(s.suffix);
  const docs = s.params[s.active]?.docs || s.docs;
  if (docs) dom.appendChild(document.createElement("p")).textContent = docs;
  if (s.others) dom.appendChild(document.createElement("p")).textContent = `and ${s.others} other version${s.others === 1 ? "" : "s"}`;
  return dom;
}

const ask = new WeakMap<EditorView, () => void>();
/** Shows the hint for the call around the cursor. */
export function showSignature(view: EditorView): boolean {
  ask.get(view)?.();
  return true;
}

export function signatureHints(path: string, ref: ServiceRef): Extension {
  return [
    hintField,
    ViewPlugin.fromClass(class {
      timer: ReturnType<typeof setTimeout> | undefined;
      turn = 0;
      view: EditorView;
      constructor(view: EditorView) {
        this.view = view;
        ask.set(view, () => this.later(0));
      }
      update(u: ViewUpdate) {
        if (!u.docChanged && !u.selectionSet) return;
        const open = !!u.state.field(hintField);
        let typed = "";
        if (u.transactions.some((t) => t.isUserEvent("input"))) u.changes.iterChanges((_a, _b, _c, _d, ins) => { typed += ins.toString(); });
        if (open || /[(,]/.test(typed)) this.later(80);
      }
      later(ms: number) {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => void this.request(), ms);
      }
      async request() {
        const turn = ++this.turn;
        const { state } = this.view;
        const head = state.selection.main.head;
        const line = state.doc.lineAt(head);
        const s = await ref.current?.signature(path, line.number, head - line.from + 1).catch(() => null);
        if (turn !== this.turn || this.view.state.doc !== state.doc || this.view.state.selection.main.head !== head) return;
        if (!s && !this.view.state.field(hintField, false)) return;
        this.view.dispatch({ effects: setHint.of(s ? { pos: head, above: true, create: () => ({ dom: render(s) }) } : null) });
      }
      destroy() {
        clearTimeout(this.timer);
        this.turn++;
      }
    }),
    Prec.high(keymap.of([{ key: "Escape", run: (v) => (v.state.field(hintField) ? (v.dispatch({ effects: setHint.of(null) }), true) : false) }])),
  ];
}
