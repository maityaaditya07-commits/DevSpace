"use client";
import { EditorView } from "@codemirror/view";
import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/Icons";
import { readOnlyState } from "@/lib/code/cm";
import { displayPath } from "@/lib/code/folders";

export type Place = { path: string; line: number; col: number; text?: string };
export type PeekRequest = { title: string; places: Place[]; seq: number };

/** Places in the code (a definition, references) with a look at each one, without leaving the file you are in. */
export default function Peek({ request, read, onOpen, onClose }: { request: PeekRequest; read: (path: string) => Promise<string | null>; onOpen: (p: Place) => void; onClose: () => void }) {
  const { places } = request;
  const [index, setIndex] = useState(0);
  const [failed, setFailed] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const place = places[index];

  useEffect(() => {
    if (!place || !host.current) return;
    let live = true;
    let view: EditorView | null = null;
    const parent = host.current;
    void read(place.path).then((text) => {
      if (!live) return;
      setFailed(text === null);
      if (text === null) return;
      const state = readOnlyState(place.path, text, place.line);
      const at = state.doc.line(Math.min(place.line, state.doc.lines)).from;
      view = new EditorView({ parent, state, scrollTo: EditorView.scrollIntoView(at, { y: "center" }) });
    });
    return () => { live = false; view?.destroy(); };
  }, [place, read]);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
  }, [index]);

  return (
    <div
      role="dialog"
      aria-label={request.title}
      onKeyDown={(e) => {
        if (e.key === "Escape") { e.preventDefault(); onClose(); }
        const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
        if (step) { e.preventDefault(); setIndex((i) => Math.max(0, Math.min(places.length - 1, i + step))); }
      }}
      className="absolute inset-x-0 bottom-0 z-20 flex h-[45%] min-h-40 flex-col border-t border-nv bg-bg text-xs shadow-lg"
    >
      <div className="flex h-7 shrink-0 items-center gap-2 border-b border-line bg-surface px-3">
        <span className="font-medium text-fg">{request.title}</span>
        <span className="min-w-0 flex-1 truncate text-faint">{place ? `${displayPath(place.path)}:${place.line}` : ""}</span>
        <button onClick={onClose} aria-label="Close" title="Close (Esc)" className="grid size-6 place-items-center rounded text-muted hover:text-fg"><Icon name="x" className="size-3.5" /></button>
      </div>
      <div className="flex min-h-0 flex-1">
        <div ref={host} className="relative min-w-0 flex-1 overflow-hidden [&_.cm-editor]:h-full">{failed && <p className="p-3 text-muted">This file can&apos;t be shown.</p>}</div>
        <ul ref={list} role="listbox" aria-label="Places" className="w-2/5 max-w-sm shrink-0 overflow-y-auto border-l border-line py-1">
          {places.map((p, i) => (
            <li key={i}>
              <button autoFocus={i === 0} role="option" aria-selected={i === index} onClick={() => (i === index ? onOpen(p) : setIndex(i))} onDoubleClick={() => onOpen(p)} title="Click to look, click again to go there" className={`flex w-full flex-col px-3 py-1 text-left outline-none ${i === index ? "bg-surface-2 text-fg" : "text-muted hover:bg-surface"}`}>
                <span className="truncate">{p.path.split("/").pop()}:{p.line}</span>
                {p.text && <span className="truncate font-mono text-faint">{p.text}</span>}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
