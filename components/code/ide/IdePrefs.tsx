"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import ConfirmDialog from "@/components/ConfirmDialog";
import { Icon } from "@/components/Icons";
import { saveUserCommands, useUserCommands, type UserCommand } from "@/lib/code/commands";
import { extensionKeys, readExtensions, saveExtensions, useExtensions, type DevSpaceExtension } from "@/lib/code/extensions";
import { EDITOR_DEFAULTS, setEditorSettings, type EditorSettings } from "@/lib/code/editor-settings";
import { conflicts, DEFAULT_BINDINGS, formatKeys, recordEvent, reservedReason, resolveBindings, type Bindings } from "@/lib/code/keybindings";
import { parseJsonc } from "@/lib/code/jsonc";
import { bodyFromVsCode, saveUserSnippets, snippetsFromVsCode, useUserSnippets } from "@/lib/code/snippets";
import { LANGUAGE_LABEL, type LanguageId } from "@/lib/code/text";
import { readSettings } from "@/lib/code/vscode-files";
import { chooseTheme, COLOR_TOKENS, saveThemes, themeFromVsCode, themeStyle, useIdeThemes } from "@/lib/code/themes";
import { CATEGORIES, installFromStore, readVsix, searchStore, shortcutsFromVsCode, type StoreItem } from "@/lib/code/vscode";
import { setUserString, writeUser } from "@/lib/store";
import { useIconStyle } from "./FileIcon";
import { ACCENT_PRESETS, DEFAULT_ACCENT, useTheme } from "@/lib/theme";
import type { Command } from "./Palette";

const FONTS = [
  { label: "System monospace", value: EDITOR_DEFAULTS.fontFamily },
  { label: "SF Mono", value: '"SF Mono", ui-monospace, monospace' },
  { label: "Menlo", value: "Menlo, ui-monospace, monospace" },
  { label: "JetBrains Mono (if installed)", value: '"JetBrains Mono", ui-monospace, monospace' },
  { label: "Fira Code (if installed)", value: '"Fira Code", ui-monospace, monospace' },
];

const PLAIN_NAME: Record<keyof EditorSettings, string> = { fontFamily: "font", fontSize: "font size", lineHeight: "line height", tabSize: "tab size", wordWrap: "word wrap", whitespace: "whitespace marks", lineNumbers: "line numbers", stickyScroll: "sticky scroll", bracketColors: "coloured brackets", indentGuides: "indent guides", autoSpacing: "auto spacing", formatOnSave: "format on save", trimOnSave: "space trimming on save", finalNewline: "final line break" };

const row = "flex items-center justify-between gap-4 border-b border-line px-4 py-2.5";
const select = "h-8 rounded-md border border-line bg-bg px-2 text-[13px] outline-none focus:border-faint";

export type PrefsPage = "editor" | "themes" | "snippets" | "keys" | "commands" | "extensions";

/** Preferences inside the IDE: editor settings, keyboard shortcuts and custom commands. Saved per account. */
export default function IdePrefs({ page, onPage, onClose, settings, project, mine, commands, mac }: {
  page: PrefsPage;
  onPage: (p: PrefsPage) => void;
  onClose: () => void;
  settings: EditorSettings;
  project: Partial<EditorSettings>; // what the open project sets itself
  mine: Bindings;
  commands: Command[];
  mac: boolean;
}) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);
  const tabs: { id: PrefsPage; label: string }[] = [
    { id: "editor", label: "Editor" },
    { id: "themes", label: "Color Theme" },
    { id: "keys", label: "Keyboard Shortcuts" },
    { id: "snippets", label: "Snippets" },
    { id: "commands", label: "Custom Commands" },
    { id: "extensions", label: "Extensions" },
  ];
  return (
    <div role="dialog" aria-label="Preferences" className="panel-in absolute inset-0 z-40 flex flex-col bg-bg">
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-line px-2">
        {tabs.map((p) => (
          <button key={p.id} onClick={() => onPage(p.id)} aria-pressed={page === p.id} className={`h-8 rounded-md px-3 text-[13px] ${page === p.id ? "bg-surface-2 text-fg" : "text-muted hover:text-fg"}`}>{p.label}</button>
        ))}
        <span className="flex-1" />
        <button onClick={onClose} aria-label="Close preferences" className="grid size-8 place-items-center rounded-md text-muted hover:bg-surface hover:text-fg"><Icon name="x" className="size-4" /></button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {page === "editor" ? <EditorPage s={settings} project={project} /> : page === "themes" ? <ThemesPage /> : page === "snippets" ? <SnippetsPage /> : page === "keys" ? <KeysPage mine={mine} commands={commands} mac={mac} /> : page === "commands" ? <CommandsPage /> : <ExtensionsPage mac={mac} />}
      </div>
    </div>
  );
}

