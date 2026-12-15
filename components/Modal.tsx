"use client";
import { useEffect, useRef } from "react";

type Props = { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean };

export default function Modal({ title, onClose, children, wide }: Props) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    ref.current?.focus();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [onClose]);

  return (
    <div className="fade-in fixed inset-0 z-50 grid place-items-center bg-black/60 p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`popover flex max-h-[88dvh] w-full flex-col overflow-hidden rounded-2xl border border-line bg-bg shadow-2xl outline-none ${wide ? "max-w-3xl" : "max-w-md"}`}
      >
        {children}
      </div>
    </div>
  );
}
