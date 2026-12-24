// Format Document with Prettier, which loads only when it is first used. The file's own indentation is the default; a
// .prettierrc in the project wins.
import type { Options, Plugin } from "prettier";
import { parseJsonc } from "./jsonc";
import { detectIndent, type LanguageId } from "./text";

type Loader = () => Promise<{ default: Plugin } | Plugin>;
const estree: Loader = () => import("prettier/plugins/estree") as Promise<Plugin>;
const babel: Loader = () => import("prettier/plugins/babel");
const typescript: Loader = () => import("prettier/plugins/typescript");
const postcss: Loader = () => import("prettier/plugins/postcss");
const html: Loader = () => import("prettier/plugins/html");
const markdown: Loader = () => import("prettier/plugins/markdown");
const yaml: Loader = () => import("prettier/plugins/yaml");

const LANGUAGES: Partial<Record<LanguageId, [parser: string, plugins: Loader[]]>> = {
  javascript: ["babel", [babel, estree]], jsx: ["babel", [babel, estree]],
  typescript: ["typescript", [typescript, estree]], tsx: ["typescript", [typescript, estree]],
  css: ["css", [postcss]], scss: ["scss", [postcss]],
  html: ["html", [html, postcss, babel, estree]],
  markdown: ["markdown", [markdown]], yaml: ["yaml", [yaml]],
};
export const canFormat = (language: LanguageId) => language in LANGUAGES;

const NUMBERS = ["printWidth", "tabWidth"] as const;
const FLAGS = ["useTabs", "semi", "singleQuote", "jsxSingleQuote", "bracketSpacing", "bracketSameLine", "singleAttributePerLine"] as const;
const WORDS = ["trailingComma", "arrowParens", "proseWrap", "quoteProps", "endOfLine", "htmlWhitespaceSensitivity"] as const;

/** The options in a .prettierrc written as JSON. Other formats, and options that name code to load, are ignored. */
export function readConfig(text: string | null): Options {
  let raw: Record<string, unknown>;
  try {
    raw = parseJsonc(text ?? "{}") as Record<string, unknown>;
  } catch {
    return {};
  }
  const out: Record<string, unknown> = {};
  for (const k of NUMBERS) if (Number.isInteger(raw?.[k])) out[k] = raw[k];
  for (const k of FLAGS) if (typeof raw?.[k] === "boolean") out[k] = raw[k];
  for (const k of WORDS) if (typeof raw?.[k] === "string") out[k] = raw[k];
  return out;
}

/** Throws with the place and reason when the code can't be parsed. */
export async function formatText(text: string, language: LanguageId, config: Options = {}): Promise<string> {
  const known = LANGUAGES[language];
  if (!known) throw new Error("No formatter for this language.");
  const [{ format }, ...plugins] = await Promise.all([import("prettier/standalone"), ...known[1].map((load) => load())]);
  const indent = detectIndent(text);
  try {
    return await format(text, {
      parser: known[0],
      plugins: plugins.map((p) => ("default" in p ? (p.default as Plugin) : p)),
      endOfLine: "auto",
      ...(indent === "\t" ? { useTabs: true } : { tabWidth: indent.length || 2 }),
      ...config,
    });
  } catch (e) {
    throw new Error(`Can't format: ${(e as Error).message.split("\n")[0]}`);
  }
}