function EditorPage({ s, project }: { s: EditorSettings; project: Partial<EditorSettings> }) {
  const set = Object.keys(project);
  const icons = useIconStyle();
  const { accent, setAccent } = useTheme();
  const toggle = (label: string, hint: string, key: "wordWrap" | "whitespace" | "lineNumbers" | "stickyScroll" | "bracketColors" | "indentGuides" | "autoSpacing" | "formatOnSave" | "trimOnSave" | "finalNewline") => (
    <label className={row}>
      <span><span className="block text-fg">{label}</span><span className="text-xs text-faint">{hint}</span></span>
      <input type="checkbox" className="accent-nv" checked={s[key]} onChange={(e) => setEditorSettings({ [key]: e.target.checked })} />
    </label>
  );
  return (
    <div className="mx-auto max-w-2xl py-2">
      {set.length > 0 && <p className="px-4 pb-2 text-xs text-warn">This project&apos;s .vscode/settings.json has its own {set.map((k) => PLAIN_NAME[k as keyof EditorSettings]).join(", ")}, used while it is open.</p>}
      <label className={row}>
        <span className="text-fg">Font</span>
        <select className={select} value={FONTS.some((f) => f.value === s.fontFamily) ? s.fontFamily : EDITOR_DEFAULTS.fontFamily} onChange={(e) => setEditorSettings({ fontFamily: e.target.value })}>
          {FONTS.map((f) => <option key={f.label} value={f.value}>{f.label}</option>)}
        </select>
      </label>
      <label className={row}>
        <span className="text-fg">Font size</span>
        <input type="number" min={8} max={32} step={0.5} value={s.fontSize} onChange={(e) => setEditorSettings({ fontSize: Number(e.target.value) })} className={`${select} w-20`} />
      </label>
      <label className={row}>
        <span className="text-fg">Line height</span>
        <input type="number" min={1} max={2.5} step={0.1} value={s.lineHeight} onChange={(e) => setEditorSettings({ lineHeight: Number(e.target.value) })} className={`${select} w-20`} />
      </label>
      <label className={row}>
        <span><span className="block text-fg">Tab size</span><span className="text-xs text-faint">Automatic follows each file&apos;s own indentation</span></span>
        <select className={select} value={String(s.tabSize)} onChange={(e) => setEditorSettings({ tabSize: e.target.value === "auto" ? "auto" : (Number(e.target.value) as 2 | 4 | 8) })}>
          <option value="auto">Automatic</option><option value="2">2 spaces</option><option value="4">4 spaces</option><option value="8">8 spaces</option>
        </select>
      </label>
      <label className={row}>
        <span><span className="block text-fg">File icons</span><span className="text-xs text-faint">In the Explorer, the tabs and Go to File</span></span>
        <select className={select} value={icons} onChange={(e) => setUserString("code:file-icons", e.target.value)}>
          <option value="color">Coloured by type</option><option value="plain">One colour</option><option value="none">None</option>
        </select>
      </label>
      {toggle("Word wrap", "Wrap long lines at the edge of the editor", "wordWrap")}
      {toggle("Show whitespace", "Mark spaces and tabs", "whitespace")}
      {toggle("Line numbers", "Show the line number gutter", "lineNumbers")}
      {toggle("Sticky scroll", "Keep the function or block you are in at the top while scrolling", "stickyScroll")}
      {toggle("Coloured brackets", "Matching pairs share a colour", "bracketColors")}
      {toggle("Indent guides", "Thin lines that show each level of indentation", "indentGuides")}
      {toggle("Auto spacing", "Press Enter and a=b+c becomes a = b + c. Undo takes it back", "autoSpacing")}
      {toggle("Format on save", "Tidy the code each time you save", "formatOnSave")}
      {toggle("Trim spaces on save", "Remove spaces at the ends of lines (not in Markdown)", "trimOnSave")}
      {toggle("End files with a line break", "Added on save when it is missing", "finalNewline")}
      <div className={row}>
        <span><span className="block text-fg">Accent colour</span><span className="text-xs text-faint">Highlights, active states and keyword tokens</span></span>
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          {ACCENT_PRESETS.map((p) => (
            <button
              key={p.id}
              onClick={() => setAccent(p.color)}
              title={p.label}
              aria-label={p.label}
              aria-pressed={accent === p.color}
              className={`size-5 rounded-full border-2 transition-transform ${accent === p.color ? "scale-110 border-fg" : "border-transparent hover:scale-105"}`}
              style={{ backgroundColor: p.color }}
            />
          ))}
          <input type="color" value={accent} onChange={(e) => setAccent(e.target.value)} aria-label="Custom accent colour" title="Custom colour" className="size-6 cursor-pointer rounded border border-line bg-transparent p-0" />
          {accent !== DEFAULT_ACCENT && (
            <button onClick={() => setAccent(DEFAULT_ACCENT)} className="ml-1 text-xs text-faint hover:text-fg">Reset</button>
          )}
        </div>
      </div>
      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <ImportButton label="Import a VS Code settings.json" onFile={(json) => {
          const got = readSettings(JSON.stringify(json)).editor;
          const n = Object.keys(got).length;
          if (!n) throw new Error("None of those settings are ones DevSpace has.");
          setEditorSettings(got);
          return `${n} setting${n === 1 ? "" : "s"} imported.`;
        }} />
        <button onClick={() => setEditorSettings(EDITOR_DEFAULTS)} className="h-8 rounded-md border border-line px-3 text-[13px] text-muted hover:text-fg">Reset to defaults</button>
      </div>
    </div>
  );
}

