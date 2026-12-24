// Built-in and user-defined code snippets for CodeMirror's autocompletion.
import { completeFromList, snippetCompletion, type Completion, type CompletionSource } from "@codemirror/autocomplete";
import { useMemo } from "react";
import { readUser, useUserJson, writeUser } from "../store";
import { readExtensions } from "./extensions";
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
  { id: "py-main", prefix: "main", label: "program start", body: "def main():\n\t${pass}\n\n\nif __name__ == \"__main__\":\n\tmain()", lang: "python" },
  { id: "c-main", prefix: "main", label: "a whole program", body: "#include <stdio.h>\n\nint main(void) {\n\tprintf(\"${Hello}\\n\");\n\treturn 0;\n}", lang: "c" },
  { id: "cpp-main", prefix: "main", label: "a whole program", body: "#include <iostream>\nusing namespace std;\n\nint main() {\n\tcout << \"${Hello}\" << endl;\n\treturn 0;\n}", lang: "cpp" },
  { id: "java-main", prefix: "main", label: "a whole program", body: "public class ${Main} {\n\tpublic static void main(String[] args) {\n\t\tSystem.out.println(\"${Hello}\");\n\t}\n}", lang: "java" },
  { id: "java-sout", prefix: "sout", label: "System.out.println", body: "System.out.println(${});", lang: "java" },
  { id: "go-main", prefix: "main", label: "a whole program", body: "package main\n\nimport \"fmt\"\n\nfunc main() {\n\tfmt.Println(\"${Hello}\")\n}", lang: "go" },
  { id: "rs-main", prefix: "main", label: "a whole program", body: "fn main() {\n\tprintln!(\"${Hello}\");\n}", lang: "rust" },
  { id: "go-fn", prefix: "func", label: "func", body: "func ${name}(${params}) {\n\t${}\n}", lang: "go" },
];

const KEY = "ide-snippets";

const NONE: unknown[] = [];
const clean = (raw: unknown): Snippet[] => (Array.isArray(raw) ? raw.filter((x): x is Snippet => !!x && typeof x === "object" && typeof (x as Snippet).prefix === "string" && !!(x as Snippet).prefix && typeof (x as Snippet).body === "string") : []);

export const readUserSnippets = (): Snippet[] => (typeof localStorage === "undefined" ? [] : clean(readUser<unknown[]>(KEY, [])));
export function useUserSnippets(): Snippet[] {
  const raw = useUserJson<unknown[]>(KEY, NONE);
  return useMemo(() => clean(raw), [raw]);
}
export const saveUserSnippets = (list: Snippet[]) => writeUser(KEY, clean(list));

const VS_LANG: Record<string, LanguageId> = { javascriptreact: "jsx", typescriptreact: "tsx", shellscript: "shell", less: "scss" };

/** A snippet body in VS Code's syntax ($1, ${1:name}, ${1|a,b|}, $0, $TM_...) as the editor's own. */
export function bodyFromVsCode(body: string): string {
  return body
    .replace(/\$\{(\d+)\|([^,|}]*)[^}]*\|\}/g, "${$1:$2}") // choices: the first one is offered
    .replace(/\$\{[A-Z_]+:([^}]*)\}/g, "$1") // variables: their default
    .replace(/\$\{[A-Z_]+\}|\$[A-Z][A-Z_]+/g, "")
    .replace(/(^|[^\\])\$(\d+)/g, "$1${$2}")
    .replace(/\$\{0(:[^}]*)?\}/g, "${99$1}"); // $0 is where the cursor ends up
}

/** A VS Code snippets file: { "Name": { prefix, body, description, scope } }. `lang` is for files made for one language. */
export function snippetsFromVsCode(file: unknown, lang: LanguageId | "all" = "all"): Snippet[] {
  if (!file || typeof file !== "object" || Array.isArray(file)) throw new Error("That is not a snippets file.");
  const out: Snippet[] = [];
  for (const [name, raw] of Object.entries(file as Record<string, { prefix?: unknown; body?: unknown; description?: unknown; scope?: unknown }>)) {
    const prefixes = (Array.isArray(raw?.prefix) ? raw.prefix : [raw?.prefix]).filter((p): p is string => typeof p === "string" && !!p);
    const body = Array.isArray(raw?.body) ? raw.body.join("\n") : raw?.body;
    if (typeof body !== "string") continue;
    const scopes = typeof raw.scope === "string" ? raw.scope.split(",").map((s) => VS_LANG[s.trim()] ?? (s.trim() as LanguageId)) : [lang];
    for (const prefix of prefixes) for (const l of scopes) out.push({ id: `${name}:${prefix}:${l}`, prefix, label: name, body: bodyFromVsCode(body), lang: l });
  }
  if (!out.length) throw new Error("No snippets found in that file.");
  return out;
}

export function snippetsFor(lang: LanguageId): Completion[] {
  const isJs = lang === "javascript" || lang === "jsx" || lang === "typescript" || lang === "tsx";
  const isTs = lang === "typescript" || lang === "tsx";
  const all = [...BUILTIN, ...readUserSnippets(), ...(typeof localStorage === "undefined" ? [] : readExtensions().filter((e) => e.enabled).flatMap((e) => clean(e.snippets)))];
  return all
    .filter((s) => !s.lang || s.lang === "all" || s.lang === lang || (isJs && s.lang === "javascript") || (isTs && s.lang === "typescript"))
    .map((s) => snippetCompletion(s.body, { label: s.prefix, detail: s.label, type: "snippet" }));
}

const sources = new Map<LanguageId, CompletionSource>();
/** One lasting source per language: the editor tells sources apart by identity, so a new one per keystroke never gets to show its results. */
export function snippetSource(lang: LanguageId): CompletionSource {
  let source = sources.get(lang);
  if (!source) sources.set(lang, (source = (ctx) => completeFromList(snippetsFor(lang))(ctx)));
  return source;
}

const COVERED: Partial<Record<LanguageId, LanguageId[]>> = { jsx: ["javascript"], typescript: ["javascript"], tsx: ["javascript", "typescript"] };
/** Drops repeats: the same snippet twice, or for a language that already gets it from another (JSX from JavaScript). */
export function mergeSnippets(list: Snippet[]): Snippet[] {
  const key = (s: Snippet, lang = s.lang ?? "all") => JSON.stringify([s.prefix, s.body, lang]);
  const all = new Map(list.map((s) => [key(s), s]));
  return [...all.values()].filter((s) => !s.lang || s.lang === "all" || !["all" as const, ...(COVERED[s.lang] ?? [])].some((l) => all.has(key(s, l))));
}
