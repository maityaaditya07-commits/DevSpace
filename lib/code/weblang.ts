// Help for HTML, CSS (SCSS, Less) and JSON from the language services VS Code itself uses (MIT). They run in the browser,
// so they work with and without a real folder, and load the first time such a file is open.
import type { CompletionItem, Diagnostic as LsDiagnostic, Hover } from "vscode-json-languageservice";
import type { LanguageId } from "./text";

export type WebLanguage = "html" | "css" | "scss" | "less" | "json" | "jsonc";
export type WebProblem = { from: number; to: number; message: string; severity: "error" | "warning" | "info" };
export type WebOption = { label: string; detail: string; docs: string; kind: string; from: number; to: number; insert: string; snippet: boolean; again: boolean; order: string };
export type WebHover = { from: number; to: number; text: string };

/** Which service a file belongs to, or null. Files JSON readers accept comments in are "jsonc". */
export function webLanguage(path: string, language: LanguageId): WebLanguage | null {
  const name = path.split("/").pop() ?? path;
  if (language === "json") return /\.(jsonc|code-workspace|code-snippets)$|^[jt]sconfig.*\.json$|^\.(eslintrc|babelrc|swcrc)/.test(name) || /(^|\/)\.vscode\//.test(path) ? "jsonc" : /\.(json5|map)$/.test(name) ? null : "json";
  if (/\.less$/i.test(name)) return "less";
  if (/\.sass$/i.test(name)) return null; // indented Sass has no braces: the parser would report every line
  return language === "css" || language === "scss" || language === "html" ? language : null;
}

// Descriptions of well-known files, from SchemaStore (the source VS Code uses). Only these addresses are ever asked for.
const SCHEMAS = [
  { uri: "https://www.schemastore.org/package.json", fileMatch: ["package.json"] },
  { uri: "https://www.schemastore.org/tsconfig.json", fileMatch: ["tsconfig.json", "tsconfig.*.json", "jsconfig.json"] },
];
const PLAIN = { textDocument: { completion: { completionItem: { documentationFormat: ["plaintext" as const] } }, hover: { dynamicRegistration: false, contentFormat: ["plaintext" as const] } } };

const css = once(() => import("vscode-css-languageservice").then(whole).then((m) => ({
  doc: m.TextDocument,
  css: m.getCSSLanguageService({ clientCapabilities: PLAIN }),
  scss: m.getSCSSLanguageService({ clientCapabilities: PLAIN }),
  less: m.getLESSLanguageService({ clientCapabilities: PLAIN }),
})));
const html = once(() => import("vscode-html-languageservice").then(whole).then((m) => ({ doc: m.TextDocument, service: m.getLanguageService({ clientCapabilities: PLAIN }) })));
const json = once(() => import("vscode-json-languageservice").then(whole).then((m) => {
  const service = m.getLanguageService({
    clientCapabilities: PLAIN,
    schemaRequestService: async (url) => {
      if (!SCHEMAS.some((s) => s.uri === url) && !/^https:\/\/(www|json)\.schemastore\.org\/[\w.-]+$/.test(url)) throw new Error("Only SchemaStore descriptions are used.");
      const res = await fetch(url);
      if (!res.ok) throw new Error(`SchemaStore answered ${res.status}`);
      return res.text();
    },
  });
  service.configure({ validate: true, allowComments: false, schemas: SCHEMAS });
  return { doc: m.TextDocument, service };
}));

/** Node hands these CommonJS packages over as `default`; browsers get the module itself. */
const whole = <T extends object>(m: T): T => ("TextDocument" in m ? m : (m as T & { default: T }).default);

function once<T>(load: () => Promise<T>): () => Promise<T> {
  let p: Promise<T> | null = null;
  return () => (p ??= load().catch((e: unknown) => { p = null; throw e; })); // a failed download is tried again
}

const plain = (d: CompletionItem["documentation"] | Hover["contents"]): string => {
  if (!d) return "";
  if (typeof d === "string") return d;
  if (Array.isArray(d)) return d.map((x) => plain(x)).filter(Boolean).join("\n\n");
  return d.value;
};
const uriOf = (path: string) => `file:///${path.split("/").map(encodeURIComponent).join("/")}`;
const LEVEL = { 1: "error", 2: "warning", 3: "info", 4: "info" } as const;