/** A button that reads one JSON file (as VS Code writes them) and shows what went wrong, if anything. */
function ImportButton({ label, onFile }: { label: string; onFile: (json: unknown, name: string) => string }) {
  const input = useRef<HTMLInputElement>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <span className="flex min-w-0 items-center gap-3">
      <button onClick={() => input.current?.click()} className="h-8 shrink-0 rounded-md border border-line px-3 text-[13px] text-fg hover:bg-surface">{label}</button>
      <input
        ref={input}
        type="file"
        accept=".json,.jsonc,.code-snippets"
        hidden
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          try {
            setResult({ ok: true, text: onFile(parseJsonc(await file.text()), file.name.replace(/\.(jsonc?|code-snippets)$/, "")) });
          } catch (x) {
            setResult({ ok: false, text: x instanceof SyntaxError ? "That file is not valid JSON." : (x as Error).message });
          }
        }}
      />
      {result && <span role="status" className={`text-xs ${result.ok ? "text-nv-text" : "text-danger"}`}>{result.text}</span>}
    </span>
  );
}

function ThemesPage() {
  const { themes, mine, current } = useIdeThemes();
  useTheme(); // the first preview follows the app's light or dark look
  const app = Object.fromEntries(COLOR_TOKENS.map((t) => [t, getComputedStyle(document.documentElement).getPropertyValue(`--${t}`).trim()]));
  return (
    <div className="mx-auto max-w-3xl p-4">
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {themes.map((t) => {
          const own = mine.some((m) => m.id === t.id);
          return (
            <li key={t.id} className="relative">
              <button onClick={() => chooseTheme(t.id)} aria-pressed={current.id === t.id} className={`w-full overflow-hidden rounded-xl border text-left ${current.id === t.id ? "border-nv" : "border-line hover:border-faint"}`}>
                <span aria-hidden style={themeStyle(Object.keys(t.colors).length ? t : { ...t, colors: app }) as React.CSSProperties} className="block space-y-1 p-3 font-mono text-[11px] leading-4">
                  <span className="block"><b style={{ color: "var(--syn-kw)" }} className="font-normal">const</b> greet = <b style={{ color: "var(--syn-str)" }} className="font-normal">&quot;hello&quot;</b>;</span>
                  <span className="block"><b style={{ color: "var(--syn-fn)" }} className="font-normal">print</b>(greet, <b style={{ color: "var(--syn-num)" }} className="font-normal">42</b>);</span>
                  <span className="block" style={{ color: "var(--faint)" }}>{"// a comment"}</span>
                </span>
                <span className="block truncate border-t border-line px-3 py-2 text-[13px] text-fg">{t.name}</span>
              </button>
              {own && <button onClick={() => saveThemes(mine.filter((m) => m.id !== t.id))} aria-label={`Remove ${t.name}`} title="Remove" className="absolute bottom-1.5 right-1.5 grid size-6 place-items-center rounded text-faint hover:text-fg"><Icon name="trash" className="size-3.5" /></button>}
            </li>
          );
        })}
      </ul>
      <div className="mt-5 space-y-2 border-t border-line pt-4">
        <ImportButton
          label="Import a VS Code theme"
          onFile={(json, name) => {
            const t = themeFromVsCode(json, (json as { name?: string })?.name ?? name);
            saveThemes([...mine.filter((m) => m.id !== t.id), t]);
            chooseTheme(t.id);
            return `${t.name} is in use.`;
          }}
        />
        <p className="text-xs text-faint">Pick the theme&apos;s .json file. Only its colours are used.</p>
      </div>
    </div>
  );
}

