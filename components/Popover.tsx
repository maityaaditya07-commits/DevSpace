"use client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

type Props = {
  trigger: (api: { open: boolean; toggle: () => void }) => React.ReactNode;
  children: (close: () => void) => React.ReactNode;
  className?: string; // sizing/placement of the panel
  align?: "left" | "right";
  up?: boolean; // open above the trigger
};

/** A trigger plus a floating panel that closes on outside click or Escape. */
export default function Popover({ trigger, children, className = "w-72", align = "left", up = false }: Props) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  // The panel never runs off the window: it gets at most the space between the trigger and the window's edge.
  const [maxH, setMaxH] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!open || !root.current) return;
    const fit = () => {
      const r = root.current?.getBoundingClientRect();
      if (r) setMaxH(Math.max(160, Math.floor((up ? r.top : window.innerHeight - r.bottom) - 16)));
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [open, up]);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  return (
    <div ref={root} className="relative">
      {trigger({ open, toggle: () => setOpen((o) => !o) })}
      {open && (
        <div
          className={`popover absolute z-40 overflow-y-auto rounded-2xl border border-line bg-bg p-1.5 shadow-2xl shadow-black/30 ${className} ${align === "right" ? "right-0" : "left-0"} ${up ? "bottom-full mb-2" : "top-full mt-2"}`}
          style={maxH ? { maxHeight: maxH } : undefined}
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}
