// The symbols around a position (class › method › function), for the IDE's breadcrumbs. Works from the editor's own
// syntax tree (JavaScript/TypeScript and Python today), so it needs no language server.
import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";

export type SymbolCrumb = { name: string; kind: "class" | "function" | "method"; from: number };

const KIND: Record<string, SymbolCrumb["kind"]> = {
  ClassDeclaration: "class", ClassDefinition: "class", ClassExpression: "class",
  FunctionDeclaration: "function", FunctionDefinition: "function", ArrowFunction: "function", FunctionExpression: "function",
  MethodDeclaration: "method",
};
const NAME = /^(VariableDefinition|PropertyDefinition|VariableName|TypeDefinition|PropertyName)$/;

function nameOf(state: EditorState, node: SyntaxNode): string | null {
  for (let c = node.firstChild; c; c = c.nextSibling) {
    if (NAME.test(c.name)) return state.doc.sliceString(c.from, c.to);
    if (c.name === "Body" || c.name === "ClassBody" || c.name === "Block" || c.name === "ParamList") break;
  }
  // const handler = () => {} / const f = function () {}: the name is on the declaration around it.
  const p = node.parent;
  if (p?.name === "VariableDeclaration") for (let c = p.firstChild; c; c = c.nextSibling) if (c.name === "VariableDefinition") return state.doc.sliceString(c.from, c.to);
  if (p?.name === "Property") for (let c = p.firstChild; c; c = c.nextSibling) if (c.name === "PropertyDefinition") return state.doc.sliceString(c.from, c.to);
  return null;
}

/** Outermost first. Anonymous functions (callbacks) are left out. */
export function symbolPath(state: EditorState, pos: number): SymbolCrumb[] {
  const out: SymbolCrumb[] = [];
  for (let n: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent) {
    const kind = KIND[n.name];
    if (!kind) continue;
    const name = nameOf(state, n);
    if (name) out.unshift({ name, kind: kind === "function" && n.parent?.name === "Body" && /Class/.test(n.parent.parent?.name ?? "") ? "method" : kind, from: n.from });
  }
  return out;
}