function SnippetsPage() {
  const mine = useUserSnippets();
  const [draft, setDraft] = useState({ prefix: "", label: "", body: "", lang: "all" });
  const ready = draft.prefix.trim() && draft.body.trim();
  return (
    <div className="mx-auto max-w-2xl py-2">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!ready) return;
          const prefix = draft.prefix.trim();
          saveUserSnippets([...mine, { id: `user-${Date.now().toString(36)}`, prefix, label: draft.label.trim() || prefix, body: bodyFromVsCode(draft.body), lang: draft.lang as LanguageId | "all" }]);
          setDraft({ prefix: "", label: "", body: "", lang: draft.lang });
        }}
        className="space-y-2 border-b border-line px-4 py-3"
      >
        <p className="text-xs text-faint">Type a snippet&apos;s shortcut in the editor and press Tab. $1 and $2 mark places to fill in, {"${1:name}"} gives one a starting text, $0 is where the cursor ends.</p>
        <div className="grid gap-2 sm:grid-cols-3">
          <input value={draft.prefix} onChange={(e) => setDraft({ ...draft, prefix: e.target.value })} placeholder="Shortcut (e.g. forof)" aria-label="Snippet shortcut" className={select} />
          <input value={draft.label} onChange={(e) => setDraft({ ...draft, label: e.target.value })} placeholder="Name" aria-label="Snippet name" className={select} />
          <select value={draft.lang} onChange={(e) => setDraft({ ...draft, lang: e.target.value })} aria-label="Snippet language" className={select}>
            <option value="all">Every language</option>
            {Object.entries(LANGUAGE_LABEL).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </div>
        <textarea value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} rows={4} placeholder={"for (const ${1:item} of ${2:list}) {\n\t$0\n}"} aria-label="Snippet code" spellCheck={false} className="w-full rounded-md border border-line bg-bg p-2 font-mono text-xs outline-none focus:border-faint" />
        <div className="flex items-center justify-between gap-3">
          <ImportButton label="Import a VS Code snippets file" onFile={(json, name) => {
            const lang = name in LANGUAGE_LABEL ? (name as LanguageId) : "all"; // VS Code names a language's file after it
            const added = snippetsFromVsCode(json, lang);
            const ids = new Set(added.map((s) => s.id));
            saveUserSnippets([...mine.filter((s) => !ids.has(s.id)), ...added]);
            return `Added ${added.length} snippet${added.length === 1 ? "" : "s"}.`;
          }} />
          <button type="submit" disabled={!ready} className="h-8 shrink-0 rounded-md bg-nv px-3 text-[13px] font-medium text-on-nv disabled:opacity-40">Add snippet</button>
        </div>
      </form>
      <ul>
        {mine.length === 0 && <li className="px-4 py-6 text-center text-[13px] text-faint">Your snippets will be listed here.</li>}
        {mine.map((s) => (
          <li key={s.id} className={row}>
            <div className="min-w-0 flex-1">
              <p className="truncate text-fg"><span className="mr-2 font-mono text-nv-text">{s.prefix}</span>{s.label}</p>
              <p className="truncate font-mono text-xs text-faint">{s.lang && s.lang !== "all" ? `${LANGUAGE_LABEL[s.lang] ?? s.lang}: ` : ""}{s.body.split("\n")[0]}</p>
            </div>
            <button onClick={() => saveUserSnippets(mine.filter((x) => x.id !== s.id))} aria-label={`Delete ${s.label}`} className="text-faint hover:text-fg"><Icon name="trash" className="size-4" /></button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function KeysPage({ mine, commands, mac }: { mine: Bindings; commands: Command[]; mac: boolean }) {
  const [query, setQuery] = useState("");
  const [recording, setRecording] = useState<string | null>(null);
  const [chord, setChord] = useState<string | null>(null);
  const extensions = useExtensions();
  const bindings = useMemo(() => resolveBindings({ ...extensionKeys(extensions), ...mine }, mac), [mine, mac, extensions]);
  const clash = useMemo(() => conflicts(bindings, mac), [bindings, mac]);
  const save = (id: string, keys: string | null) => {
    const next = { ...mine };
    if (keys === null) delete next[id]; // back to the default
    else next[id] = keys; // "" removes the shortcut
    writeUser("ide-keybindings", next);
  };
  // Recording: the next key press (or two, for a chord started with the first) becomes the shortcut.
  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") { setRecording(null); setChord(null); return; }
      const k = recordEvent(e, mac);
      if (!k) return;
      if (e.key === "Enter" && chord) { save(recording, chord); setRecording(null); setChord(null); return; }
      if (chord) { save(recording, `${chord} ${k}`); setRecording(null); setChord(null); return; }
      if (k.includes("+")) setChord(k); // wait briefly for a second step; Enter keeps it as one key
      else { save(recording, k); setRecording(null); }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });
  const q = query.trim().toLowerCase();
  const rows = commands.filter((c) => !q || c.label.toLowerCase().includes(q) || (c.category && c.category.toLowerCase().includes(q)) || (bindings[c.id] && formatKeys(bindings[c.id], mac).toLowerCase().includes(q)));
  return (
    <div className="mx-auto max-w-3xl py-2">
      <div className="px-4 py-2">
        <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search commands or keys" aria-label="Search commands or keys" className={`${select} w-full`} />
        <p className="mt-2 text-xs text-faint">Click a shortcut, then press the new keys. For a two-step chord press both steps; press Enter after the first to keep it as one. Esc cancels.</p>
      </div>
      <ul>
        {rows.map((c) => {
          const keys = bindings[c.id];
          const changed = c.id in mine;
          const shown = keys ? formatKeys(keys, mac) : "";
          const others = shown ? (clash.get(shown) ?? []).filter((x) => x !== c.id) : [];
          const reserved = keys ? reservedReason(keys, mac) : null;
          return (
            <li key={c.id} className={row}>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-fg">{c.category ? <span className="mr-1.5 text-xs text-faint">{c.category}:</span> : null}{c.label}</span>
                {others.length > 0 && <span className="block text-xs text-danger">Also used by: {others.map((o) => commands.find((x) => x.id === o)?.label ?? o).join(", ")}</span>}
                {reserved && <span className="block text-xs text-warn">{reserved}</span>}
              </span>
              <button onClick={() => { setRecording(c.id); setChord(null); }} aria-label={`Change the shortcut for ${c.label}`} className={`min-w-28 rounded-md border px-2 py-1 text-right font-mono text-xs ${recording === c.id ? "border-nv text-nv-text" : "border-line text-muted hover:text-fg"}`}>
                {recording === c.id ? (chord ? `${formatKeys(chord, mac)} …` : "Press keys…") : shown || "—"}
              </button>
              {c.id in DEFAULT_BINDINGS || keys ? (
                <button onClick={() => save(c.id, "")} disabled={!keys} title="Remove the shortcut" aria-label={`Remove the shortcut for ${c.label}`} className="text-faint hover:text-fg disabled:opacity-30"><Icon name="x" className="size-4" /></button>
              ) : <span className="size-4" />}
              <button onClick={() => save(c.id, null)} disabled={!changed} title="Back to the default" className="text-xs text-faint hover:text-fg disabled:opacity-30">Reset</button>
            </li>
          );
        })}
      </ul>
      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <ImportButton label="Import a VS Code keybindings.json" onFile={(json) => {
          const got = shortcutsFromVsCode(json, mac);
          const n = Object.keys(got).length;
          if (!n) throw new Error("None of those shortcuts are for commands DevSpace has.");
          writeUser("ide-keybindings", { ...mine, ...got });
          return `${n} shortcut${n === 1 ? "" : "s"} imported.`;
        }} />
        <button onClick={() => writeUser("ide-keybindings", {})} disabled={!Object.keys(mine).length} className="h-8 rounded-md border border-line px-3 text-[13px] text-muted hover:text-fg disabled:opacity-40">Reset all shortcuts</button>
      </div>
    </div>
  );
}

function CommandsPage() {
  const userCmds = useUserCommands();
  const [category, setCategory] = useState("Custom");
  const [label, setLabel] = useState("");
  const [shell, setShell] = useState("");

  const add = (e: React.FormEvent) => {
    e.preventDefault();
    if (!label.trim() || !shell.trim()) return;
    const next: UserCommand[] = [
      ...userCmds,
      { id: `user-${Date.now().toString(36)}`, category: category.trim() || "Custom", label: label.trim(), shell: shell.trim() },
    ];
    saveUserCommands(next);
    setLabel("");
    setShell("");
  };

  const remove = (id: string) => saveUserCommands(userCmds.filter((c) => c.id !== id));

  return (
    <div className="mx-auto max-w-2xl py-2">
      <form onSubmit={add} className="space-y-2 border-b border-line px-4 py-3">
        <p className="text-xs text-faint">Add custom commands that appear in the Command Palette and run in the integrated terminal.</p>
        <div className="grid gap-2 sm:grid-cols-3">
          <input value={category} onChange={(e) => setCategory(e.target.value)} placeholder="Category (e.g. Build)" aria-label="Command category" className={select} />
          <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Command name" aria-label="Command name" className={select} />
          <input value={shell} onChange={(e) => setShell(e.target.value)} placeholder="Shell command (e.g. npm test)" aria-label="Shell command" className={select} />
        </div>
        <div className="flex justify-end">
          <button type="submit" disabled={!label.trim() || !shell.trim()} className="h-8 rounded-md bg-nv px-3 text-[13px] font-medium text-on-nv disabled:opacity-40">Add Command</button>
        </div>
      </form>
      <ul>
        {userCmds.length === 0 && <li className="px-4 py-6 text-center text-[13px] text-faint">No custom commands yet.</li>}
        {userCmds.map((c) => (
          <li key={c.id} className={row}>
            <div className="min-w-0 flex-1">
              <p className="truncate text-fg"><span className="mr-1.5 text-xs text-faint">{c.category}:</span>{c.label}</p>
              <p className="truncate font-mono text-xs text-faint">{c.shell}</p>
            </div>
            <button onClick={() => remove(c.id)} aria-label={`Delete ${c.label}`} className="text-faint hover:text-fg"><Icon name="trash" className="size-4" /></button>
          </li>
        ))}
      </ul>
    </div>
  );
}

const kinds = (x: DevSpaceExtension) => [
  [x.themes?.length, "theme"], [x.snippets?.length, "snippet"], [Object.keys(x.keys ?? {}).length, "shortcut"], [x.commands?.length, "command"],
].flatMap(([n, word]) => (n ? [`${n} ${word}${n === 1 ? "" : "s"}`] : [])).join(", ");

function ExtensionsPage({ mac }: { mac: boolean }) {
  const mine = useExtensions();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]>("Themes");
  const [found, setFound] = useState<StoreItem[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [manifest, setManifest] = useState("");
  const [removing, setRemoving] = useState<DevSpaceExtension | null>(null);
  const file = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      searchStore(query.trim(), category, ctrl.signal).then(setFound, (e: Error) => {
        if (ctrl.signal.aborted) return;
        setFound([]);
        setResult({ ok: false, text: e instanceof TypeError ? "The extension store can't be reached. Check your connection." : e.message });
      });
    }, 300);
    return () => { clearTimeout(t); ctrl.abort(); };
  }, [query, category]);

  /** Installs what `get` returns, replacing an older version, and says what it brought. */
  const install = async (id: string, get: () => Promise<DevSpaceExtension>) => {
    setBusy(id);
    setResult(null);
    try {
      const x = await get();
      saveExtensions([...readExtensions().filter((y) => y.id !== x.id), x]);
      if (x.themes?.length) chooseTheme(x.themes[0].id);
      setResult({ ok: true, text: `Installed ${x.name}: ${kinds(x)}.${x.themes?.length ? ` ${x.themes[0].name} is in use; change it under Color Theme.` : ""}` });
    } catch (e) {
      setResult({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  };
  const change = (list: DevSpaceExtension[]) => {
    try {
      saveExtensions(list);
    } catch (e) {
      setResult({ ok: false, text: (e as Error).message });
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-5 p-4">
      {removing && (
        <ConfirmDialog
          title="Uninstall extension?"
          message={<><span className="font-medium text-fg">{removing.name}</span> and its {kinds(removing) || "settings"} will be removed. You can install it again later.</>}
          confirmLabel="Uninstall"
          onCancel={() => setRemoving(null)}
          onConfirm={() => { change(mine.filter((y) => y.id !== removing.id)); setRemoving(null); }}
        />
      )}
      <div className="space-y-2">
        <div className="flex flex-wrap gap-2">
          <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder={`Search ${category.toLowerCase()} on Open VSX`} aria-label="Search extensions" className={`${select} min-w-48 flex-1`} />
          <div role="group" aria-label="Kind" className="flex gap-1">
            {CATEGORIES.map((c) => <button key={c} onClick={() => setCategory(c)} aria-pressed={category === c} className={`h-8 rounded-md px-3 text-[13px] ${category === c ? "bg-surface-2 text-fg" : "text-muted hover:text-fg"}`}>{c}</button>)}
          </div>
        </div>
        <p className="text-xs text-faint">Extensions made for VS Code. DevSpace uses their themes, snippets and shortcuts and never runs their code. Searches go to open-vsx.org.</p>
        {result && <p role="status" className={`text-[13px] ${result.ok ? "text-nv-text" : "text-danger"}`}>{result.text}</p>}
      </div>

      {mine.length > 0 && (
        <section>
          <h3 className="mb-1 text-xs text-faint">Installed</h3>
          <ul className="divide-y divide-line rounded-xl border border-line">
            {mine.map((x) => (
              <li key={x.id} className="flex items-center gap-3 px-3.5 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-fg">{x.name} <span className="ml-1 text-xs text-faint">{x.version}</span></p>
                  <p className="truncate text-xs text-faint">{kinds(x)}</p>
                </div>
                <input type="checkbox" className="accent-nv" checked={x.enabled} onChange={(e) => change(mine.map((y) => (y.id === x.id ? { ...y, enabled: e.target.checked } : y)))} aria-label={`Use ${x.name}`} />
                <button onClick={() => setRemoving(x)} aria-label={`Uninstall ${x.name}`} title="Uninstall" className="text-faint hover:text-fg"><Icon name="trash" className="size-4" /></button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h3 className="mb-1 text-xs text-faint">{query.trim() ? "Results" : "Most downloaded"}</h3>
        {!found && <p className="py-3 text-[13px] text-faint">Loading…</p>}
        {found?.length === 0 && <p className="py-3 text-[13px] text-faint">Nothing found.</p>}
        <ul className="divide-y divide-line">
          {found?.map((x) => {
            const have = mine.find((y) => y.id === x.id);
            return (
              <li key={x.id} className="flex items-center gap-4 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-fg">{x.name}</p>
                  <p className="truncate text-xs text-faint" title={x.description}>{x.description}</p>
                  <p className="flex gap-3 text-xs text-faint"><span>{x.publisher}</span><span>{x.downloads.toLocaleString()} downloads</span></p>
                </div>
                <button disabled={!!busy || have?.version === x.version} onClick={() => void install(x.id, () => installFromStore(x, mac))} aria-label={`Install ${x.name}`} className="h-8 shrink-0 rounded-md border border-line px-3 text-[13px] text-fg hover:bg-surface disabled:opacity-50">
                  {busy === x.id ? "Installing…" : have ? (have.version === x.version ? "Installed" : "Update") : "Install"}
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      <div className="space-y-3 border-t border-line pt-4">
        <button onClick={() => file.current?.click()} disabled={!!busy} className="h-8 rounded-md border border-line px-3 text-[13px] text-fg hover:bg-surface">Install from a .vsix file</button>
        <input ref={file} type="file" accept=".vsix" hidden onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void install("file", async () => readVsix(new Uint8Array(await f.arrayBuffer()), mac));
        }} />
        <details className="text-[13px]">
          <summary className="cursor-pointer text-muted hover:text-fg">Make your own</summary>
          <form onSubmit={(e) => {
            e.preventDefault();
            void install("own", async () => {
              const m = parseJsonc(manifest) as Partial<DevSpaceExtension>;
              if (!m?.id || !m.name) throw new Error("Give your extension an id and a name.");
              const x: DevSpaceExtension = { id: String(m.id), name: String(m.name), version: String(m.version ?? "1.0.0"), description: String(m.description ?? ""), enabled: true, commands: Array.isArray(m.commands) ? m.commands : [], snippets: Array.isArray(m.snippets) ? m.snippets : [] };
              setManifest("");
              return x;
            });
          }} className="mt-2 space-y-2">
            <p className="text-xs text-faint">A JSON file with commands (they run in the terminal) and snippets.</p>
            <textarea value={manifest} onChange={(e) => setManifest(e.target.value)} rows={5} spellCheck={false} aria-label="Extension manifest" placeholder={'{\n  "id": "my-tools", "name": "My tools",\n  "commands": [{ "id": "lint", "label": "Run lint", "shell": "npm run lint" }]\n}'} className="w-full rounded-md border border-line bg-bg p-2 font-mono text-xs outline-none focus:border-faint" />
            <button type="submit" disabled={!manifest.trim() || !!busy} className="h-8 rounded-md bg-nv px-3 text-[13px] font-medium text-on-nv disabled:opacity-40">Add</button>
          </form>
        </details>
      </div>
    </div>
  );
}
