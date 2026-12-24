"use client";
import Image from "next/image";
import { useState } from "react";
import { Icon, type IconName } from "./Icons";
import { Mark } from "./Logo";

const MODES = [
  { id: "chat", title: "Chat", text: "Projects with instructions and files, artifacts you can preview, memory, web search, voice and incognito chats." },
  { id: "cowork", title: "Cowork", text: "Give a goal. It plans the steps, shows progress, and hands back finished files you can open and export." },
  { id: "code", title: "Code", text: "A coding agent with diffs you approve, plan mode, checkpoints you can rewind, a browser terminal and a full IDE." },
] as const;
type Mode = (typeof MODES)[number]["id"];

// One example job, followed through all three modes: opening a small coffee shop.
const HISTORY: Record<Mode, { action: string; items: string[] }> = {
  chat: { action: "New chat", items: ["Opening a coffee shop", "Names for the shop", "Email to the bean supplier"] },
  cowork: { action: "New task", items: ["First month launch plan", "Menu with prices"] },
  code: { action: "New session", items: ["Shop website", "Opening hours page"] },
};

const Bubble = ({ children }: { children: React.ReactNode }) => <p className="ml-auto w-fit max-w-[85%] rounded-2xl bg-surface-2 px-4 py-2.5 text-[15px]">{children}</p>;

function Box({ hint, model }: { hint: string; model: string }) {
  return (
    <div className="rounded-[18px] border border-line bg-raised px-4 pb-3 pt-3.5 shadow-card">
      <p className="text-[15px] text-faint">{hint}</p>
      <div className="mt-4 flex items-center gap-3 text-muted">
        <Icon name="plus" className="size-[18px]" />
        <Icon name="globe" className="size-[18px]" />
        <span className="ml-auto text-sm">{model}</span>
        <span className="d-shape grid size-8 place-items-center bg-nv text-on-nv"><Icon name="arrowUp" className="size-[18px]" /></span>
      </div>
    </div>
  );
}

function FileCard({ name, detail, icon = "file" }: { name: string; detail: string; icon?: IconName }) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-line bg-raised px-3.5 py-3 shadow-card">
      <Icon name={icon} className="size-[18px] text-muted" />
      <span className="min-w-0">
        <span className="block truncate text-[15px] font-medium">{name}</span>
        <span className="block truncate text-[13px] text-faint">{detail}</span>
      </span>
    </div>
  );
}

function ChatScreen() {
  return (
    <div className="mx-auto flex h-full w-full max-w-2xl flex-col gap-5 px-5 pb-5 pt-6">
      <Bubble>What takes longest when you open a small coffee shop?</Bubble>
      <div className="space-y-3 font-serif text-[17px] leading-7">
        <p>Three things set your opening date. Start them first and fit everything else around them:</p>
        <ol className="list-decimal space-y-1 pl-6">
          <li>The food licence and the inspection that comes with it.</li>
          <li>A lease that allows food service.</li>
          <li>The espresso machine, from order to installation.</li>
        </ol>
      </div>
      <FileCard icon="layers" name="Opening checklist" detail="Document made in this chat" />
      <div className="mt-auto"><Box hint="How can I help you today?" model="Auto" /></div>
    </div>
  );
}

const STEPS = ["Outline the first four weeks", "Price the opening menu", "Write the launch plan", "Check the files"];

function CoworkScreen() {
  return (
    <div className="flex h-full">
      <div className="flex min-w-0 flex-1 flex-col gap-5 px-5 pb-5 pt-6 md:px-8">
        <Bubble>Plan the shop&apos;s first month and price the menu.</Bubble>
        <p className="font-medium">Plan</p>
        <ol className="-mt-2 divide-y divide-line rounded-xl border border-line">
          {STEPS.map((s, i) => (
            <li key={s} className="flex items-center gap-3 px-3.5 py-3 text-[15px]">
              {i < 2 ? <span className="grid size-5 place-items-center rounded-full bg-nv text-on-nv"><Icon name="check" className="size-3.5" /></span>
                : <span className={`grid size-5 place-items-center rounded-full border-2 ${i === 2 ? "border-nv" : "border-line"}`}>{i === 2 && <span className="size-2 rounded-full bg-nv" />}</span>}
              <span className={i === 2 ? "" : i < 2 ? "text-muted" : "text-faint"}>{s}</span>
              {i === 2 && <span className="ml-auto text-[13px] text-faint">Working</span>}
            </li>
          ))}
        </ol>
        <div className="mt-auto"><Box hint="Reply or change the plan" model="Auto" /></div>
      </div>
      <div className="hidden w-72 shrink-0 space-y-3 border-l border-line p-5 lg:block">
        <p className="font-medium">Deliverables</p>
        <FileCard name="menu-prices.csv" detail="Ready to export" />
        <FileCard name="launch-plan.md" detail="Writing" />
      </div>
    </div>
  );
}

