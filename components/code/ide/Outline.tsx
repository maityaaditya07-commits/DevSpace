"use client";
import type { EditorState } from "@codemirror/state";
import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "@/components/Icons";
import { setUserString, useUserString } from "@/lib/store";
import { fileSymbols, type FileSymbol } from "@/lib/code/symbols";

const LETTER: Record<string, string> = { class: "C", method: "M", function: "ƒ", rule: "#", heading: "H", id: "#", interface: "I", type: "T", enum: "E" };

/** The classes, functions, rules or headings of the open file. The one the cursor is in stands out. */
export default function Outline({ state, head, onGo }: { state: EditorState | undefined; head: number; onGo: (from: number) => void }) {
  const open = useUserString("code:outline") !== "0";
  const [symbols, setSymbols] = useState<FileSymbol[]>([]);
  const list = useRef<HTMLUListElement>(null);
  const doc = state?.doc;
  const latest = useRef(state);
  useEffect(() => { latest.current = state; }, [state]);
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => setSymbols(latest.current ? fileSymbols(latest.current) : []), 200); // once typing pauses
    return () => { clearTimeout(t); };
  }, [doc, open]);
  const current = useMemo(() => symbols.findLastIndex((s) => s.from <= head && (s.to ?? Infinity) >= head), [symbols, head]);
  useEffect(() => {
    list.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
  }, [current]);
  return (
    <div className="flex max-h-[45%] shrink-0 flex-col border-t border-line">
      <button onClick={() => setUserString("code:outline", open ? "0" : "1")} aria-expanded={open} className="flex h-[26px] w-full shrink-0 items-center gap-1 px-1 text-[11px] font-semibold">
        <Icon name="chevronRight" className={`size-3.5 transition-transform ${open ? "rotate-90" : ""}`} /> Outline
      </button>
      {open && (symbols.length && state ? (
        <ul ref={list} aria-label="Outline" className="min-h-0 overflow-y-auto pb-1">
          {symbols.map((s, i) => (
            <li key={`${s.from}:${i}`}>
              <button onClick={() => onGo(s.from)} aria-current={i === current} style={{ paddingLeft: 22 + s.depth * 12 }} className={`flex h-[22px] w-full items-center gap-1.5 pr-2 text-left text-[13px] ${i === current ? "bg-surface-2 text-fg" : "text-muted hover:bg-surface hover:text-fg"}`}>
                <span className="w-3 shrink-0 text-center text-[10px] text-nv-text" title={s.kind}>{LETTER[s.kind] ?? "·"}</span><span className="truncate">{s.name}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : <p className="px-6 pb-2 text-xs text-faint">{state ? "Nothing to list in this file." : "Open a file to see its outline."}</p>)}
    </div>
  );
}
