import type { CSSProperties } from "react";
import { GREETING_STYLE } from "./config";

/** Animation delay for the `.rise` / `.pop` classes. */
export const delay = (ms: number) => ({ "--d": `${ms}ms` }) as CSSProperties;

/** A suggestion under a message box. */
export const CHIP = "h-9 rounded-[10px] border border-line px-3.5 text-sm text-muted transition-colors hover:bg-surface hover:text-fg";
/** The headline of an empty Chat, Cowork or Code screen. */
export const HOME_TITLE = "font-serif text-[2rem] leading-tight tracking-[-0.015em] sm:text-[2.75rem]";

export const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const firstName = (name: string) => capitalize(name.trim().split(/\s+/)[0] ?? "");

export function greeting(name: string, hour = new Date().getHours()) {
  const who = firstName(name);
  if (GREETING_STYLE === "welcome") return `Welcome, ${who}`;
  const part = hour >= 5 && hour < 12 ? "morning" : hour >= 12 && hour < 17 ? "afternoon" : "evening";
  return `Good ${part}, ${who}`;
}

export const uid = () => crypto.randomUUID();

/** Buckets items by recency for sidebar lists. */
export function groupByDate<T extends { updated: number; starred?: boolean }>(items: T[]) {
  const day = 86_400_000;
  const start = new Date().setHours(0, 0, 0, 0);
  const groups: { label: string; items: T[] }[] = [
    { label: "Starred", items: [] },
    { label: "Today", items: [] },
    { label: "Previous 7 days", items: [] },
    { label: "Older", items: [] },
  ];
  for (const item of [...items].sort((a, b) => b.updated - a.updated)) {
    const bucket = item.starred ? 0 : item.updated >= start ? 1 : item.updated >= start - 7 * day ? 2 : 3;
    groups[bucket].items.push(item);
  }
  return groups.filter((g) => g.items.length);
}

export function download(name: string, content: string, type = "text/plain") {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export const titleFromGoal = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 56) || "New task";
