"use client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

type Props = {
  trigger: (api: { open: boolean; toggle: () => void }) => React.ReactNode;
  children: (close: () => void) => React.ReactNode;
  className?: string; // sizing/placement of the panel
  align?: "left" | "right";
  up?: boolean; // open above the trigger
};

/** Below this width a panel opens as a sheet from the bottom of the screen, like a phone's own menus. */
const SHEET = "(max-width: 639px)";

/** A trigger plus a floating panel that closes on outside click or Escape. On phones the panel is a bottom sheet. */
export default function Popover({ trigger, children, className = "w-72", align = "left", up = false }: Props) {
  const [open, setOpen] = useState(false);
  const [sheet, setSheet] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const toggle = () => {
    if (!open) setSheet(window.matchMedia(SHEET).matches);
    setOpen((o) => !o);
  };
  // The panel never runs off the window: it gets at most the space between the trigger and the window's edge.
  const [maxH, setMaxH] = useState<number | null>(null);
  const [shift, setShift] = useState(0); // horizontal nudge that keeps the panel inside the window
  const panel = useRef<HTMLDivElement>(null);
  // Once its opening animation is over (and the page around it has settled), correct the nudge from where the
  // panel really is.
  const settle = () => {
    const el = panel.current;
    if (!el) return;
    const pr = el.getBoundingClientRect();
    const current = parseFloat(el.style.translate) || 0;
    const base = pr.left - current;
    const over = base + pr.width - (document.documentElement.clientWidth - 8);
    setShift(over > 0 ? -over : base < 8 ? 8 - base : 0);
  };
  useLayoutEffect(() => {
    if (!open || sheet || !root.current) return;
    const fit = () => {
      const r = root.current?.getBoundingClientRect();
      if (r) setMaxH(Math.max(160, Math.floor((up ? r.top : window.innerHeight - r.bottom) - 16)));
      const el = panel.current;
      if (r && el) {
        // Layout positions (not getBoundingClientRect): the opening animation scales the panel for a moment.
        const base = r.left + el.offsetLeft; // where it sits without a nudge
        const over = base + el.offsetWidth - (document.documentElement.clientWidth - 8);
        const next = over > 0 ? -over : base < 8 ? 8 - base : 0;
        setShift(next);
      }
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [open, up, sheet]);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!root.current?.contains(t) && !panel.current?.contains(t)) setOpen(false);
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
    <div ref={root} className="relative min-w-0">
      {trigger({ open, toggle })}
      {open && sheet && createPortal(
        <>
          <div className="fade-in fixed inset-0 z-[60] bg-black/40" aria-hidden />
          <div ref={panel} role="dialog" className="sheet-up fixed inset-x-0 bottom-0 z-[61] max-h-[80dvh] overflow-y-auto rounded-t-2xl border-t border-line bg-bg p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] shadow-2xl shadow-black/40">
            <div className="mx-auto mb-2 h-1 w-10 rounded-full bg-line" aria-hidden />
            {children(() => setOpen(false))}
          </div>
        </>,
        document.body,
      )}
      {open && !sheet && (
        <div
          className={`popover absolute z-40 overflow-y-auto rounded-2xl border border-line bg-bg p-1.5 shadow-2xl shadow-black/30 ${className} ${align === "right" ? "right-0" : "left-0"} ${up ? "bottom-full mb-2" : "top-full mt-2"}`}
          ref={panel}
          onAnimationEnd={settle}
          style={{ ...(maxH ? { maxHeight: maxH } : {}), ...(shift ? { translate: `${shift}px 0` } : {}) }}
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}
