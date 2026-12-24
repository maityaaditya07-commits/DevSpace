"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import FileIcon from "./FileIcon";
import type { ProjectSymbol } from "@/lib/code/definition";
import { displayPath } from "@/lib/code/folders";
import { fuzzyScore } from "@/lib/code/text";

export type Command = { id: string; category?: string; label: string; keys?: string; run: () => void; when?: boolean };

type Props = {
  initial: string; // "" files, ">" commands, "@" symbols in the file, "#" symbols in the project, ":" go to line, "?" help
  files: string[];
  recent: string[];
  commands: Command[];
  symbols: () => { name: string; kind: string; from: number; depth: number }[]; // the open file's, read when asked for
  onSymbol: (from: number) => void;
  findSymbols: (term: string) => Promise<ProjectSymbol[]>; // in the whole project
  onPlace: (path: string, line: number, col: number) => void;
  onFiles: () => void; // the list of files is needed
  lines: number;
  onOpen: (path: string) => void;
  onGoto: (line: number, column?: number) => void;
  onClose: () => void;
  shortcutOf?: (c: Command) => string | undefined; // the shortcut in effect (the user's or the default)
};

type Item = { key: string; label: string; detail?: string; keys?: string; category?: string; run: () => void; start?: string };

const HELP: [string, string][] = [["", "Go to a file by name"], [">", "Run a command"], ["@", "Go to a symbol in this file"], ["#", "Go to a symbol anywhere in the project"], [":", "Go to a line"]];

