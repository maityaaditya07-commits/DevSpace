// Suggestions from each language's own library: modules, functions, classes and their methods. Choosing one also adds the
// import it needs. The lists in public/libs were read from the languages themselves (their compilers and official indexes)
// and load the first time a file of that language is opened. In a list, "name(" is a function and "name#" a type.
import { pickedCompletion, type Completion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import type { EditorView } from "@codemirror/view";

export type Library = { names?: string; modules?: Record<string, string>; types?: Record<string, string>; statics?: Record<string, string> };

type Spec = {
  file: string;
  /** What to write to bring a name in; null when it needs nothing. No `add`: everything is always there. */
  add?: (module: string, name: string) => string;
  /** The module itself is what you import, and its contents are reached through its last part (Go's fmt.Println). */
  byModule?: boolean;
  /** The text before the cursor on this line is an import: the module being typed (group 1), or names out of one (group 1). */
  module?: RegExp;
  from?: RegExp;
  prefix?: string; // in front of names that come from a module ("std::")
  popular: string; // modules whose contents come first
  text?: string; // the types behind "…", […] and {…}
  list?: string;
  map?: string;
};

const DOTTED = /^\s*import\s+(?:static\s+)?([\w.]*)$/;
const LANGUAGES: Record<string, Spec> = {
  Python: { file: "python", add: (m, n) => (n ? `from ${m} import ${n}` : `import ${m}`), module: /^\s*(?:import\s+(?:.*,\s*)?|from\s+)([\w.]*)$/, from: /^\s*from\s+([\w.]+)\s+import\s+\(?(?:.*[,\s])?\w*$/, popular: "math random os sys json re datetime collections itertools functools pathlib time typing csv statistics string dataclasses enum heapq bisect copy decimal subprocess logging sqlite3 threading asyncio urllib.request numpy pandas matplotlib.pyplot requests", text: "str", list: "list", map: "dict" },
  Java: { file: "java", add: (m, n) => `import ${m}.${n};`, module: DOTTED, popular: "java.util java.util.function java.util.stream java.util.concurrent java.io java.nio.file java.time java.math java.text", text: "String" },
  Kotlin: { file: "kotlin", add: (m, n) => `import ${m}.${n}`, module: DOTTED, popular: "kotlin.math kotlin.random kotlin.time", text: "String" },
  Scala: { file: "scala", add: (m, n) => `import ${m}.${n}`, module: DOTTED, popular: "scala.collection.mutable scala.util scala.io scala.concurrent", text: "String" },
  "C#": { file: "csharp", add: (m) => `using ${m};`, module: /^\s*using\s+([\w.]*)$/, popular: "System System.Collections.Generic System.Linq System.Text System.IO System.Threading.Tasks", text: "String" },
  C: { file: "c", add: (m) => `#include <${m}>`, module: /^\s*#\s*include\s*<([\w./]*)$/, popular: "stdio.h stdlib.h string.h math.h ctype.h stdbool.h stdint.h time.h limits.h" },
  "C++": { file: "cpp", add: (m) => `#include <${m}>`, module: /^\s*#\s*include\s*<([\w./]*)$/, prefix: "std::", popular: "iostream vector string map unordered_map set algorithm cmath utility memory queue stack sstream fstream numeric functional array deque", text: "string" },
  Go: { file: "go", add: (m) => `import "${m}"`, byModule: true, module: /^\s*(?:import\s+(?:\w+\s+)?)?"([\w/.]*)$/, popular: "fmt strings strconv os errors sort math time bufio io net/http encoding/json sync context math/rand regexp log bytes path/filepath slices maps" },
  Rust: { file: "rust", add: (m, n) => `use ${m}::${n};`, module: /^\s*(?:pub\s+)?use\s+([\w:]*)$/, popular: "std::collections std::io std::fs std::rc std::sync std::cell std::time std::thread std::env std::fmt std::path", text: "str", list: "Vec" },
  Dart: { file: "dart", add: (m) => `import '${m}';`, module: /^\s*import\s+['"]([\w:]*)$/, popular: "dart:math dart:convert dart:io dart:async dart:collection", text: "String", list: "List", map: "Map" },
  Swift: { file: "swift", add: (m) => `import ${m}`, module: /^\s*import\s+(\w*)$/, popular: "Foundation", text: "String", list: "Array", map: "Dictionary" },
  Ruby: { file: "ruby", add: (m) => `require "${m}"`, module: /^\s*require\s+['"]([\w/-]*)$/, popular: "json set date time csv net/http securerandom fileutils", text: "String", list: "Array", map: "Hash" },
  Perl: { file: "perl", add: (m, n) => (n ? `use ${m} qw(${n});` : `use ${m};`), module: /^\s*use\s+([\w:]*)$/, popular: "List::Util POSIX Data::Dumper Scalar::Util" },
  Julia: { file: "julia", add: (m) => `using ${m}`, module: /^\s*(?:using|import)\s+(\w*)$/, popular: "Dates Random Statistics LinearAlgebra Printf" },
  Haskell: { file: "haskell", add: (m, n) => (/^Data\.(Map|IntMap|Set|IntSet|Sequence|Char8)/.test(m) ? `import qualified ${m} as ${m.split(".")[1]}` : n ? `import ${m} (${n})` : `import ${m}`), module: /^\s*import\s+(?:qualified\s+)?([\w.]*)$/, from: /^\s*import\s+(?:qualified\s+)?([\w.]+)\s*\((?:.*,\s*)?[\w']*$/, popular: "Data.List Data.Char Data.Maybe Control.Monad Data.IORef Text.Read System.IO" },
  Nim: { file: "nim", add: (m) => `import ${m}`, module: /^\s*import\s+(?:.*,\s*)?(?:std\/)?(\w*)$/, from: /^\s*from\s+(\w+)\s+import\s+(?:.*,\s*)?\w*$/, popular: "strutils sequtils tables math algorithm os times random strformat sets json" },
  R: { file: "r", add: (m) => `library(${m})`, module: /^\s*library\((\w*)$/, popular: "" },
  Lua: { file: "lua", popular: "", text: "string" }, PHP: { file: "php", popular: "" }, OCaml: { file: "ocaml", popular: "" }, Elixir: { file: "elixir", popular: "" }, "Shell Script": { file: "shell", popular: "" },
};
export const hasLibrary = (language: string) => language in LANGUAGES;

// ---------------------------------------------------------------- loading

const loaded = new Map<string, Library>();
const loading = new Map<string, Promise<Library | null>>();
let get = async (file: string): Promise<Library> => {
  const r = await fetch(`/libs/${file}.json`);
  if (!r.ok) throw new Error(`No library list (${r.status})`);
  return (await r.json()) as Library;
};
/** Tests read the lists from disk. */
export const setLibrarySource = (fn: typeof get) => { get = fn; };

function fetchOnce(file: string): Promise<Library | null> {
  let p = loading.get(file);
  if (!p) {
    p = get(file).then((lib) => (loaded.set(file, lib), lib), () => (loading.delete(file), null)); // offline: asked again next time
    loading.set(file, p);
  }
  return p;
}
const PACKAGES = "python-packages"; // numpy, pandas and other popular packages, fetched when a file mentions one
const PACKAGE = /^\s*(?:import|from)\s+(numpy|pandas|matplotlib|scipy|sklearn|sympy|requests|bs4|networkx|PIL|yaml|seaborn|statsmodels|cv2|skimage|sqlalchemy|jinja2|pydantic|regex|lxml|nltk|altair|plotly|tqdm|attrs|dateutil|pytz|rich|polars|pygame|flask|django|fastapi)\b/m;

export async function loadLibrary(language: string): Promise<Library | null> {
  const spec = LANGUAGES[language];
  return spec ? fetchOnce(spec.file) : null;
}

/** Whether the loaded list has this name, so the plain keyword of the same name isn't offered beside it. */
const labels = new WeakMap<Library, Set<string>>();
export function libraryHas(language: string, name: string): boolean {
  const spec = LANGUAGES[language];
  const lib = spec && loaded.get(spec.file);
  if (!lib) return false;
  let set = labels.get(lib);
  if (!set) labels.set(lib, (set = new Set(index(lib, spec).map((e) => e.label))));
  return set.has(name);
}

// ---------------------------------------------------------------- reading the lists

const split = (list: string | undefined) => (list ? list.split(" ") : []);
const bare = (n: string) => n.replace(/[(#]$/, "");
const kindOf = (n: string): Completion["type"] => (n.endsWith("(") ? "function" : n.endsWith("#") ? "class" : /^[A-Z_\d]+$/.test(n) ? "constant" : "variable");

type Entry = { label: string; lower: string; type: Completion["type"]; module?: string; boost: number };
const indexes = new WeakMap<Library, Entry[]>();
/** Every name that can be typed bare, with the module it comes from. */
function index(lib: Library, spec: Spec): Entry[] {
  let out = indexes.get(lib);
  if (out) return out;
  const popular = new Set(spec.popular.split(" "));
  out = split(lib.names).map((n) => ({ label: bare(n), lower: bare(n).toLowerCase(), type: kindOf(n), boost: 1 }));
  for (const [module, list] of Object.entries(lib.modules ?? {})) {
    const known = popular.has(module);
    // Python's modules are used by name too (math.sqrt), Go's always are.
    if (spec.byModule || spec.file === "python") out.push({ label: spec.byModule ? module.split("/").pop()! : module, lower: module.split("/").pop()!.toLowerCase(), type: "namespace", module, boost: known ? 2 : -8 });
    if (!spec.byModule) for (const n of split(list)) out.push({ label: bare(n), lower: bare(n).toLowerCase(), type: kindOf(n), module, boost: known ? 0 : -15 });
  }
  indexes.set(lib, out);
  return out;
}

const MAX = 200;
const listed = (names: string[], detail: string, boost = 0): Completion[] => [...new Set(names)].map((n) => ({ label: bare(n), type: kindOf(n) === "function" && detail ? "method" : kindOf(n), detail: detail || undefined, boost }));

// ---------------------------------------------------------------- what a name in the file is

/** Names given to modules in this file: `import numpy as np`, `from os import path`, `import f "fmt"`. */
export function aliases(text: string, language: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (language === "Python") {
    for (const m of text.matchAll(/^\s*import\s+(.+)$/gm)) for (const part of m[1].split("#")[0].split(",")) {
      const [, module, as] = /^\s*([\w.]+)(?:\s+as\s+(\w+))?\s*$/.exec(part) ?? [];
      if (module) out[as ?? module] = module;
    }
    for (const m of text.matchAll(/^\s*from\s+([\w.]+)\s+import\s+\(?([^)\n#]+)/gm)) for (const part of m[2].split(",")) {
      const [, name, as] = /^\s*(\w+)(?:\s+as\s+(\w+))?\s*$/.exec(part) ?? [];
      if (name) out[as ?? name] = `${m[1]}.${name}`;
    }
  } else if (language === "Haskell") {
    for (const m of text.matchAll(/^\s*import\s+(?:qualified\s+)?([\w.]+)(?:\s+qualified)?(?:\s+as\s+(\w+))?/gm)) out[m[2] ?? m[1]] = m[1];
  } else if (language === "Go") {
    for (const m of text.matchAll(/^\s*(?:import\s+)?(?:(\w+)\s+)?"([\w/.]+)"\s*$/gm)) out[m[1] ?? m[2].split("/").pop()!] = m[2];
  }
  return out;
}

// What some well-known calls give back, where the name of the call doesn't say it.
const GIVES: [RegExp, string][] = [
  [/^(pd|pandas)\.(read_\w+|DataFrame|concat|merge|pivot_table)$/, "DataFrame"], [/^(np|numpy)\.(array|zeros|ones|arange|linspace|eye|full|empty|random\.\w+|dot|concatenate|reshape|where)$/, "ndarray"],
  [/^plt\.subplots$/, "Axes"], [/^plt\.figure$/, "Figure"], [/^requests\.\w+$/, "Response"], [/^Image\.(open|new)$/, "Image"], [/^nx\.\w+$/, "Graph"], [/^open$/, "file"], [/^(re)\.(match|search|fullmatch)$/, "Match"], [/^input$/, "str"],
  [/^datetime\.(now|today|strptime)$/, "datetime"], [/^(datetime\.)?date\.today$/, "date"], [/^sqlite3\.connect$/, "Connection"], [/^\w+\.cursor$/, "Cursor"], [/^\w+\.(split|splitlines)$/, "list"], [/^(sorted|list)$/, "list"], [/^\w+\.(strip|lower|upper|join|replace|format)$/, "str"],
];
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The type of a variable, worked out from how it was declared; null when that isn't clear. */
export function typeOf(name: string, before: string, language: string, lib: Library): string | null {
  const spec = LANGUAGES[language];
  const types = lib.types ?? {};
  const known = (t: string | undefined): string | null => {
    if (!t) return null;
    const last = t.split(/::|\./).filter(Boolean).pop() ?? "";
    return [t, last, last[0]?.toUpperCase() + last.slice(1)].find((x) => Object.hasOwn(types, x)) ?? null;
  };
  const n = escape(name);
  const lines = before.split("\n");
  for (let i = lines.length - 1, seen = 0; i >= 0 && seen < 2000; i--, seen++) {
    const line = lines[i];
    if (!line.includes(name)) continue;
    // items: List<String>, s: &mut String, def f(name: str)
    const noted = new RegExp(`(?:^|[^\\w.])${n}\\s*:\\s*&?(?:mut\\s+)?(?:\\w+::)*([A-Za-z][\\w.]*|\\[)`).exec(line)?.[1];
    if (noted === "[" && spec.list) return known(spec.list);
    if (known(noted)) return known(noted);
    const given = new RegExp(`(?:^|[^\\w.])(?:\\w+\\s*,\\s*)?${n}\\s*(?:,\\s*\\w+\\s*)?:?=(?!=)\\s*(.*)$`).exec(line)?.[1] ?? new RegExp(`\\b(?:with|async with)\\s+(.+?)\\s+as\\s+${n}\\b`).exec(line)?.[1];
    if (given) {
      const from = given.replace(/^(?:&|\*|await\s+|new\s+|const\s+|final\s+)+/, "");
      const lead = from[0];
      if (/^(?:[fFrRbBuU]{0,2}["'`])/.test(from)) return known(spec.text);
      if (lead === "[") return known(spec.list);
      if (lead === "{") return known(language === "Python" && !/^\{\s*(?:\}|["'\w]+\s*:)/.test(from) ? "set" : spec.map);
      const call = /^([A-Za-z_][\w.:]*)\s*(?:<[^()]*>)?\s*!?\s*[({[]/.exec(from)?.[1] ?? /^([A-Z]\w*)\.new\b/.exec(from)?.[1];
      if (call) {
        const gives = GIVES.find(([re]) => re.test(call))?.[1];
        const type = (gives && known(gives)) ?? known(call) ?? known(call.replace(/(::|\.)\w+$/, "")) ?? (call === "vec" ? known("Vec") : null);
        if (type) return type;
      }
    }
    // ArrayList<String> items, std::vector<int> v, strings.Builder b (Go puts the name first)
    const typed = new RegExp(`((?:\\w+(?:::|\\.))*[A-Za-z]\\w*)\\s*(?:<[^;=()]*>)?\\s*[&*?]*\\s+[&*]?${n}\\s*(?:[;=,){(:[]|$)`).exec(line)?.[1];
    if (known(typed)) return known(typed);
    if (language === "Go") {
      const later = new RegExp(`\\b${n}\\s+\\*?((?:\\w+\\.)?\\w+)`).exec(line)?.[1] ?? new RegExp(`\\b${n}\\s*:=\\s*&?((?:\\w+\\.)\\w+)\\{`).exec(line)?.[1];
      if (known(later)) return known(later);
    }
  }
  return null;
}

// ---------------------------------------------------------------- adding the import

/** Where a new import line goes and what it says; null when the file has it already. */
export function importEdit(text: string, language: string, module: string, name: string): { at: number; insert: string } | null {
  const spec = LANGUAGES[language];
  if (!spec?.add) return null;
  const line = spec.add(module, name);
  const m = escape(module);
  const n = escape(name);
  const there: Record<string, RegExp> = {
    Python: name ? new RegExp(`^\\s*from\\s+${m}\\s+import\\s+(?:\\(?[^)\\n]*\\b${n}\\b|\\*)`, "m") : new RegExp(`^\\s*import\\s+(?:.*,\\s*)?${m}\\s*(?:,|#|$)`, "m"),
    Go: new RegExp(`^\\s*(?:import\\s+)?(?:\\w+\\s+)?"${m}"`, "m"),
    Rust: new RegExp(`^\\s*(?:pub\\s+)?use\\s+${m}::(?:${n}\\b|\\*|\\{[^}]*\\b${n}\\b)`, "m"),
    Haskell: new RegExp(`^\\s*import\\s+(?:qualified\\s+)?${m}(?:\\s*$|\\s+(?:qualified|as)|[^\\n]*\\b${n}\\b)`, "m"),
    Perl: new RegExp(`^\\s*use\\s+${m}\\b[^;\\n]*\\b${n}\\b`, "m"), Nim: new RegExp(`^\\s*(?:import|from)\\s[^\\n]*\\b${m}\\b`, "m"), Julia: new RegExp(`^\\s*(?:using|import)\\s[^\\n]*\\b${m}\\b`, "m"),
    Dart: new RegExp(`^\\s*import\\s+['"]${m}['"]`, "m"), Ruby: new RegExp(`^\\s*require\\s+['"]${m}['"]`, "m"),
    C: new RegExp(`^\\s*#\\s*include\\s*<${m}>`, "m"), "C++": new RegExp(`^\\s*#\\s*include\\s*<(?:${m}|bits/stdc\\+\\+\\.h)>`, "m"),
  };
  const has = there[language] ?? new RegExp(`^\\s*(?:import|using)\\s+${m}(?:\\.(?:${n}|\\*|_)|(?=\\s*;?\\s*$))`, "m");
  if (has.test(text)) return null;
  if (language === "Go") {
    const block = /^import\s*\(\n/m.exec(text);
    if (block) return { at: block.index + block[0].length, insert: `\t"${module}"\n` };
  }
  if (language === "Python" && name) {
    const same = new RegExp(`^from\\s+${m}\\s+import\\s+[\\w, ]+$`, "m").exec(text); // from math import pi → from math import pi, sqrt
    if (same) return { at: same.index + same[0].trimEnd().length, insert: `, ${name}` };
  }
  const head = { Python: /^(?:import|from)\s.*$/gm, Rust: /^use\s.*;$/gm, C: /^\s*#\s*include.*$/gm, "C++": /^\s*#\s*include.*$/gm, Ruby: /^require.*$/gm, Perl: /^use\s.*;$/gm, R: /^library\(.*$/gm, "C#": /^using\s+[\w.]+;$/gm }[language] ?? /^(?:import|using)\s.*$/gm;
  let last: RegExpExecArray | null = null;
  for (let hit = head.exec(text); hit; hit = head.exec(text)) last = hit;
  if (last) return { at: last.index + last[0].length, insert: `\n${line}` };
  // None yet: after the lines that must come first.
  const first = { Java: /^\s*package\s.*;$/m, Kotlin: /^\s*package\s.*$/m, Scala: /^\s*package\s.*$/m, Go: /^\s*package\s.*$/m, Haskell: /^module\s[\s\S]*?\bwhere\b.*$/m, Python: /^(?:#!.*\n)?(?:#.*coding.*\n)?(?:\s*(?:"""[\s\S]*?"""|'''[\s\S]*?'''))?/, Perl: /^(?:#!.*)/, Ruby: /^(?:#.*\n?)+/ }[language]?.exec(text);
  const at = first?.[0] ? first.index + first[0].trimEnd().length : 0;
  return at ? { at, insert: `\n\n${line}${/^\n\s*\n|^\s*$/.test(text.slice(at)) ? "" : "\n"}` } : { at: 0, insert: `${line}\n${/^\s*(?:$|\n)/.test(text) ? "" : "\n"}` };
}

const withImport = (language: string, module: string | undefined, name: string, insert: string) => (view: EditorView, c: Completion, from: number, to: number) => {
  const edit = module ? importEdit(view.state.doc.toString(), language, module, name) : null;
  // An import never goes below the word it is for, such as in a script whose imports come late.
  const add = edit && edit.at <= from ? edit : null;
  const at = from + (add?.insert.length ?? 0) + insert.length;
  view.dispatch({ changes: [...(add ? [{ from: add.at, insert: add.insert }] : []), { from, to, insert }], selection: { anchor: at }, userEvent: "input.complete", annotations: pickedCompletion.of(c), scrollIntoView: true });
};

// ---------------------------------------------------------------- the suggestions

const COMMON: Record<string, string[]> = { Python: ["str", "list", "dict"], Ruby: ["String", "Array", "Hash"] }; // offered when a value's type isn't clear

export function librarySuggestions(ctx: CompletionContext, language: string, lib: Library, packages: Library | null = null): CompletionResult | null {
  const spec = LANGUAGES[language];
  if (!spec) return null;
  const line = ctx.state.doc.lineAt(ctx.pos);
  const before = line.text.slice(0, ctx.pos - line.from);
  const word = /[A-Za-z_]\w*[!?]?$|$/.exec(before)![0];
  const from = ctx.pos - word.length;
  const modules = packages ? { ...lib.modules, ...packages.modules } : lib.modules ?? {};
  const types = packages ? { ...packages.types, ...lib.types } : lib.types ?? {};
  const both: Library = { ...lib, types };

  // ---- inside an import
  const names = spec.from?.exec(before);
  if (names) return Object.hasOwn(modules, names[1]) ? { from, options: listed(split(modules[names[1]]), "") } : null;
  const importing = spec.module?.exec(before);
  if (importing) {
    const typed = importing[1];
    if (!typed && !ctx.explicit && !/["'<\s(]$/.test(before)) return null;
    const popular = new Set(spec.popular.split(" "));
    const options: Completion[] = Object.keys(modules).map((m) => ({ label: m, type: "namespace", boost: popular.has(m) ? 5 : 0 }));
    // import java.util.Sc… : the classes in the package before the last dot
    const cut = Math.max(typed.lastIndexOf("."), typed.lastIndexOf("::"));
    const inside = cut > 0 ? typed.slice(0, cut) : "";
    if (inside && language !== "Python" && Object.hasOwn(modules, inside)) {
      const sep = typed.includes("::") ? "::" : ".";
      options.push(...split(modules[inside]).map((n) => ({ label: `${inside}${sep}${bare(n)}`, type: kindOf(n), boost: 3 })));
    }
    return { from: ctx.pos - typed.length, options, validFor: /^[\w./]*$/ };
  }

  // ---- after a dot, :: or ->
  const member = /((?:[\w$]+(?:\(\))?(?:\.|::))*[\w$]+(?:\(\))?|["'`\])}])\s*(\??\.|::|->|:)$/.exec(before.slice(0, before.length - word.length));
  if (member && !(member[2] === ":" && language !== "Lua")) {
    const [, owner] = member;
    const doc = ctx.state.doc.toString();
    const last = /["'`]$/.test(owner) ? null : owner;
    const statics = lib.statics ?? {};
    if (last) {
      const given = aliases(doc, language);
      const [head, ...rest] = last.split(/\.|::/);
      const full = [given[head] ?? head, ...rest].join(language === "Rust" ? "::" : ".");
      const mod = Object.hasOwn(modules, full) ? full : spec.byModule ? Object.keys(modules).find((m) => m.split("/").pop() === last) : language === "Rust" && Object.hasOwn(modules, `std::${full}`) ? `std::${full}` : undefined;
      if (language === "C++" && last === "std") {
        const options = index(lib, spec).filter((e) => e.module && e.label.toLowerCase().startsWith(word.toLowerCase())).slice(0, 600).map((e): Completion => ({ label: e.label, type: e.type, detail: `<${e.module}>`, boost: e.boost, apply: withImport(language, e.module, e.label, e.label) }));
        return { from, options };
      }
      if (mod) {
        const parts = Object.keys(modules).filter((m) => m.startsWith(`${mod}.`)).map((m) => m.slice(mod.length + 1).split(".")[0]);
        const need = spec.byModule || (language === "Python" && !Object.hasOwn(given, head)); // using a module adds its import
        return { from, options: [...listed(split(modules[mod]), mod, 5).map((o) => (need ? { ...o, apply: withImport(language, mod, "", o.label) } : o)), ...[...new Set(parts)].map((label): Completion => ({ label, type: "namespace" }))], validFor: /^\w*$/ };
      }
      const named = full.split(/\.|::/).pop()!;
      const own = Object.hasOwn(statics, last) ? last : Object.hasOwn(statics, named) && member[2] !== "->" && /^[A-Z]/.test(named) ? named : null;
      if (own && !/\)$/.test(last)) return { from, options: listed(split(statics[own]), own, 5), validFor: /^\w*[!?]?$/ };
      if (/^[A-Z]/.test(named) && language === "Python" && Object.hasOwn(types, named)) return { from, options: listed(split(types[named]), named, 5), validFor: /^\w*$/ };
    }
    if (member[2] === "::" && language !== "Ruby") return null;
    const text = ctx.state.sliceDoc(Math.max(0, line.from - 60_000), ctx.pos - word.length - member[2].length);
    const type = !last ? (/["'`]/.test(owner) ? spec.text : owner === "]" ? spec.list : null) : /^\w+$/.test(last) ? typeOf(last, text, language, both) : null;
    if (type && Object.hasOwn(types, type)) return { from, options: listed(split(types[type]), type, 5), validFor: /^\w*[!?]?$/ };
    const guess = (COMMON[language] ?? [spec.text, spec.list, spec.map]).filter((t): t is string => !!t && Object.hasOwn(types, t));
    if (!guess.length || (!word && !ctx.explicit)) return null; // nothing certain: wait for a letter
    return { from, options: guess.flatMap((t) => listed(split(types[t]), t, -5)).filter((o, i, all) => all.findIndex((x) => x.label === o.label) === i), validFor: /^\w*[!?]?$/ };
  }

  // ---- a plain name
  if (word.length < (ctx.explicit ? 1 : 2) || /[\w$]\.\s*$|\d$/.test(before.slice(0, -word.length))) return null;
  const typed = word.toLowerCase();
  const all = [...index(lib, spec), ...(packages ? index(packages, spec).filter((e) => e.type === "class" && /^(numpy|pandas|sklearn|flask|fastapi|pydantic|bs4)\b/.test(e.module ?? "")) : [])];
  const near = all.filter((e) => e.lower.startsWith(typed) && !(language === "Python" && !e.module)); // Python's built-in names come with its syntax package
  if (!near.length) return null;
  const doc = ctx.state.doc.toString();
  const open = language === "C++" && /^\s*using\s+namespace\s+std\s*;/m.test(doc);
  const seen = new Set<string>();
  const options = near.sort((a, b) => Number(b.label.startsWith(word)) - Number(a.label.startsWith(word)) || b.boost - a.boost || a.label.length - b.label.length).slice(0, MAX).flatMap((e): Completion[] => {
    if (!e.module) return [{ label: e.label, type: e.type, boost: e.boost }];
    const key = `${e.label} ${e.module}`;
    if (seen.has(key)) return [];
    seen.add(key);
    const insert = spec.prefix && !open && !/^[A-Z_\d]+$/.test(e.label) ? `${spec.prefix}${e.label}` : e.label;
    return [{ label: e.label, type: e.type, detail: e.type === "namespace" ? "adds its import" : e.module, boost: e.boost, apply: withImport(language, e.module, e.type === "namespace" ? "" : e.label, insert) }];
  });
  return { from, options };
}

const quiet = /string|comment/i;
/** One lasting source per language (the editor tells sources apart by identity). `busy`: a language server answers instead. */
export function librarySource(language: string, syntaxAt: (ctx: CompletionContext) => string, busy: (ctx: CompletionContext) => boolean): (ctx: CompletionContext) => CompletionResult | null | Promise<CompletionResult | null> {
  const spec = LANGUAGES[language];
  return (ctx) => {
    if (!spec || busy(ctx)) return null;
    const line = ctx.state.doc.lineAt(ctx.pos);
    if (quiet.test(syntaxAt(ctx)) && !spec.module?.test(line.text.slice(0, ctx.pos - line.from))) return null;
    const packs = language === "Python" && PACKAGE.test(ctx.state.sliceDoc(0, 20_000));
    const lib = loaded.get(spec.file);
    const extra = packs ? loaded.get(PACKAGES) : null;
    if (lib && extra !== undefined) return librarySuggestions(ctx, language, lib, extra);
    return Promise.all([fetchOnce(spec.file), packs ? fetchOnce(PACKAGES) : null]).then(([l, x]) => (l && !ctx.aborted ? librarySuggestions(ctx, language, l, x) : null));
  };
}
