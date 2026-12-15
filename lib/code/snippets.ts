// Built-in and user-defined code snippets for CodeMirror's autocompletion.
import { snippetCompletion, type Completion } from "@codemirror/autocomplete";
import { readUser } from "../store";
import type { LanguageId } from "./text";

export type Snippet = { id: string; prefix: string; label: string; body: string; lang?: LanguageId | "all" };

const BUILTIN: Snippet[] = [
  { id: "js-fn", prefix: "fn", label: "function", body: "function ${name}(${params}) {\n\t${}\n}", lang: "javascript" },
  { id: "js-afn", prefix: "afn", label: "async function", body: "async function ${name}(${params}) {\n\t${}\n}", lang: "javascript" },
  { id: "js-clg", prefix: "clg", label: "console.log", body: "console.log(${})", lang: "javascript" },
  { id: "js-try", prefix: "tryc", label: "try / catch", body: "try {\n\t${}\n} catch (${err}) {\n\t${}\n}", lang: "javascript" },
  { id: "ts-ifc", prefix: "ifc", label: "interface", body: "interface ${Name} {\n\t${}\n}", lang: "typescript" },
  { id: "ts-type", prefix: "typ", label: "type alias", body: "type ${Name} = {\n\t${}\n};", lang: "typescript" },
  { id: "py-def", prefix: "def", label: "def function", body: "def ${name}(${params}):\n\t${pass}", lang: "python" },
  { id: "py-cls", prefix: "cls", label: "class", body: "class ${Name}:\n\tdef __init__(self${}):\n\t\t${pass}", lang: "python" },
  { id: "rs-fn", prefix: "fn", label: "fn", body: "fn ${name}(${params}) {\n\t${}\n}", lang: "rust" },
  { id: "go-fn", prefix: "func", label: "func", body: "func ${name}(${params}) {\n\t${}\n}", lang: "go" },
];

const KEY = "ide-snippets";

export function readUserSnippets(): Snippet[] {
  if (typeof localStorage === "undefined") return [];
  const raw = readUser<unknown[]>(KEY, []);
  if (!Array.isArray(raw)) return [];
  return raw.filter((x): x is Snippet => !!x && typeof x === "object" && typeof (x as Snippet).prefix === "string" && typeof (x as Snippet).body === "string");
}

export function snippetsFor(lang: LanguageId): Completion[] {
  const isJs = lang === "javascript" || lang === "jsx" || lang === "typescript" || lang === "tsx";
  const isTs = lang === "typescript" || lang === "tsx";
  const all = [...BUILTIN, ...readUserSnippets()];
  return all
    .filter((s) => !s.lang || s.lang === "all" || s.lang === lang || (isJs && s.lang === "javascript") || (isTs && s.lang === "typescript"))
    .map((s) => snippetCompletion(s.body, { label: s.prefix, detail: s.label, type: "snippet" }));
}
