// Format Document: Prettier for the web languages, and for the others the formatters their own communities use (gofmt,
// ruff, clang-format...), built for the browser. Each loads only when it is first used, and the code never leaves this
// computer. The file's own indentation is the default; a .prettierrc in the project wins.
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

type Wasm = { default: (input?: BufferSource) => Promise<unknown> };
type Native = { pack: string; run: (text: string, path: string, indent: string) => Promise<string> };
let bytes: (pack: string) => Promise<BufferSource | undefined> = async () => undefined;
/** Tests read the formatters from disk; the browser fetches them. */
export const setFormatterSource = (fn: typeof bytes) => { bytes = fn; };
const ready = new Map<string, Promise<unknown>>();
async function start<T extends Wasm>(pack: string, load: () => Promise<T>): Promise<T> {
  const m = await load();
  if (!ready.has(pack)) ready.set(pack, bytes(pack).then((b) => m.default(b)).catch((e: unknown) => { ready.delete(pack); throw e; }));
  await ready.get(pack);
  return m;
}
const layout = (indent: string) => ({ indent_style: indent === "\t" ? "tab" as const : "space" as const, indent_width: indent === "\t" ? 4 : indent.length || 4 });

const clang: Native = { pack: "clang-format", run: async (text, path, indent) => {
  const m = await start("clang-format", () => import("@wasm-fmt/clang-format/web"));
  const width = indent === "\t" ? 4 : indent.length || 4;
  const file = `main.${(/\.(\w+)$/.exec(path)?.[1] ?? "cpp").replace(/^(ino|pde|h|hh|hpp)$/i, "cpp").toLowerCase()}`;
  return m.format(text, file, `{BasedOnStyle: Google, IndentWidth: ${width}, TabWidth: ${width}, UseTab: ${indent === "\t" ? "ForIndentation" : "Never"}, AccessModifierOffset: -${width}, ColumnLimit: 100, SortIncludes: false, AllowShortFunctionsOnASingleLine: Empty, DerivePointerAlignment: false}`);
} };
const NATIVE: Record<string, Native> = {
  C: clang, "C++": clang, Java: clang, "C#": clang, "Objective-C": clang, Arduino: clang, ProtoBuf: clang,
  Go: { pack: "gofmt", run: async (text) => (await start("gofmt", () => import("@wasm-fmt/gofmt/web"))).format(text) },
  Python: { pack: "ruff_fmt", run: async (text, path, indent) => (await start("ruff_fmt", () => import("@wasm-fmt/ruff_fmt/web"))).format(text, path, layout(indent)) },
  Lua: { pack: "lua_fmt", run: async (text, _path, indent) => (await start("lua_fmt", () => import("@wasm-fmt/lua_fmt/web"))).format(text, layout(indent)) },
  // Its own start-up asks for a browser feature it wasn't built for ("illegal cast"), so it is started by hand.
  Dart: { pack: "dart_fmt", run: async (text, path) => {
    const m = await import("@wasm-fmt/dart_fmt/web");
    await start("dart_fmt", async () => ({ default: async (b) => m.initSync(await WebAssembly.compile(b ?? await (await fetch(new URL("@wasm-fmt/dart_fmt/wasm", import.meta.url))).arrayBuffer())) }));
    return m.format(text, path);
  } },
  "Shell Script": { pack: "shfmt", run: async (text, path, indent) => (await start("shfmt", () => import("@wasm-fmt/shfmt/web"))).format(text, path, { indent: indent === "\t" ? 0 : indent.length || 2 }) },
  SQL: { pack: "sql_fmt", run: async (text, path, indent) => (await start("sql_fmt", () => import("@wasm-fmt/sql_fmt/web"))).format(text, path, layout(indent)) },
  Zig: { pack: "zig_fmt", run: async (text) => (await start("zig_fmt", () => import("@wasm-fmt/zig_fmt/web"))).format(text) },
  PHP: { pack: "mago_fmt", run: async (text, path) => (await start("mago_fmt", () => import("@wasm-fmt/mago_fmt/web"))).format(text, path) },
};
export const FORMATTER_PACKS = [...new Set(Object.values(NATIVE).map((n) => n.pack))];
export const canFormat = (language: LanguageId, name = "") => language in LANGUAGES || name in NATIVE;

/** Formats a language that Prettier doesn't know. Throws with the reason when the code can't be parsed. */
export async function formatNative(text: string, name: string, path: string): Promise<string> {
  const indent = /^[ \t]+\S/m.test(text) ? detectIndent(text) : "    ";
  try {
    return await NATIVE[name].run(text, path.split("/").pop() ?? path, indent);
  } catch (e) {
    const said = typeof e === "string" ? e : (e as Error).message;
    throw new Error(`Can't format: ${said.replace(/\u001b\[[\d;]*m/g, "").split("\n").find((l) => l.trim())?.slice(0, 200) ?? "the code has a mistake in it"}`);
  }
}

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
