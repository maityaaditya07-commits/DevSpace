// Auto spacing: when you press Enter, the line you finished gets its spaces: a=b+c → a = b + c, if(x){ → if (x) {.
// It works on one line, never touches strings or comments, and leaves alone what could mean something else (a pointer,
// a generic type, a keyword argument). It is its own undo step.
import { ensureSyntaxTree, indentRange, syntaxTree } from "@codemirror/language";
import { Prec, type EditorState, type Extension } from "@codemirror/state";
import { keymap } from "@codemirror/view";

type Family = "braces" | "python" | "plain";
const FAMILY: Record<string, Family> = {
  Python: "python", Nim: "plain", Ruby: "plain", Lua: "plain", R: "plain", Julia: "plain", Elixir: "plain",
  ...Object.fromEntries(["JavaScript", "JavaScript JSX", "TypeScript", "TypeScript JSX", "Java", "C", "C++", "C#", "Go", "Rust", "Kotlin", "Swift", "Dart", "Scala", "PHP", "Arduino", "Zig", "Groovy", "Solidity", "Objective-C"].map((l) => [l, "braces" as const])),
};
export const canSpace = (language: string) => language in FAMILY;

const POINTERS = new Set(["C", "C++", "Go", "Rust", "C#", "Arduino", "Zig", "Objective-C"]); // a*b may declare a pointer
const PAIRS = /^(===|!==|\*\*=|<<=|>>=|&&=|\|\|=|\?\?=|==|!=|<=|>=|&&|\|\||=>|:=|\+=|-=|\*=|\/=|%=|\|=|&=|\^=|\?\?|<-)/;

/** The line with its spaces. `masked` marks the characters of strings, comments and markup; `named` says a "=" names an argument. */
export function spaceLine(line: string, language: string, masked: (i: number) => boolean = () => false, named: (i: number) => boolean = () => false): string {
  const family = FAMILY[language];
  if (!family) return line;
  const indent = /^\s*/.exec(line)![0].length;
  if (/^\s*(#\s*\w|@|import\b|from\b|use\b|package\b|<)/.test(line) && !(family === "python" && /^\s*from\b/.test(line)) && !/^\s*#\s*define/.test(line)) return line; // directives and imports have rules of their own
  let out = line.slice(0, indent);
  const spaceBefore = () => { if (out.trimEnd().length > 0 && !/\s$/.test(out)) out += " "; };
  for (let i = indent; i < line.length; ) {
    if (masked(i)) { out += line[i++]; continue; }
    const rest = line.slice(i);
    const c = line[i];
    const prev = line[i - 1] ?? "";
    const next = line[i + 1] ?? "";
    const after = (n: number) => { // the sign, then one space unless the line ends there
      out += line.slice(i, i + n);
      i += n;
      if (i < line.length && !/\s/.test(line[i])) out += " ";
    };
    const op = PAIRS.exec(rest)?.[0];
    const rustRange = prev === ".";
    if (op && !rustRange && i > indent && !(op === "<-" && !["Go", "R", "Scala"].includes(language)) && !(op === "<-" && language === "Go" && !/[\w)\]\s]/.test(prev)) && !/operator\s*$/.test(out) && !(/^(&&)$/.test(op) && POINTERS.has(language) && !/[\w)\]"'\s]/.test(prev)) && !(op === "&&" && language === "C++" && /(\b(auto|int|char|bool|double|float|long|string|\w+_t|[A-Z]\w*)|>)\s*$/.test(out))) {
      if (op === "<-" && language === "Go" && /chan\s*$/.test(out)) { out += op; i += 2; continue; }
      spaceBefore();
      after(op.length);
      continue;
    }
    if (c === "=" && i > indent && !/[=!<>~+\-*/%&|^:.?[]/.test(prev) && next !== "=" && next !== "~" && !named(i) && !/operator\s*$/.test(out) && !(family === "plain" && language === "Ruby" && /[\w?!]$/.test(prev) && next === ">")) {
      spaceBefore();
      after(1);
      continue;
    }
    if (c === "," && next && !/[\s)\]}>,]/.test(next)) { after(1); continue; }
    if (c === ";" && family === "braces" && next && !/[\s)};]/.test(next)) { after(1); continue; }
    // a+b, but not i++, 1e-5, -1 or a sign with a space on one side already
    if (/[+\-*/%]/.test(c) && /[\w)\]"'`]/.test(prev) && /[\w("'`]/.test(next) && !/(?:^|[^\w.])(?:\d[\d_]*\.?\d*|\.\d+)[eE]$/.test(line.slice(0, i)) && !(c === "*" && POINTERS.has(language)) && !(c === "%" && (language === "R" || language === "Ruby")) && !(c === "-" && language === "Rust" && next === ">") && !/\b(return|case|in|not|and|or|print|echo|yield|else)$/.test(line.slice(0, i)) && !(c === "/" && family === "braces" && next === "/")) {
      spaceBefore();
      after(1);
      continue;
    }
    if (c === "{" && family === "braces" && (prev === ")" || /(^|[^\w.])(else|do|try|finally|loop|unsafe)$/.test(line.slice(0, i)))) { spaceBefore(); out += c; i++; continue; }
    if (family === "braces" && c === "}" && /^\}(else|catch|finally|while)\b/.test(rest)) { out += "} "; i++; continue; }
    if (family === "braces" && c === "(" && /(^|[^\w.$])(if|for|while|switch|catch|when|foreach|elseif)$/.test(line.slice(0, i))) { spaceBefore(); out += c; i++; continue; }
    out += c;
    i++;
  }
  return out;
}

