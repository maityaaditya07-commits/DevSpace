// The symbols around a position (class › method › function), for the IDE's breadcrumbs. Works from the editor's own
// syntax tree (JavaScript/TypeScript and Python today), so it needs no language server.
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";

export type SymbolCrumb = { name: string; kind: "class" | "function" | "method"; from: number };

const KIND: Record<string, SymbolCrumb["kind"]> = {
  ClassDeclaration: "class", ClassDefinition: "class", ClassExpression: "class",
  FunctionDeclaration: "function", FunctionDefinition: "function", ArrowFunction: "function", FunctionExpression: "function",
  MethodDeclaration: "method", ConstructorDeclaration: "method", // Java
  ClassSpecifier: "class", StructSpecifier: "class", // C, C++
  FunctionDecl: "function", MethodDecl: "method", // Go
  FunctionItem: "function", StructItem: "class", ImplItem: "class", TraitItem: "class", EnumItem: "class", // Rust
};
const NAME = /^(VariableDefinition|PropertyDefinition|VariableName|TypeDefinition|PropertyName|Definition|DefName|BoundIdentifier|TypeIdentifier|FieldName|Identifier|name|Name)$/;
const HOLDS = /^(FunctionDeclarator|PointerDeclarator|ReferenceDeclarator|ScopedIdentifier)$/; // C and C++ keep the name one level down

function nameOf(state: EditorState, node: SyntaxNode): string | null {
  for (let c = node.firstChild; c; c = c.nextSibling) {
    if (HOLDS.test(c.name)) return nameOf(state, c);
    if (NAME.test(c.name) && !(/^(FunctionDefinition|FunctionItem|MethodDecl)$/.test(node.name) && c.name === "TypeIdentifier")) return state.doc.sliceString(c.from, c.to);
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

export type FileSymbol = { name: string; kind: string; from: number; to?: number; depth: number };
const TYPES: Record<string, string> = { InterfaceDeclaration: "interface", TypeAliasDeclaration: "type", EnumDeclaration: "enum" };

/** Every named symbol in a file, in order: classes, functions and methods, CSS rules, Markdown headings, HTML ids. */
export function fileSymbols(state: EditorState, max = 2000): FileSymbol[] {
  const out: FileSymbol[] = [];
  const ends: number[] = []; // where the symbols around the current place end
  const add = (name: string, kind: string, from: number, to: number) => {
    while (ends.length && ends[ends.length - 1] <= from) ends.pop();
    out.push({ name: name.replace(/\s+/g, " ").trim().slice(0, 120), kind, from, to, depth: ends.length });
    ends.push(to);
  };
  (ensureSyntaxTree(state, state.doc.length, 200) ?? syntaxTree(state)).iterate({
    enter: (n) => {
      if (out.length >= max) return false;
      const heading = /^(?:ATX|Setext)Heading(\d)$/.exec(n.name);
      if (KIND[n.name]) {
        const name = nameOf(state, n.node);
        const inClass = n.node.parent?.name === "Body" && /Class/.test(n.node.parent.parent?.name ?? "");
        if (name) add(name, inClass ? "method" : KIND[n.name], n.from, n.to);
      } else if (TYPES[n.name]) {
        const name = nameOf(state, n.node);
        if (name) add(name, TYPES[n.name], n.from, n.to);
      } else if (n.name === "RuleSet") {
        const block = n.node.getChild("Block");
        if (block) add(state.sliceDoc(n.from, block.from), "rule", n.from, n.to);
      } else if (heading) {
        const text = state.sliceDoc(n.from, n.to).replace(/^#+\s*|\s*#*$/g, "").split("\n")[0];
        if (text) out.push({ name: text, kind: "heading", from: n.from, depth: Number(heading[1]) - 1 });
      } else if (n.name === "OpenTag" || n.name === "SelfClosingTag") {
        const id = /\sid\s*=\s*["']?([\w-]+)/.exec(state.sliceDoc(n.from, Math.min(n.to, n.from + 500)));
        if (id) out.push({ name: `#${id[1]}`, kind: "id", from: n.from, depth: 0 });
      }
    },
  });
  return out;
}
