// VS Code extensions in DevSpace: their colour themes, snippets and keyboard shortcuts are data, so they can be used.
// Their code is never run. Extensions come from Open VSX (open-vsx.org) or a .vsix file.
import type { DevSpaceExtension } from "./extensions";
import { parseJsonc } from "./jsonc";
import { parseKeys, type Bindings } from "./keybindings";
import { mergeSnippets, snippetsFromVsCode, type Snippet } from "./snippets";
import { LANGUAGE_LABEL, type LanguageId } from "./text";
import { themeFromVsCode, type IdeTheme } from "./themes";
import { openZip, type Zip } from "./zip";

// ---------------------------------------------------------------- keyboard shortcuts

const COMMANDS: Record<string, string> = {
  "workbench.action.files.save": "save", "workbench.action.files.saveAll": "saveAll", "workbench.action.quickOpen": "quickOpen",
  "workbench.action.showCommands": "palette", "workbench.action.gotoLine": "goto", "workbench.action.gotoSymbol": "symbols",
  "actions.find": "find", "editor.action.startFindReplaceAction": "replace", "workbench.action.findInFiles": "searchFiles", "workbench.view.search": "searchFiles",
  "workbench.view.explorer": "explorer", "workbench.view.scm": "scm", "workbench.actions.view.problems": "problems",
  "workbench.action.toggleSidebarVisibility": "sidebar", "workbench.action.togglePanel": "panel", "workbench.action.terminal.toggleTerminal": "terminal",
  "editor.action.formatDocument": "format", "workbench.action.closeActiveEditor": "close", "workbench.action.reopenClosedEditor": "reopen",
  "workbench.action.nextEditor": "next", "workbench.action.previousEditor": "prev", "workbench.action.toggleZenMode": "zen",
  "workbench.action.openSettings": "editorSettings", "workbench.action.openGlobalKeybindings": "keyboardShortcuts", "workbench.action.selectTheme": "themes",
  "editor.action.toggleWordWrap": "wordWrap", "workbench.action.splitEditor": "splitRight", "workbench.action.splitEditorDown": "splitDown",
  "workbench.action.focusFirstEditorGroup": "focusGroup1", "workbench.action.focusSecondEditorGroup": "focusGroup2",
  "editor.action.revealDefinition": "lspDefinition", "editor.action.goToReferences": "lspReferences", "editor.action.rename": "lspRename",
  "editor.action.quickFix": "quickFix", "editor.action.organizeImports": "organizeImports", "workbench.action.navigateBack": "goBack", "workbench.action.navigateForward": "goForward",
};
const KEYS: Record<string, string> = { up: "arrowup", down: "arrowdown", left: "arrowleft", right: "arrowright" };

/** VS Code shortcuts (a keybindings.json, or an extension's) for the commands DevSpace also has. */
export function shortcutsFromVsCode(list: unknown, mac: boolean): Bindings {
  const out: Bindings = {};
  for (const raw of Array.isArray(list) ? list : []) {
    const b = raw as { command?: unknown; key?: unknown; mac?: unknown } | null;
    const key = mac && typeof b?.mac === "string" ? b.mac : b?.key;
    if (typeof b?.command !== "string" || typeof key !== "string") continue;
    const id = COMMANDS[b.command.replace(/^-/, "")];
    if (!id) continue;
    if (b.command.startsWith("-")) { // "-command" takes a shortcut away
      out[id] ??= "";
      continue;
    }
    const keys = key.toLowerCase().trim().split(/\s+/).map((step) => step.split("+").map((k) => KEYS[k] ?? (k === "ctrl" && !mac ? "mod" : k)).join("+")).join(" ");
    if (parseKeys(keys)) out[id] = keys;
  }
  return out;
}

// ---------------------------------------------------------------- packages

type Manifest = {
  name?: string; displayName?: string; publisher?: string; version?: string; description?: string; main?: string; browser?: string;
  contributes?: {
    themes?: { label?: string; path?: string }[];
    snippets?: { language?: string; path?: string }[];
    keybindings?: unknown;
  };
};
const LIMIT = 200; // themes or snippet files per extension

async function readJson(zip: Zip, path: string): Promise<unknown> {
  const clean = new URL(path, "zip:/extension/").pathname.replace(/^\/+/, ""); // "./themes/../a.json" stays inside the package
  const text = await zip.text(decodeURIComponent(clean));
  if (text === null) throw new Error(`${path} is missing from the package.`);
  return parseJsonc(text);
}

/** A theme file with the files it builds on ("include"). */
async function readTheme(zip: Zip, path: string, depth = 0): Promise<{ colors?: object; tokenColors?: unknown }> {
  const file = (await readJson(zip, path)) as { include?: string; colors?: object; tokenColors?: unknown };
  if (typeof file.include !== "string" || depth > 4) return file;
  const base = await readTheme(zip, `${path.slice(0, path.lastIndexOf("/") + 1)}${file.include}`, depth + 1);
  const rules = (x: unknown) => (Array.isArray(x) ? x : []);
  return { ...base, ...file, colors: { ...base.colors, ...file.colors }, tokenColors: [...rules(base.tokenColors), ...rules(file.tokenColors)] };
}

