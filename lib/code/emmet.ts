// Emmet: "ul>li*3" becomes a list, "m10" becomes "margin: 10px;". Loaded the first time it could be useful.
import type { LanguageId } from "./text";

export type Abbreviation = { from: number; text: string; insert: string }; // insert is a snippet: ${1:name}
type Emmet = typeof import("emmet");
let loading: Promise<Emmet> | null = null;
const load = () => (loading ??= import("emmet").catch((e: unknown) => { loading = null; throw e; }));

const TAGS = new Set("a abbr address article aside audio b blockquote body br button canvas caption cite code col dd details dialog div dl dt em embed fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 head header hr html i iframe img input kbd label legend li link main map mark meta nav object ol optgroup option output p picture pre progress q s samp script section select small source span strong style sub summary sup svg table tbody td template textarea tfoot th thead time title tr u ul var video btn inp bq".split(" "));

/** Whether an abbreviation in markup is clearly meant as one: it starts with a real tag, a component, "." or "#". */
export function isMarkup(abbr: string): boolean {
  if (abbr === "!" || TAGS.has(abbr)) return true;
  const first = /^[\w-]*/.exec(abbr.replace(/^\(+/, ""))![0];
  return /[.#>*+[{^:]/.test(abbr) && !/[.#>*+^:]$/.test(abbr) && (TAGS.has(first) || /^[A-Z]|-/.test(first) || (!first && /^\(*[.#]/.test(abbr)));
}
/** In styles: short names with an optional value ("m10", "df", "p10-20", "bgc#f00"). */
export const isStyle = (abbr: string) => /^[a-z]{1,5}(:[a-z]+)?$|^[a-z]{1,5}[-:]?[\d#.][\w#.%-]*!?$/i.test(abbr);

/**
 * The abbreviation right before the cursor, expanded; null when there is none. `line` is the text of the line up to the
 * cursor and `start` where that line begins.
 */
export async function expandAbbreviation(line: string, start: number, language: LanguageId): Promise<Abbreviation | null> {
  const style = language === "css" || language === "scss";
  const jsx = language === "jsx" || language === "tsx" || language === "javascript" || language === "typescript";
  if (!line.trim() || line.length > 500) return null;
  const emmet = await load();
  const found = emmet.extract(line, line.length, { type: style ? "stylesheet" : "markup", lookAhead: false });
  if (!found) return null;
  const { abbreviation } = found;
  if (style ? !isStyle(abbreviation) || !/^\s*$|[{;]\s*$/.test(line.slice(0, found.location)) : !isMarkup(abbreviation)) return null;
  if (jsx && !/[.#>*+[{]/.test(abbreviation)) return null; // a single word is far more often a name
  try {
    const insert = emmet.default(abbreviation, {
      type: style ? "stylesheet" : "markup",
      syntax: style ? language : jsx ? "jsx" : "html",
      options: { "output.field": (index, placeholder) => (placeholder ? `\${${index}:${placeholder}}` : `\${${index}}`), "output.indent": "\t" },
    });
    // Unknown style names come back as they were ("foo: ;").
    if (!insert || (style && insert.startsWith(`${abbreviation}: `))) return null;
    return { from: start + found.location, text: abbreviation, insert };
  } catch {
    return null; // not finished yet, such as "ul>li["
  }
}