/** The website the agent built, as its preview shows it. */
function ShopSite() {
  return (
    <div className="shop relative h-[25rem] overflow-hidden lg:h-full">
      <div className="absolute inset-x-0 top-0 h-[82%]">
        <Image src="/demo/coffee.jpg" alt="" fill sizes="(min-width: 1024px) 960px, 100vw" className="object-cover object-[22%_50%]" priority />
      </div>
      <div className="shop-shade absolute inset-0" />
      <div className="relative flex h-full flex-col p-5 sm:p-7">
        <div className="flex items-center gap-5 text-sm">
          <span className="mr-auto font-serif text-lg">Corner Cup</span>
          <span className="max-sm:hidden">Menu</span>
          <span className="max-sm:hidden">Visit</span>
        </div>
        <div className="mt-auto">
          <p className="font-serif text-[1.7rem] leading-[1.05] sm:text-4xl tracking-[-0.02em]">Your morning, poured slowly</p>
          <div className="mt-4 flex items-center gap-4">
            <span className="shop-button inline-flex h-9 items-center rounded-full px-4 text-sm font-medium">See the menu</span>
            <span className="text-sm opacity-80">Open every day from seven</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function CodeScreen() {
  return (
    <div className="flex h-full flex-col-reverse lg:flex-row">
      <div className="flex min-w-0 flex-col gap-4 px-5 pb-5 pt-5 lg:w-[40%] lg:shrink-0">
        <p className="flex gap-2.5 rounded-xl bg-surface px-3.5 py-2.5 font-mono text-[13px] leading-6"><span className="text-nv-text">›</span> Build a website for the shop. Use my coffee photo.</p>
        <p className="font-serif text-[17px] leading-7">I&apos;ll make one page with your photo behind the headline, then check it on a phone size.</p>
        <div className="overflow-hidden rounded-xl border border-line">
          <div className="flex items-center gap-3 px-3.5 py-2.5 font-mono text-[13px]"><span className="flex-1">index.html</span><span className="text-nv-text">+64</span></div>
          <div className="flex items-center gap-3 border-t border-line px-3.5 py-2.5 font-mono text-[13px]"><span className="flex-1">style.css</span><span className="text-nv-text">+88</span></div>
          <div className="flex gap-2 border-t border-line px-3 py-2.5">
            <span className="rounded-lg bg-nv px-3 py-1 text-sm font-medium text-on-nv">Accept</span>
            <span className="rounded-lg border border-line px-3 py-1 text-sm">Reject</span>
          </div>
        </div>
        <div className="mt-auto max-lg:hidden"><Box hint="Ask DevSpace Code" model="Auto" /></div>
      </div>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col border-line max-lg:border-b lg:border-l">
        <p className="flex h-10 shrink-0 items-center gap-2 border-b border-line px-4 text-sm font-medium"><Icon name="eye" className="size-4 text-muted" /> Preview</p>
        <ShopSite />
      </div>
    </div>
  );
}

const SCREENS: Record<Mode, () => React.JSX.Element> = { chat: ChatScreen, cowork: CoworkScreen, code: CodeScreen };

/** The product at full size on the landing page. The switch inside it and the descriptions under it both change the mode. */
export default function ProductView() {
  const [mode, setMode] = useState<Mode>("code");
  const Screen = SCREENS[mode];
  const index = MODES.findIndex((m) => m.id === mode);
  return (
    <>
      <div className="rise overflow-hidden rounded-[18px] border border-line bg-bg shadow-pop" style={{ "--d": "80ms" } as React.CSSProperties}>
        <div className="flex">
          <div aria-hidden className="hidden w-56 shrink-0 flex-col gap-3 border-r border-line bg-side p-3 md:flex">
            <p className="flex items-center gap-2 px-1.5 py-1.5 font-semibold"><Mark height={20} /> DevSpace</p>
            <p className="flex h-9 items-center gap-2.5 rounded-lg border border-line bg-surface px-2.5 text-sm font-medium shadow-edge"><Icon name="plus" className="size-[18px] text-nv-text" /> {HISTORY[mode].action}</p>
            <div className="text-sm text-muted">
              <p className="mb-1.5 px-2.5 pt-1 text-xs text-faint">Today</p>
              {HISTORY[mode].items.map((t, i) => <p key={t} className={`truncate rounded-lg px-2.5 py-2 ${i ? "" : "bg-surface-2 text-fg"}`}>{t}</p>)}
            </div>
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex h-14 items-center justify-center">
              <div role="tablist" aria-label="See each mode" className="relative grid grid-cols-3 rounded-[10px] bg-surface p-[3px]">
                <span aria-hidden className="mode-pill absolute inset-y-[3px] left-[3px] w-[calc((100%-6px)/3)] rounded-[7px] bg-surface-2 shadow-edge" style={{ transform: `translateX(${index * 100}%)` }} />
                {MODES.map((m) => (
                  <button key={m.id} id={`tab-${m.id}`} role="tab" aria-selected={m.id === mode} aria-controls="product-screen" onClick={() => setMode(m.id)} className={`relative rounded-[7px] px-4 py-1 text-sm font-medium leading-6 transition-colors sm:px-5 ${m.id === mode ? "text-fg" : "text-muted hover:text-fg"}`}>{m.title}</button>
                ))}
              </div>
            </div>
            <div id="product-screen" role="tabpanel" aria-labelledby={`tab-${mode}`} className="min-h-[34rem] border-t border-line lg:h-[35rem]">
              <div key={mode} className="fade-in h-full"><Screen /></div>
            </div>
          </div>
        </div>
      </div>

      <div id="modes" className="mt-10 grid scroll-mt-10 gap-x-10 gap-y-9 md:grid-cols-3">
        {MODES.map((m) => (
          <button key={m.id} aria-pressed={m.id === mode} onClick={() => setMode(m.id)} className="group flex flex-col rounded-lg text-left">
            <span className={`text-xl font-medium transition-colors ${m.id === mode ? "text-fg" : "text-muted group-hover:text-fg"}`}>{m.title}</span>
            <span className={`mt-3 h-0.5 rounded-full transition-colors ${m.id === mode ? "bg-nv" : "bg-line"}`} />
            <span className="mt-3 text-muted">{m.text}</span>
          </button>
        ))}
      </div>
    </>
  );
}