/** What DevSpace can use from a .vsix package. Throws, saying why, when there is nothing. */
export async function readVsix(bytes: Uint8Array<ArrayBuffer>, mac: boolean): Promise<DevSpaceExtension> {
  const zip = openZip(bytes);
  const text = await zip.text("extension/package.json");
  if (text === null) throw new Error("That file is not a VS Code extension.");
  const m = parseJsonc(text) as Manifest;
  const nls = await zip.text("extension/package.nls.json").then((t) => (t ? (parseJsonc(t) as Record<string, unknown>) : {}), () => ({}) as Record<string, unknown>);
  const say = (s: string | undefined) => {
    const key = /^%(.+)%$/.exec(s ?? "")?.[1]; // names kept in a translation file
    const found = key ? nls[key] : s;
    return typeof found === "string" ? found : "";
  };
  const id = `${m.publisher ?? "unknown"}.${m.name ?? "extension"}`;
  const name = say(m.displayName) || m.name || id;

  const themes: IdeTheme[] = [];
  for (const t of (m.contributes?.themes ?? []).slice(0, LIMIT)) {
    if (!t.path?.toLowerCase().endsWith(".json")) continue; // old TextMate themes have no interface colours
    const theme = await readTheme(zip, t.path).then((f) => themeFromVsCode(f, say(t.label) || name), () => null);
    if (theme) themes.push({ ...theme, id: `${id}:${theme.id}` });
  }
  const found: Snippet[] = [];
  for (const s of (m.contributes?.snippets ?? []).slice(0, LIMIT)) {
    const alias: Record<string, LanguageId> = { javascriptreact: "jsx", typescriptreact: "tsx", shellscript: "shell" };
    const lang = alias[s.language ?? ""] ?? ((s.language ?? "") in LANGUAGE_LABEL ? (s.language as LanguageId) : null);
    if (!s.path || (s.language && !lang)) continue; // a language DevSpace doesn't know
    found.push(...(await readJson(zip, s.path).then((f) => snippetsFromVsCode(f, lang ?? "all"), () => [])));
  }
  const snippets = mergeSnippets(found);
  const keys = shortcutsFromVsCode(m.contributes?.keybindings, mac);
  if (!themes.length && !snippets.length && !Object.keys(keys).length) {
    throw new Error(`${name} has no themes, snippets or shortcuts DevSpace can use.${m.main || m.browser ? " It works through code, which DevSpace doesn't run." : ""}`);
  }
  return { id, name, version: m.version ?? "", description: say(m.description), enabled: true, themes, snippets, keys };
}

// ---------------------------------------------------------------- Open VSX

export type StoreItem = { id: string; name: string; publisher: string; version: string; description: string; downloads: number; url: string; sha256: string | null };
export const CATEGORIES = ["Themes", "Snippets", "Keymaps"] as const;
const STORE = "https://open-vsx.org";

export async function searchStore(query: string, category: (typeof CATEGORIES)[number], signal?: AbortSignal): Promise<StoreItem[]> {
  const res = await fetch(`${STORE}/api/-/search?${new URLSearchParams({ query, category, size: "30", sortBy: query ? "relevance" : "downloadCount" })}`, { signal });
  if (!res.ok) throw new Error(`The extension store answered ${res.status}. Try again in a moment.`);
  const data = (await res.json()) as { extensions?: { namespace: string; name: string; displayName?: string; version: string; description?: string; downloadCount?: number; files?: { download?: string; sha256?: string } }[] };
  return (data.extensions ?? []).flatMap((e) => (e.files?.download?.startsWith(`${STORE}/`) ? [{
    id: `${e.namespace}.${e.name}`, name: e.displayName || e.name, publisher: e.namespace, version: e.version, description: e.description ?? "", downloads: e.downloadCount ?? 0, url: e.files.download, sha256: e.files.sha256 ?? null,
  }] : []));
}

const MAX_PACKAGE = 40_000_000;

/** Downloads a package and checks it against the store's fingerprint before reading it. */
export async function installFromStore(item: StoreItem, mac: boolean): Promise<DevSpaceExtension> {
  const [res, print] = await Promise.all([fetch(item.url), item.sha256?.startsWith(`${STORE}/`) ? fetch(item.sha256).then((r) => (r.ok ? r.text() : null)) : null]);
  if (!res.ok) throw new Error(`The download failed (${res.status}).`);
  if (Number(res.headers.get("content-length") ?? 0) > MAX_PACKAGE) throw new Error("That extension is too large.");
  const bytes = new Uint8Array(await res.arrayBuffer());
  const want = /[0-9a-f]{64}/i.exec(print ?? "")?.[0].toLowerCase();
  const got = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (want && want !== got) throw new Error("The download doesn't match the store's fingerprint, so it was not installed.");
  return readVsix(bytes, mac);
}
