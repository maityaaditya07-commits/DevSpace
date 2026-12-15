"use client";
import { useEffect, useRef, useState } from "react";
import { delay } from "@/lib/ui";

/** Fades its children in the first time they scroll into view. */
export default function FadeReveal({ children, wait = 0, className = "" }: { children: React.ReactNode; wait?: number; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        setSeen(true);
        io.disconnect();
      }
    }, { threshold: 0.12 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return <div ref={ref} className={`reveal ${seen ? "in" : ""} ${className}`} style={delay(wait)}>{children}</div>;
}
