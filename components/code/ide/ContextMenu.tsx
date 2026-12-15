"use client";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

export type MenuItem = { label: string; keys?: string; run: () => void; disabled?: boolean; danger?: boolean } | "separator";

/** A right-click menu at the pointer: stays inside the window, arrow keys and Enter work, Esc or a click elsewhere closes it. */
export function useContextMenu() {
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const open = useCallback((e: { clientX: number; clientY: number; preventDefault: () => void; stopPropagation: () => void }, items: MenuItem[]) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, items });
  }, []);
  const element = menu ? <ContextMenu {...menu} onClose={() => setMenu(null)} /> : null;
  return { open, element };
}

function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  const [index, setIndex] = useState(-1);
  const actions = items.map((it, i) => (it === "separator" || it.disabled ? -1 : i)).filter((i) => i >= 0);

  // Keep the whole menu on screen.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({ left: Math.max(4, Math.min(x, window.innerWidth - r.width - 4)), top: Math.max(4, Math.min(y, window.innerHeight - r.height - 4)) });
  }, [x, y]);

  useEffect(() => {
    ref.current?.focus();
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    window.addEventListener("mousedown", away, true);
    window.addEventListener("blur", onClose);
    window.addEventListener("resize", onClose);
    return () => {
      window.removeEventListener("mousedown", away, true);
      window.removeEventListener("blur", onClose);
      window.removeEventListener("resize", onClose);
    };
  }, [onClose]);

  const run = (i: number) => {
    const it = items[i];
    if (!it || it === "separator" || it.disabled) return;
    onClose();
    it.run();
  };

  return (
    <div
      ref={ref}
      role="menu"
      tabIndex={-1}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") { e.preventDefault(); onClose(); }
        else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          const at = actions.indexOf(index);
          const next = e.key === "ArrowDown" ? actions[(at + 1) % actions.length] : actions[(at - 1 + actions.length) % actions.length];
          setIndex(next ?? -1);
        } else if (e.key === "Enter" && index >= 0) { e.preventDefault(); run(index); }
      }}
      style={{ left: pos.left, top: pos.top }}
      className="popover fixed z-50 min-w-52 rounded-lg border border-line bg-surface py-1 text-[13px] shadow-2xl shadow-black/40 outline-none"
    >
      {items.map((it, i) =>
        it === "separator" ? (
          <div key={i} className="my-1 border-t border-line" />
        ) : (
          <button
            key={i}
            role="menuitem"
            disabled={it.disabled}
            onMouseEnter={() => setIndex(i)}
            onClick={() => run(i)}
            className={`flex w-full items-center gap-6 px-3 py-1 text-left disabled:opacity-40 ${index === i ? "bg-surface-2" : ""} ${it.danger ? "text-red-500" : "text-fg"}`}
          >
            <span className="flex-1">{it.label}</span>
            {it.keys && <span className="text-[11px] text-faint">{it.keys}</span>}
          </button>
        ),
      )}
    </div>
  );
}