const QUIET = /string|comment|regexp?|template|jsx|heredoc|character|char$/i;

/** One line of a file, spaced; the same text when there is nothing to do. */
export function spaceLineAt(state: EditorState, pos: number, language: string): { from: number; to: number; insert: string } | null {
  if (!canSpace(language)) return null;
  const line = state.doc.lineAt(pos);
  if (line.length > 400 || !line.text.trim()) return null;
  const tree = syntaxTree(state);
  if (tree.length < line.to) return null; // not read that far yet
  const spans: [number, number][] = [];
  tree.iterate({
    from: line.from, to: line.to,
    enter: (n) => {
      if (n.name === "JSXEscape" || n.name === "Interpolation" || n.name === "TemplateString" || n.name === "FormatString" || !QUIET.test(n.name)) { if (n.name !== "TemplateString" && n.name !== "FormatString") return; }
      spans.push([n.from, n.to]);
      return false;
    },
  });
  const masked = (i: number) => spans.some(([a, b]) => line.from + i >= a && line.from + i < b);
  const named = (i: number) => {
    const at = tree.resolveInner(line.from + i, 1);
    if (language === "Python") return !/^(AssignStatement|UpdateStatement)$/.test(at.parent?.name ?? "");
    if (["R", "Kotlin", "Julia", "Swift", "Scala", "Nim", "C#", "PHP"].includes(language)) {
      // f(name = 1) is written with spaces in some and without in others: left the way it was typed
      const head = line.text.slice(0, i);
      return (head.match(/\(/g)?.length ?? 0) > (head.match(/\)/g)?.length ?? 0);
    }
    return false;
  };
  const insert = spaceLine(line.text, language, masked, named);
  return insert === line.text ? null : { from: line.from, to: line.to, insert };
}

const TIDIED = new Set(["Rust", "Kotlin", "Swift", "Scala", "Groovy", "Solidity", "PowerShell", "R", "Perl"]); // brackets say how deep a line is
/** For languages without a formatter here: indentation from the brackets, and the same spacing as while typing. */
export function tidyDocument(state: EditorState, language: string): string | null {
  if (!TIDIED.has(language) || !ensureSyntaxTree(state, state.doc.length, 3000)) return null;
  let next = state;
  const changes = [];
  for (let n = 1; n <= state.doc.lines; n++) {
    const edit = spaceLineAt(state, state.doc.line(n).from, language);
    if (edit) changes.push(edit);
  }
  if (changes.length) next = next.update({ changes }).state;
  if (!ensureSyntaxTree(next, next.doc.length, 3000)) return null;
  next = next.update({ changes: indentRange(next, 0, next.doc.length) }).state;
  return next.doc.toString().replace(/[ \t]+$/gm, "");
}

export function autoSpacing(language: string, on: () => boolean): Extension {
  if (!canSpace(language)) return [];
  return Prec.high(keymap.of([{
    key: "Enter",
    run: (view) => {
      const { state } = view;
      const { main, ranges } = state.selection;
      if (!on() || ranges.length > 1 || !main.empty || state.readOnly) return false;
      const line = state.doc.lineAt(main.head);
      if (state.sliceDoc(main.head, line.to).trim()) return false; // only a finished line, not one split in the middle
      const edit = spaceLineAt(state, main.head, language);
      if (edit) view.dispatch({ changes: edit, selection: { anchor: edit.from + edit.insert.length }, userEvent: "format.space" });
      return false; // and then Enter does what it always does
    },
  }]));
}
