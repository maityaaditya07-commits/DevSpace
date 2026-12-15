"use client";
import { useEffect, useMemo, useState } from "react";
import { Icon } from "@/components/Icons";
import { saveUserCommands, useUserCommands, type UserCommand } from "@/lib/code/commands";
import { saveExtensions, useExtensions, type DevSpaceExtension } from "@/lib/code/extensions";
import { EDITOR_DEFAULTS, setEditorSettings, type EditorSettings } from "@/lib/code/editor-settings";
import { conflicts, DEFAULT_BINDINGS, formatKeys, recordEvent, reservedReason, resolveBindings, type Bindings } from "@/lib/code/keybindings";
import { writeUser } from "@/lib/store";
import { ACCENT_PRESETS, DEFAULT_ACCENT, useTheme } from "@/lib/theme";
import type { Command } from "./Palette";

const FONTS = [
  { label: "System monospace", value: EDITOR_DEFAULTS.fontFamily },
  { label: "SF Mono", value: '"SF Mono", ui-monospace, monospace' },
  { label: "Menlo", value: "Menlo, ui-monospace, monospace" },
  { label: "JetBrains Mono (if installed)", value: '"JetBrains Mono", ui-monospace, monospace' },
  { label: "Fira Code (if installed)", value: '"Fira Code", ui-monospace, monospace' },
];

const row = "flex items-center justify-between gap-4 border-b border-line px-4 py-2.5";
const select = "h-8 rounded-md border border-line bg-bg px-2 text-[13px] outline-none focus:border-faint";

export type PrefsPage = "editor" | "keys" | "commands" | "extensions";

/** Preferences inside the IDE: editor settings, keyboard shortcuts and custom commands. Saved per account. */
export default function IdePrefs({ page, onPage, onClose, settings, mine, commands, mac }: {
  page: PrefsPage;
  onPage: (p: PrefsPage) => void;
  onClose: () => void;
  settings: EditorSettings;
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
    { id: "keys", label: "Keyboard Shortcuts" },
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
        {page === "editor" ? <EditorPage s={settings} /> : page === "keys" ? <KeysPage mine={mine} commands={commands} mac={mac} /> : page === "commands" ? <CommandsPage /> : <ExtensionsPage />}
      </div>
    </div>
  );
}

function EditorPage({ s }: { s: EditorSettings }) {
  const { accent, setAccent } = useTheme();
  const toggle = (label: string, hint: string, key: "wordWrap" | "whitespace" | "lineNumbers") => (
    <label className={row}>
      <span><span className="block text-fg">{label}</span><span className="text-xs text-faint">{hint}</span></span>
      <input type="checkbox" className="accent-nv" checked={s[key]} onChange={(e) => setEditorSettings({ [key]: e.target.checked })} />
    </label>
  );
  return (
    <div className="mx-auto max-w-2xl py-2">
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
      {toggle("Word wrap", "Wrap long lines at the edge of the editor", "wordWrap")}
      {toggle("Show whitespace", "Mark spaces and tabs", "whitespace")}
      {toggle("Line numbers", "Show the line number gutter", "lineNumbers")}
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
      <div className="flex justify-end px-4 py-3">
        <button onClick={() => setEditorSettings(EDITOR_DEFAULTS)} className="h-8 rounded-md border border-line px-3 text-[13px] text-muted hover:text-fg">Reset to defaults</button>
      </div>
    </div>
  );
}

function KeysPage({ mine, commands, mac }: { mine: Bindings; commands: Command[]; mac: boolean }) {
  const [query, setQuery] = useState("");
  const [recording, setRecording] = useState<string | null>(null);
  const [chord, setChord] = useState<string | null>(null);
  const bindings = useMemo(() => resolveBindings(mine, mac), [mine, mac]);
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
                {others.length > 0 && <span className="block text-xs text-red-500">Also used by: {others.map((o) => commands.find((x) => x.id === o)?.label ?? o).join(", ")}</span>}
                {reserved && <span className="block text-xs text-yellow-500">{reserved}</span>}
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
      <div className="flex justify-end px-4 py-3">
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
          <button type="submit" disabled={!label.trim() || !shell.trim()} className="h-8 rounded-md bg-nv px-3 text-[13px] font-medium text-black disabled:opacity-40">Add Command</button>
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

function ExtensionsPage() {
  const exts = useExtensions();
  const [manifest, setManifest] = useState("");
  const [err, setErr] = useState("");

  const install = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const parsed = JSON.parse(manifest) as Partial<DevSpaceExtension>;
      if (!parsed.id || !parsed.name) throw new Error("Manifest needs id and name.");
      const next: DevSpaceExtension = {
        id: String(parsed.id),
        name: String(parsed.name),
        version: String(parsed.version ?? "1.0.0"),
        description: parsed.description ? String(parsed.description) : undefined,
        enabled: true,
        commands: Array.isArray(parsed.commands) ? parsed.commands : [],
        snippets: Array.isArray(parsed.snippets) ? parsed.snippets : [],
      };
      saveExtensions([...exts.filter((x) => x.id !== next.id), next]);
      setManifest("");
      setErr("");
    } catch (ex) {
      setErr((ex as Error).message);
    }
  };

  return (
    <div className="mx-auto max-w-2xl py-2">
      <form onSubmit={install} className="space-y-2 border-b border-line px-4 py-3">
        <p className="text-xs text-faint">Install a DevSpace extension manifest (JSON with id, name, version, commands, snippets). Extensions never run arbitrary code in DevSpace&apos;s origin.</p>
        <textarea value={manifest} onChange={(e) => setManifest(e.target.value)} rows={4} placeholder='{"id":"my-ext","name":"My Tools","version":"1.0.0","commands":[{"id":"lint","label":"Run Lint","shell":"npm run lint"}]}' className="w-full rounded-md border border-line bg-bg p-2 font-mono text-xs outline-none focus:border-nv" />
        {err && <p className="text-xs text-red-500">{err}</p>}
        <div className="flex justify-end">
          <button type="submit" disabled={!manifest.trim()} className="h-8 rounded-md bg-nv px-3 text-[13px] font-medium text-black disabled:opacity-40">Install Extension</button>
        </div>
      </form>
      <ul>
        {exts.length === 0 && <li className="px-4 py-6 text-center text-[13px] text-faint">No extensions installed.</li>}
        {exts.map((x) => (
          <li key={x.id} className={row}>
            <div className="min-w-0 flex-1">
              <p className="truncate text-fg">{x.name} <span className="text-xs text-faint">v{x.version}</span></p>
              {x.description && <p className="truncate text-xs text-faint">{x.description}</p>}
            </div>
            <input type="checkbox" className="accent-nv" checked={x.enabled} onChange={(e) => saveExtensions(exts.map((y) => (y.id === x.id ? { ...y, enabled: e.target.checked } : y)))} aria-label={`Enable ${x.name}`} />
            <button onClick={() => saveExtensions(exts.filter((y) => y.id !== x.id))} aria-label={`Uninstall ${x.name}`} className="text-faint hover:text-fg"><Icon name="trash" className="size-4" /></button>
          </li>
        ))}
      </ul>
    </div>
  );
}