export async function webProblems(path: string, lang: WebLanguage, text: string): Promise<WebProblem[]> {
  const convert = (doc: { offsetAt: (p: LsDiagnostic["range"]["start"]) => number }, list: LsDiagnostic[]): WebProblem[] => list.slice(0, 100).map((d) => ({
    from: doc.offsetAt(d.range.start), to: doc.offsetAt(d.range.end), message: d.message, severity: LEVEL[d.severity ?? 1],
  }));
  if (lang === "html") return []; // browsers accept nearly anything, and so does VS Code
  if (lang === "json" || lang === "jsonc") {
    if (!text.trim()) return [];
    const { doc: D, service } = await json();
    const doc = D.create(uriOf(path), lang, 0, text);
    const ok = lang === "jsonc" ? "ignore" : "error";
    const list = await service.doValidation(doc, service.parseJSONDocument(doc), { comments: ok, trailingCommas: ok, schemaRequest: "ignore" });
    return convert(doc, list);
  }
  const s = await css();
  const doc = s.doc.create(uriOf(path), lang, 0, text);
  // Tailwind and other tools add their own @rules: those are not mistakes.
  return convert(doc, s[lang].doValidation(doc, s[lang].parseStylesheet(doc), { validate: true, lint: { unknownAtRules: "ignore", emptyRules: "ignore" } }));
}

const KINDS: Record<number, string> = { 3: "function", 6: "variable", 7: "class", 10: "property", 12: "constant", 13: "enum", 14: "keyword", 15: "text", 16: "constant", 21: "constant" };

export async function webComplete(path: string, lang: WebLanguage, text: string, pos: number): Promise<WebOption[]> {
  let items: CompletionItem[];
  let offsetAt: (p: { line: number; character: number }) => number;
  if (lang === "html") {
    const { doc: D, service } = await html();
    const doc = D.create(uriOf(path), lang, 0, text);
    const at = doc.positionAt(pos);
    const page = service.parseHTMLDocument(doc);
    const close = text[pos - 1] === ">" || text[pos - 1] === "/" ? service.doTagComplete(doc, at, page) : null;
    if (close) return []; // the editor closes tags itself
    items = service.doComplete(doc, at, page, { hideAutoCompleteProposals: true }).items as CompletionItem[];
    offsetAt = (p) => doc.offsetAt(p);
  } else if (lang === "json" || lang === "jsonc") {
    const { doc: D, service } = await json();
    const doc = D.create(uriOf(path), lang, 0, text);
    items = (await service.doComplete(doc, doc.positionAt(pos), service.parseJSONDocument(doc)))?.items ?? [];
    offsetAt = (p) => doc.offsetAt(p);
  } else {
    const s = await css();
    const doc = s.doc.create(uriOf(path), lang, 0, text);
    items = s[lang].doComplete(doc, doc.positionAt(pos), s[lang].parseStylesheet(doc), { triggerPropertyValueCompletion: true, completePropertyWithSemicolon: true }).items as CompletionItem[];
    offsetAt = (p) => doc.offsetAt(p);
  }
  return items.slice(0, 1000).map((i) => {
    const edit = i.textEdit;
    const range = edit ? ("range" in edit ? edit.range : edit.insert) : null;
    return {
      label: i.label, detail: i.detail ?? "", docs: plain(i.documentation).slice(0, 1500), kind: KINDS[i.kind ?? 0] ?? "text",
      from: range ? offsetAt(range.start) : pos, to: range ? offsetAt(range.end) : pos,
      insert: edit?.newText ?? i.insertText ?? i.label, snippet: i.insertTextFormat === 2, again: !!i.command, order: i.sortText ?? i.label,
    };
  });
}

export async function webHover(path: string, lang: WebLanguage, text: string, pos: number): Promise<WebHover | null> {
  let hover: Hover | null;
  let offsetAt: (p: { line: number; character: number }) => number;
  if (lang === "html") {
    const { doc: D, service } = await html();
    const doc = D.create(uriOf(path), lang, 0, text);
    hover = service.doHover(doc, doc.positionAt(pos), service.parseHTMLDocument(doc)) as Hover | null;
    offsetAt = (p) => doc.offsetAt(p);
  } else if (lang === "json" || lang === "jsonc") {
    const { doc: D, service } = await json();
    const doc = D.create(uriOf(path), lang, 0, text);
    hover = await service.doHover(doc, doc.positionAt(pos), service.parseJSONDocument(doc));
    offsetAt = (p) => doc.offsetAt(p);
  } else {
    const s = await css();
    const doc = s.doc.create(uriOf(path), lang, 0, text);
    hover = s[lang].doHover(doc, doc.positionAt(pos), s[lang].parseStylesheet(doc)) as Hover | null;
    offsetAt = (p) => doc.offsetAt(p);
  }
  const said = hover ? plain(hover.contents).trim() : "";
  if (!hover || !said) return null;
  return { from: hover.range ? offsetAt(hover.range.start) : pos, to: hover.range ? offsetAt(hover.range.end) : pos, text: said };
}