/** Quick Open (Cmd/Ctrl+P), Command Palette (">", Cmd/Ctrl+Shift+P) and Go to Line (":", Ctrl+G) in one box. */
export default function Palette({ initial, files, recent, commands, symbols, onSymbol, findSymbols, onPlace, onFiles, lines, onOpen, onGoto, onClose, shortcutOf }: Props) {
  const [value, setValue] = useState(initial);
  const [index, setIndex] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  const mode = value.startsWith(">") ? "commands" : value.startsWith(":") ? "line" : value.startsWith("@") ? "symbols" : value.startsWith("#") ? "project" : value.startsWith("?") ? "help" : "files";
  const [found, setFound] = useState<{ term: string; list: ProjectSymbol[] } | null>(null);
  const term = mode === "files" ? value : value.slice(1).trim();

  const needFiles = mode === "files" && !files.length;
  useEffect(() => {
    if (needFiles) onFiles();
  }, [needFiles, onFiles]);
  useEffect(() => {
    if (mode !== "project" || !term) return;
    let live = true;
    const t = setTimeout(() => void findSymbols(term).then((list) => { if (live) setFound({ term, list }); }, () => { if (live) setFound({ term, list: [] }); }), 150);
    return () => { live = false; clearTimeout(t); };
  }, [mode, term, findSymbols]);
  const searching = mode === "project" && !!term && found?.term !== term;

  const items = useMemo((): Item[] => {
    if (mode === "help") return HELP.map(([key, label]) => ({ key: key || "files", label: key || "…", detail: label, run: () => {}, start: key }));
    if (mode === "project") {
      if (!term || !found) return [];
      return found.list.map((s) => ({ s, score: fuzzyScore(s.name, term) })).sort((a, b) => b.score - a.score)
        .map(({ s }, i) => ({ key: `${i}`, label: s.name, detail: `${s.kind} in ${displayPath(s.path)}:${s.line}`, run: () => onPlace(s.path, s.line, s.col) }));
    }
    if (mode === "line") return [];
    if (mode === "symbols") {
      const all = symbols().map((s) => ({ s, score: term ? fuzzyScore(s.name, term) : 1 })).filter((x) => x.score > 0);
      if (term) all.sort((a, b) => b.score - a.score);
      return all.slice(0, 200).map(({ s }) => ({ key: `${s.from}`, label: `${term ? "" : "\u2003".repeat(s.depth)}${s.name}`, detail: s.kind, run: () => onSymbol(s.from) }));
    }
    if (mode === "commands") {
      const scored = commands
        .filter((c) => c.when !== false)
        .map((c) => {
          const cat = c.category || "General";
          const s = term ? Math.max(fuzzyScore(c.label, term), fuzzyScore(`${cat}: ${c.label}`, term)) : 1;
          return { c, cat, s };
        })
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s)
        .slice(0, 60);
      // Group by category while preserving best-match category order
      const groups = new Map<string, Item[]>();
      for (const { c, cat } of scored) {
        const list = groups.get(cat) ?? [];
        list.push({ key: c.id, label: c.label, category: cat, keys: shortcutOf ? shortcutOf(c) : c.keys, run: c.run });
        groups.set(cat, list);
      }
      return [...groups.values()].flat();
    }
    const paths = term
      ? files
          .map((p) => ({ p, s: fuzzyScore(displayPath(p), term) }))
          .filter((x) => x.s > 0)
          .sort((a, b) => b.s - a.s)
          .slice(0, 60)
          .map((x) => x.p)
      : [...recent.filter((r) => files.includes(r) || !files.length), ...files.filter((f) => !recent.includes(f))].slice(0, 60);
    return paths.map((p) => {
      const shown = displayPath(p);
      return { key: p, label: shown.split("/").pop()!, detail: shown.includes("/") ? shown.slice(0, shown.lastIndexOf("/")) : "", run: () => onOpen(p) };
    });
  }, [mode, term, files, recent, commands, onOpen, shortcutOf, symbols, onSymbol, found, onPlace]);

  useEffect(() => {
    list.current?.querySelector(`[data-i="${index}"]`)?.scrollIntoView({ block: "nearest" });
  }, [index]);

  const line = /^(\d+)(?:[:,](\d+))?$/.exec(term);
  function accept(i = index) {
    if (mode === "line") {
      if (line) onGoto(Number(line[1]), line[2] ? Number(line[2]) : undefined);
      onClose();
      return;
    }
    const item = items[i];
    if (!item) return;
    if (item.start !== undefined) { setValue(item.start); setIndex(0); return; }
    onClose();
    item.run();
  }

  return (
    <div className="fixed inset-0 z-50" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-label="Command palette" className="popover mx-auto mt-14 w-[min(600px,92vw)] overflow-hidden rounded-lg border border-line bg-surface shadow-2xl">
        <input
          autoFocus
          value={value}
          onChange={(e) => { setValue(e.target.value); setIndex(0); }}
          onKeyDown={(e) => {
            if (e.key === "Escape") { e.preventDefault(); onClose(); }
            else if (e.key === "ArrowDown") { e.preventDefault(); setIndex((i) => Math.min(i + 1, Math.max(0, items.length - 1))); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setIndex((i) => Math.max(0, i - 1)); }
            else if (e.key === "Enter") { e.preventDefault(); accept(); }
          }}
          placeholder={mode === "files" ? "Search files by name (? shows what else you can do)" : mode === "commands" ? "Type a command" : mode === "symbols" ? "Go to a symbol in this file" : mode === "project" ? "Go to a symbol in the project" : mode === "help" ? "Choose what to search" : `Go to line (1-${lines}), e.g. 42 or 42:7`}
          aria-label="Command palette input"
          spellCheck={false}
          className="m-1.5 block h-8 w-[calc(100%-12px)] rounded border border-nv bg-bg px-2 text-[13px] outline-none"
        />
        {mode === "line" ? (
          <p className="px-3 pb-2.5 text-[13px] text-muted">{line ? `Go to line ${line[1]}${line[2] ? `, column ${line[2]}` : ""}.` : `Type a line number between 1 and ${lines}.`}</p>
        ) : (
          <ul ref={list} role="listbox" className="max-h-[50vh] overflow-y-auto pb-1.5">
            {items.length === 0 && <li className="px-3 py-1.5 text-[13px] text-faint">{mode === "files" && !files.length ? "Loading files…" : searching ? "Searching…" : mode === "project" && !term ? "Type a function, class or variable name." : "No matching results"}</li>}
            {items.map((it, i) => {
              const showCat = mode === "commands" && it.category && (i === 0 || items[i - 1]?.category !== it.category);
              return (
                <li key={it.key} data-i={i} role="option" aria-selected={i === index}>
                  {showCat && (
                    <div className="px-3 pt-2 pb-0.5 text-[10px] font-semibold text-faint">{it.category}</div>
                  )}
                  <button onMouseMove={() => setIndex(i)} onClick={() => accept(i)} className={`flex w-full items-center gap-2 px-3 py-1 text-left text-[13px] ${i === index ? "bg-surface-2 text-fg" : "text-muted"}`}>
                    {mode === "files" && <FileIcon path={it.label} className="w-5" />}
                    <span className="shrink-0 text-fg">{it.label}</span>
                    {it.detail && <span className="truncate text-xs text-faint">{it.detail}</span>}
                    {it.keys && <kbd className="ml-auto shrink-0 rounded border border-line px-1.5 font-sans text-[11px] text-faint">{it.keys}</kbd>}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
