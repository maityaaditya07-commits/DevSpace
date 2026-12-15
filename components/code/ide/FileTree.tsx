"use client";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "@/components/Icons";
import { useContextMenu } from "./ContextMenu";
import { copyName, moveTarget, pasteTarget, type TreeBackend } from "@/lib/code/tree";
import type { Entry } from "@/local/protocol";
import { decorationTone } from "./SourceControl";

type Props = {
  tree: TreeBackend;
  title: string;
  active: string | null;
  dirty: Set<string>;
  decor?: Map<string, string>; // Git letters (M, U, A, D, !)
  onOpen: (path: string) => void;
  onRenamed: (from: string, to: string) => void;
  onDeleted: (path: string) => void;
  onNote: (note: string) => void;
  onOpenSide?: (path: string) => void; // "Open to the Side": the second editor group
  stacked?: boolean; // one of several folders: natural height, the explorer scrolls them together
  onRemove?: () => void; // an extra folder in a multi-folder workspace: "Remove Folder from Workspace"
};

type UndoState =
  | { kind: "delete"; entries: { token: string; path: string }[]; label: string }
  | { kind: "move"; moves: { from: string; to: string }[]; label: string }
  | null;

type ClipItem = { path: string; kind: Entry["kind"] };

const BADGE: Record<string, string> = { js: "JS", mjs: "JS", cjs: "JS", jsx: "JSX", ts: "TS", mts: "TS", tsx: "TSX", html: "<>", css: "#", scss: "#", json: "{}", md: "M↓", py: "PY", sh: "$", yml: "Y", yaml: "Y" };
const POLL_MS = 4000;
const parentOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);

/**
 * The project tree. Folders load when expanded, so large projects stay light. Outside changes (the agent, other
 * programs) refresh the folders on screen; when the system can't watch the folder, they are re-checked instead.
 */
