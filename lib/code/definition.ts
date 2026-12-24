// Go to Definition without a language service (browser sessions): finds where a name is declared, in any file.
import type { Files } from "../files";

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export type ProjectSymbol = { name: string; kind: string; path: string; line: number; col: number };
const DECLARED = /^\s*(?:(?:export|default|pub|public|private|protected|static|async|final|abstract|declare)\s+)*(function\s*\*?|class|interface|type|enum|const|let|var|def|func|fn|struct|trait)\s+(?:\([^)]*\)\s*)?([\w$]+)/;
/** The same search for the local service, which looks through files itself. */
export const DECLARED_PATTERN = (term: string) => `^\\s*((pub|public|private|protected|static|async|final|abstract)\\s+)*(def|class|func|fn|struct|trait|interface|enum|type)\\s+(\\([^)]*\\)\\s*)?\\w*${escape(term)}`;

/** What a line declares, if anything. */
export function declared(text: string): { name: string; kind: string; col: number } | null {
  const m = DECLARED.exec(text);
  return m ? { name: m[2], kind: m[1].replace(/\W+$/, ""), col: m[0].length - m[2].length + 1 } : null;
}

/** Everything declared at the start of a line, in any file, whose name contains `term`. */
export function projectSymbols(files: Files, term: string, max = 200): ProjectSymbol[] {
  const want = term.toLowerCase();
  const out: ProjectSymbol[] = [];
  for (const path of Object.keys(files).sort()) {
    if (!/\.(m|c)?(j|t)sx?$|\.(py|go|rs|java|c|h|cpp|hpp)$/i.test(path)) continue;
    const lines = files[path].split("\n");
    for (let i = 0; i < lines.length && out.length < max; i++) {
      const d = declared(lines[i]);
      if (d && d.name.toLowerCase().includes(want)) out.push({ ...d, path, line: i + 1 });
    }
  }
  return out;
}

/** Declarations of `name`, the current file first: functions, classes, variables, imports aside, CSS classes and ids. */
export function findDefinitions(files: Files, name: string, current: string): { path: string; line: number; col: number }[] {
  if (!/^[\w$-]+$/.test(name)) return [];
  const n = escape(name);
  const code = new RegExp(`(?:\\b(?:function\\s*\\*?|class|interface|type|enum|const|let|var|def)\\s+|^\\s*(?:(?:async|static|get|set|public|private)\\s+)*(?=[\\w$]+\\s*\\([^)]*\\)\\s*\\{))(${n})(?![\\w$])`);
  const style = new RegExp(`[.#](${n})(?![\\w-])[^;{}]*\\{`);
  const id = new RegExp(`\\bid\\s*=\\s*["'](${n})["']`);
  const out: { path: string; line: number; col: number }[] = [];
  for (const path of Object.keys(files).sort((a, b) => Number(b === current) - Number(a === current) || a.localeCompare(b))) {
    const re = /\.(css|scss|less)$/i.test(path) ? style : /\.html?$/i.test(path) ? id : /\.(m|c)?(j|t)sx?$|\.py$/i.test(path) ? code : null;
    if (!re) continue;
    files[path].split("\n").forEach((text, i) => {
      const m = re.exec(text);
      if (m) out.push({ path, line: i + 1, col: m.index + m[0].indexOf(m[1]) + 1 });
    });
  }
  return out;
}
