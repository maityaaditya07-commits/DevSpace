"use client";
import { useEffect, useRef, useState } from "react";
import { displayPath } from "@/lib/code/folders";
import { Icon } from "@/components/Icons";
import Modal from "@/components/Modal";
import type { FileBackend, TabInfo } from "@/lib/code/editors";
import { diffLines } from "@/lib/diff";
import type { LocalClient } from "@/lib/local/client";
import { createWorkspace, deleteWorkspace, openWorkspace, useWorkspaces } from "@/lib/workspace";
import DiffView from "../DiffView";

export const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

/** A drag handle between two areas. onDrag gets the movement in pixels since the last call. */
export function Splitter({ onDrag, vertical }: { onDrag: (delta: number) => void; vertical?: boolean }) {
  const last = useRef(0);
  return (
    <div
      role="separator"
      aria-orientation={vertical ? "horizontal" : "vertical"}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        last.current = vertical ? e.clientY : e.clientX;
      }}
      onPointerMove={(e) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const pos = vertical ? e.clientY : e.clientX;
        if (pos !== last.current) onDrag(pos - last.current);
        last.current = pos;
      }}
      className={`shrink-0 bg-line transition-colors hover:bg-nv ${vertical ? "h-px cursor-row-resize hover:h-1" : "w-px cursor-col-resize hover:w-1"}`}
    />
  );
}

export function Banner({ tone, children }: { tone: "warn" | "error"; children: React.ReactNode }) {
  return <div role="alert" className={`flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-3 py-1.5 text-xs ${tone === "error" ? "text-red-500" : "bg-surface text-fg"}`}>{children}</div>;
}

export function Overlay({ children }: { children: React.ReactNode }) {
  return <div className="absolute inset-0 grid place-items-center bg-bg p-6 text-center text-muted">{children}</div>;
}