function FileTree({ tree, title, active, dirty, decor, onOpen, onRenamed, onDeleted, onNote, onOpenSide, onRemove, stacked }: Props) {
  const menu = useContextMenu();
  const copy = (text: string, what: string) => void navigator.clipboard.writeText(text).then(() => onNote(`Copied the ${what}.`), () => onNote("The clipboard isn't available here."));
  const [children, setChildren] = useState<Record<string, Entry[]>>({});
  const [open, setOpen] = useState<Set<string>>(() => new Set([""]));
  const [watching, setWatching] = useState<{ ok: boolean; note?: string }>({ ok: true });
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<{ kind: "file" | "dir" | "rename"; dir: string; path?: string } | null>(null);
  const [confirm, setConfirm] = useState<Entry[] | null>(null);
  const [undo, setUndo] = useState<UndoState>(null);
  const [collapsed, setCollapsed] = useState(false);
  // Multi-select (Shift / Cmd+Ctrl), cut/copy and paste, duplicate, and drag and drop (move; hold Option/Alt to copy, or drop files from Finder).
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [anchor, setAnchor] = useState<string | null>(null);
  const [clip, setClip] = useState<{ items: ClipItem[]; cut: boolean } | null>(null);
  const [dropDir, setDropDir] = useState<string | null>(null);
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  }, [open]);

  // Flat list of visible entries in tree order for Shift+Click range selection.
  const visibleEntries = useMemo(() => {
    const out: Entry[] = [];
    const walk = (dir: string) => {
      for (const e of children[dir] ?? []) {
        out.push(e);
        if (e.kind === "dir" && open.has(e.path)) walk(e.path);
      }
    };
    walk("");
    return out;
  }, [children, open]);

  const load = useCallback(async (dir: string) => {
    try {
      const entries = await tree.list(dir);
      setChildren((c) => ({ ...c, [dir]: entries }));
      setError("");
    } catch (e) {
      if (dir) setChildren((c) => { const next = { ...c }; delete next[dir]; return next; });
      else setError((e as Error).message);
    }
  }, [tree]);

  useEffect(() => {
    let live = true;
    tree.list("").then((entries) => { if (live) setChildren({ "": entries }); }, (e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [tree]);

  useEffect(() => {
    const pending = new Set<string>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = tree.watch((path) => {
      if (!path) openRef.current.forEach((d) => pending.add(d));
      else {
        pending.add(parentOf(path));
        pending.add(path);
      }
      clearTimeout(timer);
      timer = setTimeout(() => {
        for (const dir of pending) if (openRef.current.has(dir)) void load(dir);
        pending.clear();
      }, 120);
    }, (ok, note) => setWatching({ ok, note }));
    return () => { clearTimeout(timer); off(); };
  }, [tree, load]);

  useEffect(() => {
    if (watching.ok) return;
    const t = setInterval(() => openRef.current.forEach((dir) => void load(dir)), POLL_MS);
    return () => clearInterval(t);
  }, [watching.ok, load]);

  // Reveal the active file: open the folders above it.
  useEffect(() => {
    if (!active) return;
    const dirs: string[] = [];
    for (let d = parentOf(active); d; d = parentOf(d)) dirs.unshift(d);
    const missing = dirs.filter((d) => !openRef.current.has(d));
    if (!missing.length) return;
    setOpen((o) => new Set([...o, ...dirs]));
    missing.forEach((d) => void load(d));
  }, [active, load]);

  /** Selection for an action on `entry`: all selected entries if `entry` is in a multi-selection, else just `entry`. */
  function selectionFor(entry: Entry): ClipItem[] {
    if (selected.has(entry.path) && selected.size > 1) {
      const items = visibleEntries.filter((x) => selected.has(x.path) && !x.outside).map((x) => ({ path: x.path, kind: x.kind }));
      if (items.length) return items;
    }
    return [{ path: entry.path, kind: entry.kind }];
  }

  /** Copies one or more files/folders into a folder, under free names ("a copy.js" when taken). */
  async function copyMany(items: ClipItem[], dir: string) {
    try {
      const taken = new Set((await tree.list(dir)).map((x) => x.name));
      const targets: string[] = [];
      for (const item of items) {
        const to = pasteTarget(item.path, dir, [...taken], item.kind === "dir");
        taken.add(to.split("/").pop()!);
        await tree.copy(item.path, to);
        targets.push(to);
      }
      setOpen((o) => new Set(o).add(dir));
      await load(dir);
      onNote(targets.length === 1 ? `Copied to ${targets[0]}.` : `Copied ${targets.length} items.`);
    } catch (e) {
      onNote((e as Error).message);
    }
  }

  /** Moves one or more files/folders into a folder; open editors follow them and the move can be undone. */
  async function moveMany(items: ClipItem[], dir: string) {
    const moves: { from: string; to: string }[] = [];
    const reloadDirs = new Set<string>([dir]);
    for (const item of items) {
      const t = moveTarget(item.path, dir);
      if ("same" in t) continue;
      if ("error" in t) { onNote(t.error); continue; }
      try {
        await tree.rename(item.path, t.to);
        onRenamed(item.path, t.to);
        moves.push({ from: item.path, to: t.to });
        reloadDirs.add(parentOf(item.path));
      } catch (e) {
        onNote((e as Error).message);
      }
    }
    if (!moves.length) return;
    setSelected(new Set(moves.map((m) => m.to)));
    setOpen((o) => new Set(o).add(dir));
    await Promise.all([...reloadDirs].map((d) => load(d)));
    setUndo({ kind: "move", moves, label: moves.length === 1 ? `Moved ${moves[0].to}` : `Moved ${moves.length} items` });
  }

  async function paste(dir: string) {
    if (!clip) return;
    if (clip.cut) {
      await moveMany(clip.items, dir);
      setClip(null);
    } else await copyMany(clip.items, dir);
  }

  async function uploadDroppedFiles(fileList: FileList, dir: string) {
    const files = [...fileList].filter((f) => f.name);
    if (!files.length) return;
    try {
      const taken = new Set((await tree.list(dir)).map((x) => x.name));
      let uploaded = 0;
      for (const file of files) {
        const name = copyName(file.name, taken, false);
        taken.add(name);
        const content = await file.text();
        await tree.uploadFile(join(dir, name), content);
        uploaded++;
      }
      setOpen((o) => new Set(o).add(dir));
      await load(dir);
      onNote(`Uploaded ${uploaded} file${uploaded === 1 ? "" : "s"}.`);
    } catch (e) {
      onNote((e as Error).message);
    }
  }

  const DRAG = "application/x-devspace-path";
  const dragOver = (dir: string) => (ev: React.DragEvent) => {
    const isInternal = ev.dataTransfer.types.includes(DRAG);
    const isExternal = ev.dataTransfer.types.includes("Files");
    if (!isInternal && !isExternal) return;
    ev.preventDefault();
    ev.stopPropagation();
    ev.dataTransfer.dropEffect = isExternal || ev.altKey ? "copy" : "move";
    if (dropDir !== dir) setDropDir(dir);
  };
  const drop = (dir: string) => (ev: React.DragEvent) => {
    const raw = ev.dataTransfer.getData(DRAG);
    setDropDir(null);
    if (raw) {
      ev.preventDefault();
      ev.stopPropagation();
      const parsed = JSON.parse(raw) as { items?: ClipItem[]; path?: string; kind?: Entry["kind"] };
      const items: ClipItem[] = parsed.items ?? (parsed.path && parsed.kind ? [{ path: parsed.path, kind: parsed.kind }] : []);
      if (!items.length) return;
      if (ev.altKey) void copyMany(items, dir);
      else void moveMany(items, dir);
      return;
    }
    if (ev.dataTransfer.files?.length) {
      ev.preventDefault();
      ev.stopPropagation();
      void uploadDroppedFiles(ev.dataTransfer.files, dir);
    }
  };

  function toggle(dir: string) {
    setOpen((o) => {
      const next = new Set(o);
      if (next.has(dir)) next.delete(dir);
      else {
        next.add(dir);
        void load(dir);
      }
      return next;
    });
  }

  function handleRowClick(ev: React.MouseEvent, e: Entry) {
    if (ev.metaKey || ev.ctrlKey) {
      setSelected((prev) => {
        const next = new Set(prev);
        if (next.has(e.path)) next.delete(e.path);
        else next.add(e.path);
        return next;
      });
      setAnchor(e.path);
      return;
    }
    if (ev.shiftKey && anchor) {
      const i = visibleEntries.findIndex((x) => x.path === anchor);
      const j = visibleEntries.findIndex((x) => x.path === e.path);
      if (i !== -1 && j !== -1) {
        const [lo, hi] = i < j ? [i, j] : [j, i];
        setSelected(new Set(visibleEntries.slice(lo, hi + 1).map((x) => x.path)));
        return;
      }
    }
    setSelected(new Set([e.path]));
    setAnchor(e.path);
    if (e.kind === "dir") toggle(e.path);
    else if (!e.outside) onOpen(e.path);
  }

  async function submit(value: string) {
    const e = editing;
    setEditing(null);
    const name = value.trim().replace(/^\/+|\/+$/g, "");
    if (!e || !name || name.split("/").some((p) => p === ".." || p === ".")) return;
    const target = e.kind === "rename" ? join(parentOf(e.path!), name) : join(e.dir, name);
    if (e.kind === "rename" && target === e.path) return;
    try {
      if (e.kind === "file") {
        await tree.createFile(target);
        onOpen(target);
      } else if (e.kind === "dir") await tree.mkdir(target);
      else {
        await tree.rename(e.path!, target);
        onRenamed(e.path!, target);
        setUndo({ kind: "move", moves: [{ from: e.path!, to: target }], label: `Renamed to ${name}` });
      }
      setOpen((o) => new Set([...o, parentOf(target)]));
      await load(parentOf(target));
      if (e.kind === "rename") await load(parentOf(e.path!));
    } catch (err) {
      onNote((err as Error).message);
    }
  }

  async function removeMany(entries: Entry[]) {
    setConfirm(null);
    const tokens: { token: string; path: string }[] = [];
    const reloadDirs = new Set<string>();
    for (const entry of entries) {
      try {
        const token = await tree.remove(entry.path, entry.kind === "dir");
        onDeleted(entry.path);
        reloadDirs.add(parentOf(entry.path));
        if (token) tokens.push({ token, path: entry.path });
      } catch (err) {
        onNote((err as Error).message);
      }
    }
    setSelected((prev) => {
      const next = new Set(prev);
      for (const e of entries) next.delete(e.path);
      return next;
    });
    await Promise.all([...reloadDirs].map((d) => load(d)));
    if (tokens.length) {
      setUndo({
        kind: "delete",
        entries: tokens,
        label: tokens.length === 1 ? `Deleted ${tokens[0].path}` : `Deleted ${tokens.length} items`,
      });
    }
  }

  async function runUndo() {
    if (!undo) return;
    const current = undo;
    setUndo(null);
    try {
      if (current.kind === "delete") {
        const dirs = new Set<string>();
        for (const item of current.entries.slice().reverse()) {
          await tree.restore(item.token);
          dirs.add(parentOf(item.path));
        }
        await Promise.all([...dirs].map((d) => load(d)));
      } else {
        const dirs = new Set<string>();
        for (const m of current.moves.slice().reverse()) {
          await tree.rename(m.to, m.from);
          onRenamed(m.to, m.from);
          dirs.add(parentOf(m.from));
          dirs.add(parentOf(m.to));
        }
        await Promise.all([...dirs].map((d) => load(d)));
      }
    } catch (e) {
      onNote((e as Error).message);
    }
  }

  const field = (placeholder: string, initial = "") => (
    <input
      autoFocus
      defaultValue={initial}
      placeholder={placeholder}
      aria-label={placeholder}
      onFocus={(ev) => { const dot = initial.lastIndexOf("."); ev.currentTarget.setSelectionRange(0, dot > 0 ? dot : initial.length); }}
      onKeyDown={(ev) => {
        if (ev.key === "Enter") void submit(ev.currentTarget.value);
        if (ev.key === "Escape") setEditing(null);
      }}
      onBlur={() => setEditing(null)}
      className="my-px h-6 w-full rounded border border-nv bg-bg px-1.5 font-mono text-[13px] outline-none"
    />
  );

  function entriesForAction(entry: Entry): Entry[] {
    if (selected.has(entry.path) && selected.size > 1) {
      const list = visibleEntries.filter((x) => selected.has(x.path));
      if (list.length) return list;
    }
    return [entry];
  }

  function rows(dir: string, depth: number): React.ReactNode {
    const list = children[dir];
    const pad = depth * 10 + 6;
    if (!list) return <li className="py-0.5 text-xs text-faint" style={{ paddingLeft: pad + 14 }}>Loading…</li>;
    return (
      <>
        {editing && editing.kind !== "rename" && editing.dir === dir && <li style={{ paddingLeft: pad + 14 }}>{field(editing.kind === "file" ? "File name" : "Folder name")}</li>}
        {list.map((e) => {
          const isSel = selected.has(e.path);
          const isCut = clip?.cut && clip.items.some((x) => x.path === e.path);
          const clipLabel = clip ? (clip.items.length === 1 ? clip.items[0].path.split("/").pop() : `${clip.items.length} items`) : "";
          return (
            <li key={e.path}>
              {editing?.kind === "rename" && editing.path === e.path ? (
                <div style={{ paddingLeft: pad + 14 }}>{field("New name", e.name)}</div>
              ) : (
                <div className="group relative">
                  <button
                    onClick={(ev) => handleRowClick(ev, e)}
                    onContextMenu={(ev) => {
                      const items = selectionFor(e);
                      const delItems = entriesForAction(e);
                      const countSuffix = items.length > 1 ? ` (${items.length})` : "";
                      menu.open(ev, e.kind === "dir" ? [
                        { label: "New File...", run: () => { setOpen((o) => new Set(o).add(e.path)); void load(e.path); setEditing({ kind: "file", dir: e.path }); } },
                        { label: "New Folder...", run: () => { setOpen((o) => new Set(o).add(e.path)); void load(e.path); setEditing({ kind: "dir", dir: e.path }); } },
                        "separator",
                        { label: `Cut${countSuffix}`, keys: "⌘X", run: () => setClip({ items, cut: true }) },
                        { label: `Copy${countSuffix}`, keys: "⌘C", run: () => setClip({ items, cut: false }) },
                        { label: clip ? `Paste ${clipLabel}` : "Paste", keys: "⌘V", disabled: !clip, run: () => void paste(e.path) },
                        { label: `Duplicate${countSuffix}`, run: () => void copyMany(items, dir) },
                        "separator",
                        { label: "Copy Relative Path", run: () => copy(e.path, "path") },
                        "separator",
                        { label: "Rename...", keys: "F2", run: () => setEditing({ kind: "rename", dir, path: e.path }) },
                        { label: `Delete${countSuffix}`, danger: true, run: () => setConfirm(delItems) },
                      ] : [
                        { label: "Open", disabled: e.outside, run: () => onOpen(e.path) },
                        ...(onOpenSide ? [{ label: "Open to the Side", disabled: e.outside, run: () => onOpenSide(e.path) }] : []),
                        "separator",
                        { label: `Cut${countSuffix}`, keys: "⌘X", run: () => setClip({ items, cut: true }) },
                        { label: `Copy${countSuffix}`, keys: "⌘C", run: () => setClip({ items, cut: false }) },
                        { label: clip ? `Paste ${clipLabel} here` : "Paste", keys: "⌘V", disabled: !clip, run: () => void paste(dir) },
                        { label: `Duplicate${countSuffix}`, disabled: e.outside, run: () => void copyMany(items, dir) },
                        "separator",
                        { label: "Copy Relative Path", run: () => copy(e.path, "path") },
                        { label: "Copy Name", run: () => copy(e.name, "name") },
                        "separator",
                        { label: "Rename...", keys: "F2", run: () => setEditing({ kind: "rename", dir, path: e.path }) },
                        { label: `Delete${countSuffix}`, danger: true, run: () => setConfirm(delItems) },
                      ]);
                    }}
                    draggable={!e.outside}
                    onDragStart={(ev) => {
                      const items = selectionFor(e);
                      ev.dataTransfer.setData(DRAG, JSON.stringify({ items }));
                      ev.dataTransfer.effectAllowed = "copyMove";
                    }}
                    onDragEnd={() => setDropDir(null)}
                    onDragOver={dragOver(e.kind === "dir" ? e.path : dir)}
                    onDrop={drop(e.kind === "dir" ? e.path : dir)}
                    onKeyDown={(ev) => {
                      const mod = ev.metaKey || ev.ctrlKey;
                      const items = selectionFor(e);
                      if (mod && !ev.shiftKey && !ev.altKey && ev.key.toLowerCase() === "c") { ev.preventDefault(); setClip({ items, cut: false }); onNote(`${items.length === 1 ? e.name : `${items.length} items`}: copied.`); }
                      if (mod && !ev.shiftKey && !ev.altKey && ev.key.toLowerCase() === "x") { ev.preventDefault(); setClip({ items, cut: true }); }
                      if (mod && !ev.shiftKey && !ev.altKey && ev.key.toLowerCase() === "v") { ev.preventDefault(); void paste(e.kind === "dir" ? e.path : dir); }
                      if (ev.key === "F2") { ev.preventDefault(); setEditing({ kind: "rename", dir, path: e.path }); }
                      if (ev.key === "Delete" || (ev.key === "Backspace" && ev.metaKey)) { ev.preventDefault(); setConfirm(entriesForAction(e)); }
                    }}
                    aria-expanded={e.kind === "dir" ? open.has(e.path) : undefined}
                    aria-current={e.path === active ? "true" : undefined}
                    data-selected={isSel || undefined}
                    title={e.outside ? "A link to outside this folder. It is not followed." : e.path}
                    style={{ paddingLeft: pad }}
                    className={`flex h-[22px] w-full items-center gap-1 truncate pr-12 text-left text-[13px] transition-colors hover:bg-surface ${e.path === active || isSel ? "bg-surface-2 text-fg" : e.outside ? "text-faint" : "text-muted"} ${dropDir !== null && dropDir === (e.kind === "dir" ? e.path : null) ? "bg-nv/15 outline outline-1 outline-nv/50" : ""} ${isCut ? "opacity-50" : ""}`}
                  >
                    {e.kind === "dir" ? (
                      <Icon name="chevronRight" className={`size-3.5 shrink-0 transition-transform ${open.has(e.path) ? "rotate-90" : ""}`} />
                    ) : (
                      <span className="w-[22px] shrink-0 pl-0.5 text-center text-[9px] font-bold text-nv-text">{BADGE[e.name.split(".").pop()?.toLowerCase() ?? ""] ?? "·"}</span>
                    )}
                    <span className={`truncate ${decor?.get(e.path) ? decorationTone(decor.get(e.path)!) : dirty.has(e.path) ? "text-fg" : ""}`}>{e.name}</span>
                    {dirty.has(e.path) && <span className="ml-auto size-2 shrink-0 rounded-full bg-fg" aria-label="unsaved" />}
                    {decor?.get(e.path) && <span className={`${dirty.has(e.path) ? "" : "ml-auto"} w-3 shrink-0 text-center text-[11px] font-bold ${decorationTone(decor.get(e.path)!)}`}>{decor.get(e.path)}</span>}
                  </button>
                  <span className="absolute right-1 top-1/2 flex -translate-y-1/2 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                    {e.kind === "dir" && <button onClick={() => { setOpen((o) => new Set(o).add(e.path)); void load(e.path); setEditing({ kind: "file", dir: e.path }); }} aria-label={`New file in ${e.path}`} title="New file" className="grid size-5 place-items-center rounded text-faint hover:text-fg"><Icon name="plus" className="size-3.5" /></button>}
                    <button onClick={() => setEditing({ kind: "rename", dir, path: e.path })} aria-label={`Rename ${e.path}`} title="Rename (F2)" className="grid size-5 place-items-center rounded text-faint hover:text-fg"><Icon name="pencil" className="size-3" /></button>
                    <button onClick={() => setConfirm(entriesForAction(e))} aria-label={`Delete ${e.path}`} title="Delete" className="grid size-5 place-items-center rounded text-faint hover:text-fg"><Icon name="trash" className="size-3" /></button>
                  </span>
                </div>
              )}
              {e.kind === "dir" && open.has(e.path) && <ul>{rows(e.path, depth + 1)}</ul>}
            </li>
          );
        })}
      </>
    );
  }

  const target = active ? parentOf(active) : "";
  const clipLabel = clip ? (clip.items.length === 1 ? clip.items[0].path.split("/").pop() : `${clip.items.length} items`) : "";
  return (
    <div
      className={`flex flex-col ${stacked ? "shrink-0" : "min-h-0 flex-1"} ${dropDir === "" ? "bg-nv/5" : ""}`}
      onDragOver={dragOver("")}
      onDragLeave={(ev) => { if (!ev.currentTarget.contains(ev.relatedTarget as Node)) setDropDir(null); }}
      onDrop={drop("")}
      onContextMenu={(ev) => {
        if (ev.defaultPrevented) return; // a row's own menu
        menu.open(ev, [
          { label: "New File...", run: () => setEditing({ kind: "file", dir: "" }) },
          { label: "New Folder...", run: () => setEditing({ kind: "dir", dir: "" }) },
          { label: clip ? `Paste ${clipLabel}` : "Paste", keys: "⌘V", disabled: !clip, run: () => void paste("") },
        ]);
      }}
    >
      {menu.element}
      <div className="group flex h-[22px] items-center pr-1">
        <button onClick={() => setCollapsed((c) => !c)} className="flex min-w-0 flex-1 items-center gap-1 px-1 text-[11px] font-bold uppercase tracking-wide">
          <Icon name="chevronRight" className={`size-3.5 shrink-0 transition-transform ${collapsed ? "" : "rotate-90"}`} />
          <span className="truncate">{title}</span>
        </button>
        <span className="flex opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
          <button onClick={() => { setOpen((o) => new Set(o).add(target)); setEditing({ kind: "file", dir: target }); }} aria-label="New file" title="New File..." className="grid size-6 place-items-center rounded text-muted hover:text-fg"><Icon name="plus" className="size-3.5" /></button>
          <button onClick={() => { setOpen((o) => new Set(o).add(target)); setEditing({ kind: "dir", dir: target }); }} aria-label="New folder" title="New Folder..." className="grid size-6 place-items-center rounded text-muted hover:text-fg"><Icon name="folder" className="size-3.5" /></button>
          <button onClick={() => open.forEach((d) => void load(d))} aria-label="Refresh explorer" title="Refresh Explorer" className="grid size-6 place-items-center rounded text-muted hover:text-fg"><Icon name="retry" className="size-3.5" /></button>
          <button onClick={() => setOpen(new Set([""]))} aria-label="Collapse folders" title="Collapse Folders in Explorer" className="grid size-6 place-items-center rounded text-muted hover:text-fg"><Icon name="chevronDown" className="size-3.5 rotate-180" /></button>
          {onRemove && <button onClick={onRemove} aria-label={`Remove ${title} from the workspace`} title="Remove Folder from Workspace (the folder itself is not touched)" className="grid size-6 place-items-center rounded text-muted hover:text-fg"><Icon name="x" className="size-3.5" /></button>}
        </span>
      </div>
      {!collapsed && (
        <>
          {!watching.ok && watching.note && <p className="px-3 pb-1 text-[11px] text-faint">{watching.note}</p>}
          {confirm && (
            <div role="alertdialog" className="mx-2 mb-2 rounded-md border border-line bg-surface p-2 text-xs">
              <p>{confirm.length === 1 ? `Delete ${confirm[0].path}${confirm[0].kind === "dir" ? " and everything in it" : ""}?` : `Delete ${confirm.length} selected items?`}</p>
              <div className="mt-2 flex gap-2">
                <button autoFocus onClick={() => void removeMany(confirm)} className="rounded bg-nv px-2 py-0.5 text-black">Move to Trash</button>
                <button onClick={() => setConfirm(null)} className="rounded px-2 py-0.5 text-muted hover:text-fg">Cancel</button>
              </div>
            </div>
          )}
          {undo && (
            <p className="mx-2 mb-1 flex items-center gap-2 rounded bg-surface px-2 py-1 text-xs text-muted">
              <span className="min-w-0 flex-1 truncate">{undo.label}</span>
              <button onClick={() => void runUndo()} className="text-nv-text hover:underline">Undo</button>
            </p>
          )}
          <nav aria-label={`Files in ${title}`} className={stacked ? "pb-2" : "min-h-0 flex-1 overflow-y-auto pb-2"}>
            {error ? <p className="px-3 text-xs text-red-500">{error}</p> : <ul>{rows("", 0)}</ul>}
          </nav>
        </>
      )}
    </div>
  );
}

export default memo(FileTree);
