"use client";
import { useEffect, useState } from "react";
import { Icon } from "./Icons";
import { Mark } from "./Logo";
import { greeting } from "@/lib/ui";

const REPLY = "Attention lets each word in a sequence look at every other word and decide how much each one matters for its own meaning. The model blends those weights into a summary, so context reaches the right place without reading strictly left to right.";

/** "Good morning / afternoon / evening, User" by the visitor's own clock (set after load: the page is prerendered). */
function Greeting() {
  const [text, setText] = useState("Hello, User");
  useEffect(() => {
    const t = setTimeout(() => setText(greeting("User")), 0);
    return () => clearTimeout(t);
  }, []);
  return <>{text}</>;
}

function Typed() {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const t = setTimeout(() => setN(REPLY.length), 0);
      return () => clearTimeout(t);
    }
    let timer: ReturnType<typeof setInterval> | undefined;
    const start = setTimeout(() => {
      let i = 0;
      timer = setInterval(() => {
        i += 2;
        setN(i);
        if (i >= REPLY.length) clearInterval(timer);
      }, 22);
    }, 700);
    return () => {
      clearTimeout(start);
      clearInterval(timer);
    };
  }, []);
  return (
    <p className="min-h-[7.5rem] font-serif text-[17px] leading-7">
      {REPLY.slice(0, n)}
      {n < REPLY.length && <span className="caret ml-0.5 inline-block h-5 w-0.5 translate-y-1 bg-nv" />}
    </p>
  );
}

const TABS = ["Chat", "Code"] as const;

/** Hero demo that alternates between the Chat and Code screens (stops cycling once you click a tab). */
export default function HeroPreview() {
  const [tab, setTab] = useState<(typeof TABS)[number]>("Chat");
  const [manual, setManual] = useState(false);

  useEffect(() => {
    if (manual) return;
    const t = setInterval(() => setTab((x) => (x === "Chat" ? "Code" : "Chat")), 9000);
    return () => clearInterval(t);
  }, [manual]);

  return (
    <div className="rise overflow-hidden rounded-2xl border border-line bg-bg shadow-2xl shadow-black/20" style={{ "--d": "380ms" } as React.CSSProperties}>
      <div className="flex items-center gap-3 border-b border-line px-4 py-2.5">
        <div className="flex gap-1.5" aria-hidden>{[0, 1, 2].map((i) => <span key={i} className="size-2.5 rounded-full bg-surface-2" />)}</div>
        <div role="tablist" aria-label="Preview" className="mx-auto flex rounded-full border border-line p-0.5">
          {TABS.map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} onClick={() => { setTab(t); setManual(true); }} className={`rounded-full px-4 py-1 text-sm font-medium transition-colors ${tab === t ? "bg-surface-2 text-fg" : "text-muted hover:text-fg"}`}>{t}</button>
          ))}
        </div>
        <span className="w-12" aria-hidden />
      </div>

      <div className="min-h-[21rem] p-5" aria-hidden>
        {tab === "Chat" ? (
          <div key="chat" className="fade-in space-y-5">
            <p className="flex items-center gap-3 font-serif text-2xl"><Mark height={24} className="breathe" /> <Greeting /></p>
            <div className="ml-auto w-fit max-w-[85%] rounded-2xl bg-surface px-4 py-2.5 text-[15px]">Explain attention in a transformer in two sentences.</div>
            <Typed />
            <div className="flex items-center justify-between rounded-2xl border border-line bg-surface px-4 py-3 text-faint">
              How can I help you today?
              <span className="grid size-8 place-items-center rounded-xl bg-nv text-black"><Icon name="arrowUp" className="size-[18px]" /></span>
            </div>
          </div>
        ) : (
          <div key="code" className="fade-in space-y-4">
            <div className="flex items-start gap-3 rounded-xl bg-surface px-4 py-3 text-[15px]"><span className="font-mono text-nv-text">›</span> Add a dark mode toggle to the page</div>
            <p className="font-serif text-[17px] leading-7">I&apos;ll add a toggle button and the dark styles, then check the script.</p>
            <div className="rounded-xl border border-line p-3 text-sm">
              <p className="mb-2 font-medium">Tasks <span className="text-faint">2/3</span></p>
              <ul className="space-y-1.5 text-muted">
                <li className="line-through">Add the toggle button</li>
                <li className="line-through">Write the dark theme CSS</li>
                <li>Run the script check</li>
              </ul>
            </div>
            <div className="overflow-hidden rounded-xl border border-line">
              <div className="flex items-center gap-3 px-3 py-2.5 text-sm"><span className="text-faint">Edit</span><span className="flex-1 font-mono">style.css</span><span className="text-muted">+12 −2</span></div>
              <div className="diff-add px-3 font-mono text-[13px]">+ body.dark {"{"} background: #000; {"}"}</div>
              <div className="flex gap-2 border-t border-line px-3 py-2">
                <span className="rounded-lg bg-nv px-3 py-1 text-sm font-medium text-black">Accept</span>
                <span className="rounded-lg border border-line px-3 py-1 text-sm">Reject</span>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