export function Welcome({ title, onOpen, onPalette }: { title: string; onOpen: () => void; onPalette: () => void }) {
  const mac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);
  const row = (label: string, keys: string, run: () => void) => (
    <button onClick={run} className="flex w-full items-center justify-between gap-6 rounded px-2 py-1 text-left text-muted hover:bg-surface hover:text-fg">
      <span>{label}</span><kbd className="rounded border border-line px-1.5 text-[11px] text-faint">{keys}</kbd>
    </button>
  );
  return (
    <div className="absolute inset-0 grid place-items-center bg-bg">
      <div className="w-72 space-y-1 text-[13px]">
        <p className="mb-3 text-center font-medium text-fg">{title}</p>
        {row("Go to File", mac ? "⌘P" : "Ctrl+P", onOpen)}
        {row("Show All Commands", mac ? "⇧⌘P" : "Ctrl+Shift+P", onPalette)}
        <p className="flex justify-between px-2 py-1 text-muted"><span>Find in Files</span><kbd className="rounded border border-line px-1.5 text-[11px] text-faint">{mac ? "⇧⌘F" : "Ctrl+Shift+F"}</kbd></p>
        <p className="flex justify-between px-2 py-1 text-muted"><span>Toggle Terminal</span><kbd className="rounded border border-line px-1.5 text-[11px] text-faint">⌃`</kbd></p>
      </div>
    </div>
  );
}

export function OpenEditors({ tabs, active, onOpen, onClose }: { tabs: TabInfo[]; active: string | null; onOpen: (p: string) => void; onClose: (p: string) => void }) {
  const [collapsed, setCollapsed] = useState(false);
  return (
    <div className="shrink-0">
      <button onClick={() => setCollapsed((c) => !c)} className="flex h-[22px] w-full items-center gap-1 px-1 text-[11px] font-bold uppercase tracking-wide">
        <Icon name="chevronRight" className={`size-3.5 transition-transform ${collapsed ? "" : "rotate-90"}`} /> Open Editors
        {tabs.some((t) => t.dirty) && <span className="ml-1 rounded-full bg-surface-2 px-1.5 text-[10px] font-normal normal-case">{tabs.filter((t) => t.dirty).length} unsaved</span>}
      </button>
      {!collapsed && (
        <ul className="max-h-40 overflow-y-auto pb-1">
          {tabs.map((t) => (
            <li key={t.path} className="group flex h-[22px] items-center pl-2 pr-1 hover:bg-surface">
              <button onClick={() => onClose(t.path)} aria-label={`Close ${t.path}`} className="grid size-4 shrink-0 place-items-center rounded text-faint hover:text-fg">
                {t.dirty ? <><span className="size-2 rounded-full bg-fg group-hover:hidden" /><Icon name="x" className="hidden size-3 group-hover:block" /></> : <Icon name="x" className="size-3 opacity-0 group-hover:opacity-100" />}
              </button>
              <button onClick={() => onOpen(t.path)} className={`flex min-w-0 flex-1 items-center gap-1.5 px-1 text-left ${t.path === active ? "text-fg" : "text-muted"} ${t.deleted ? "line-through" : ""}`}>
                <span className="truncate">{t.path.split("/").pop()}</span>
                <span className="truncate text-[11px] text-faint">{t.path.includes("/") ? displayPath(t.path.slice(0, t.path.lastIndexOf("/"))) : ""}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Disk version vs. the unsaved editor text, for resolving a conflict. */
export function CompareView({ backend, path, mine }: { backend: FileBackend; path: string; mine: string }) {
  const [disk, setDisk] = useState<string | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    backend.read(path).then((f) => { if (live) setDisk(f.content ?? ""); }, (e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [backend, path]);
  if (error) return <p className="border-b border-line px-3 py-1 text-xs text-red-500">{error}</p>;
  if (disk === null) return null;
  return (
    <div className="max-h-56 shrink-0 overflow-auto border-b border-line">
      <p className="px-3 py-1 text-[11px] text-faint">− on disk now &nbsp; + your unsaved version</p>
      <DiffView lines={diffLines(disk, mine)} />
    </div>
  );
}

export function UnsavedDialog({ paths, onSave, onDiscard, onCancel }: { paths: string[]; onSave: () => void; onDiscard: () => void; onCancel: () => void }) {
  const one = paths.length === 1;
  return (
    <Modal title="Unsaved changes" onClose={onCancel}>
      <div className="space-y-3 p-5 text-sm">
        <p className="font-medium">{one ? `Do you want to save the changes you made to ${paths[0].split("/").pop()}?` : `Do you want to save the changes to ${paths.length} files?`}</p>
        {!one && <ul className="max-h-32 overflow-y-auto font-mono text-xs text-muted">{paths.map((p) => <li key={p}>{p}</li>)}</ul>}
        <p className="text-muted">Your changes will be lost if you don&apos;t save them.</p>
        <div className="flex justify-end gap-2 pt-1">
          <button onClick={onDiscard} className="rounded-lg px-3 py-1.5 text-muted hover:text-fg">Don&apos;t Save</button>
          <button onClick={onCancel} className="rounded-lg border border-line px-3 py-1.5 hover:border-faint">Cancel</button>
          <button autoFocus onClick={onSave} className="rounded-lg bg-nv px-3 py-1.5 font-medium text-black hover:bg-nv-hover">{one ? "Save" : "Save All"}</button>
        </div>
      </div>
    </Modal>
  );
}

/** Code sessions, inside the IDE (the app's history sidebar is hidden here). Switching asks about unsaved edits first. */
export function Sessions({ current, guard, onOpenFolder }: { current: string; guard: (then: () => void) => void; onOpenFolder: () => void }) {
  const list = useWorkspaces();
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex gap-1 px-2 pb-2">
        <button onClick={() => guard(() => openWorkspace(createWorkspace("New session", {})))} className="flex flex-1 items-center justify-center gap-1.5 rounded border border-line py-1 text-xs hover:border-nv"><Icon name="plus" className="size-3.5" /> New</button>
        <button onClick={onOpenFolder} className="flex flex-1 items-center justify-center gap-1.5 rounded border border-line py-1 text-xs hover:border-nv"><Icon name="folder" className="size-3.5" /> Open Folder</button>
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto">
        {list.map((s) => (
          <li key={s.id} className="group relative">
            <button onClick={() => s.id !== current && guard(() => openWorkspace(s.id))} aria-current={s.id === current} className={`block h-[22px] w-full truncate pl-3 pr-8 text-left ${s.id === current ? "bg-surface-2 text-fg" : "text-muted hover:bg-surface"}`}>{s.title}</button>
            {s.id !== current && (
              <button onClick={() => deleteWorkspace(s.id)} aria-label={`Delete session: ${s.title}`} className="absolute right-1 top-0.5 grid size-5 place-items-center rounded text-faint opacity-0 hover:text-fg group-hover:opacity-100"><Icon name="trash" className="size-3" /></button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A file's changes against Git: staged (HEAD → staging area) or not (staging area → working folder). */
export function GitDiff({ client, root, path, staged, onOpen, onClose }: { client: LocalClient; root: string; path: string; staged: boolean; onOpen: () => void; onClose: () => void }) {
  const [sides, setSides] = useState<{ left: string; right: string } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    const load = async () => {
      const head = await client.gitShow(root, path, "HEAD");
      const index = await client.gitShow(root, path, "index");
      if (staged) return { left: head ?? "", right: index ?? "" };
      let working = "";
      try {
        const f = await client.read(root, path);
        working = f.binary ? "(binary file)" : (f.content ?? "");
      } catch (e) {
        if ((e as { status?: number }).status !== 404) throw e;
      }
      return { left: index ?? head ?? "", right: working };
    };
    load().then((s) => { if (live) setSides(s); }, (e: Error) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [client, root, path, staged]);
  const lines = sides ? diffLines(sides.left, sides.right) : [];
  return (
    <div className="absolute inset-0 z-10 flex flex-col bg-bg">
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-line px-3 text-xs">
        <Icon name="diff" className="size-3.5 text-nv-text" />
        <span className="min-w-0 flex-1 truncate">{path} <span className="text-faint">({staged ? "HEAD ↔ Staged" : "Staged ↔ Working Tree"})</span></span>
        <button onClick={onOpen} className="rounded px-2 py-0.5 text-muted hover:bg-surface hover:text-fg">Open File</button>
        <button onClick={onClose} aria-label="Close diff" className="grid size-6 place-items-center rounded text-muted hover:bg-surface hover:text-fg"><Icon name="x" className="size-3.5" /></button>
      </div>
      {error ? <p className="p-3 text-xs text-red-500">{error}</p> : !sides ? <p className="p-3 text-xs text-muted">Loading…</p> : lines.every((l) => l.t === " ") ? <p className="p-3 text-xs text-muted">No differences.</p> : <div className="min-h-0 flex-1 overflow-auto"><DiffView lines={lines} /></div>}
    </div>
  );
}

const OPS: Record<string, string> = {
  exec: "ran", command: "terminal", write: "wrote", remove: "deleted", rename: "renamed", mkdir: "made folder", restore: "restored",
  denied: "refused", approved: "approved", declined: "declined", profile: "profile", git_commit: "commit", git_switch: "branch",
  git_discard: "discarded", git_init: "git init", checkpoint_restore: "restored checkpoint", dev_start: "dev server",
  sandbox_create: "sandbox", sandbox_apply: "applied sandbox", sandbox_discard: "discarded sandbox", env: "env vars",
};

/** Everything the service did or refused in this folder, newest first (from its audit log). */
export function ActivityLog({ client, root }: { client: LocalClient; root: string }) {
  const [entries, setEntries] = useState<Record<string, unknown>[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    const load = () => client.audit(root, 300).then((e) => { if (live) { setEntries(e); setError(""); } }, (e: Error) => { if (live) setError(e.message); });
    void load();
    const t = setInterval(load, 4000);
    return () => { live = false; clearInterval(t); };
  }, [client, root]);
  if (error) return <p className="px-3 py-1 text-xs text-red-500">{error}</p>;
  if (!entries) return <p className="px-3 py-1 text-xs text-muted">Loading…</p>;
  const detail = (e: Record<string, unknown>) => String(e.command ?? e.what ?? e.path ?? e.subject ?? (e.from && e.to ? `${String(e.from)} → ${String(e.to)}` : ""));
  return (
    <ul className="min-h-0 flex-1 overflow-y-auto py-1 font-mono text-xs">
      {entries.length === 0 && <li className="px-3 font-sans text-muted">Nothing yet.</li>}
      {entries.map((e, i) => (
        <li key={i} className="flex gap-3 px-3 py-0.5 hover:bg-surface">
          <span className="shrink-0 text-faint">{new Date(String(e.at)).toLocaleTimeString()}</span>
          <span className={`w-24 shrink-0 ${e.op === "denied" ? "text-red-500" : e.actor === "agent" ? "text-nv-text" : "text-muted"}`}>{e.actor === "agent" ? "agent " : ""}{OPS[String(e.op)] ?? String(e.op)}</span>
          <span className="min-w-0 flex-1 truncate" title={detail(e)}>{detail(e)}</span>
          {typeof e.risk === "string" && <span className="shrink-0 text-faint">{e.risk}</span>}
          {typeof e.status === "string" && <span className={`shrink-0 ${e.status === "done" ? "text-nv-text" : "text-red-500"}`}>{e.status}{typeof e.code === "number" ? ` ${e.code}` : ""}</span>}
        </li>
      ))}
    </ul>
  );
}
