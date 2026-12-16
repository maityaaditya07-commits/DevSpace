"use client";
import { useEffect, useState } from "react";
import { Icon, type IconName } from "@/components/Icons";
import Popover from "@/components/Popover";

export type Capability = "image" | "text-to-video" | "image-to-video" | "text-to-speech" | "speech-to-text";
export type MediaOption = {
  id: string;
  name: string;
  host: string;
  capabilities: Capability[];
  note: string;
  verified: boolean;
  status: "available" | "needs-config" | "rate-limited" | "unavailable";
  reason?: string;
  retryAt?: number;
};
export type CreateKind = "image" | "video" | "speech";
export type CreateChoice = { kind: CreateKind; option: MediaOption };
export const VOICES = ["Kore", "Puck", "Charon", "Fenrir", "Aoede", "Leda", "Orus", "Zephyr"];

const GROUPS: { kind: CreateKind; label: string; icon: IconName; has: (o: MediaOption) => boolean }[] = [
  { kind: "image", label: "Image", icon: "image", has: (o) => o.capabilities.includes("image") },
  { kind: "video", label: "Video", icon: "film", has: (o) => o.capabilities.includes("text-to-video") },
  { kind: "speech", label: "Speech", icon: "speaker", has: (o) => o.capabilities.includes("text-to-speech") },
];
export const KIND_LABEL: Record<CreateKind, string> = { image: "Image", video: "Video", speech: "Speech" };

/** The status line for an option: what it is, and plainly whether it can be used now. */
export function statusText(o: MediaOption, now = Date.now()): string {
  if (o.status === "available") return `${o.host} · ${o.note}${o.verified ? "" : " · not yet verified"}`;
  if (o.status === "needs-config") return `Needs setup: ${o.reason}`;
  const wait = o.retryAt && now ? Math.max(1, Math.round((o.retryAt - now) / 60_000)) : null; // now 0: not checked yet
  if (o.status === "rate-limited") return `Free limit reached${wait ? ` · try again in about ${wait} min` : ""}`;
  return `Temporarily unavailable${wait ? ` · checking again in about ${wait} min` : ""}`;
}

let cache: { at: number; options: MediaOption[] } | null = null;
export async function loadMediaOptions(force = false): Promise<MediaOption[] | null> {
  if (!force && cache && Date.now() - cache.at < 30_000) return cache.options;
  const j = (await fetch("/api/media", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null), () => null)) as { options?: MediaOption[] } | null;
  if (j?.options) cache = { at: Date.now(), options: j.options };
  return cache?.options ?? null;
}

/**
 * Pick what the next message creates: a text reply (default), an image, a video or speech. Options come from the
 * server, which lists free services only. Ones that can't run are dimmed with the reason, never shown as working.
 */
export default function CreateMenu({ value, onChange, voice, onVoice }: { value: CreateChoice | null; onChange: (c: CreateChoice | null) => void; voice: string; onVoice: (v: string) => void }) {
  const [options, setOptions] = useState<MediaOption[] | null>(cache?.options ?? null);
  const [now, setNow] = useState(() => cache?.at ?? 0);
  const refresh = () => {
    void loadMediaOptions(true).then((o) => {
      if (o) setOptions(o);
      setNow(cache?.at ?? 0); // statuses are relative to when they were checked
    });
  };
  useEffect(() => {
    let live = true;
    void loadMediaOptions().then((o) => { if (live && o) setOptions(o); });
    return () => { live = false; };
  }, []);
  return (
    <Popover
      up
      className="w-[22rem] max-w-[calc(100vw-2rem)]"
      trigger={({ toggle, open }) => (
        <button
          onClick={() => { if (!open) refresh(); toggle(); }}
          aria-expanded={open}
          aria-label={value ? `Creating: ${KIND_LABEL[value.kind]}. Change` : "Create an image, video or speech"}
          title="Create an image, video or speech"
          className={`flex h-9 items-center gap-1.5 rounded-lg px-2 text-sm transition-colors ${value ? "bg-nv/10 text-nv-text" : "text-muted hover:bg-surface-2 hover:text-fg"}`}
        >
          <Icon name={value ? GROUPS.find((g) => g.kind === value.kind)!.icon : "sparkle"} className="size-[18px]" />
          {value && <span>{KIND_LABEL[value.kind]}</span>}
        </button>
      )}
    >
      {(close) => (
        <div className="space-y-1" role="listbox" aria-label="What to create">
          <button role="option" aria-selected={!value} onClick={() => { onChange(null); close(); }} className="flex w-full items-start gap-3 rounded-xl px-3 py-2 text-left hover:bg-surface">
            <Icon name="chat" className="mt-0.5 size-4 text-muted" />
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] font-semibold">Text reply</span>
              <span className="block text-xs text-faint">The model picked below answers</span>
            </span>
            {!value && <Icon name="check" className="mt-1 size-4 text-nv-text" />}
          </button>
          {!options && <p className="px-3 py-2 text-sm text-faint">Checking what this server can create…</p>}
          {options &&
            GROUPS.map((g) => {
              const list = options.filter(g.has);
              return (
                <div key={g.kind} className="border-t border-line pt-1">
                  <p className="flex items-center gap-1.5 px-3 pb-0.5 pt-1 text-xs font-medium uppercase tracking-wide text-faint">
                    <Icon name={g.icon} className="size-3.5" /> {g.label}
                  </p>
                  {!list.length && <p className="px-3 py-1.5 text-xs text-faint">No free service offers this.</p>}
                  {list.map((o) => {
                    const ok = o.status === "available";
                    const selected = value?.kind === g.kind && value.option.id === o.id;
                    return (
                      <button
                        key={o.id}
                        role="option"
                        aria-selected={selected}
                        aria-disabled={!ok}
                        onClick={() => { if (ok) { onChange({ kind: g.kind, option: o }); close(); } }}
                        className={`flex w-full items-start gap-3 rounded-xl px-3 py-1.5 text-left ${ok ? "hover:bg-surface" : "cursor-not-allowed opacity-50"}`}
                      >
                        <span className="min-w-0 flex-1">
                          <span className={`block text-[15px] ${ok ? "font-semibold" : "font-normal text-muted"}`}>{o.name}</span>
                          <span className="block text-xs text-faint">{statusText(o, now)}</span>
                          {g.kind === "video" && ok && <span className="block text-xs text-faint">Attach a picture to animate it (image-to-video)</span>}
                        </span>
                        {selected && <Icon name="check" className="mt-1 size-4 text-nv-text" />}
                      </button>
                    );
                  })}
                </div>
              );
            })}
          {value?.kind === "speech" && (
            <label className="flex items-center justify-between gap-2 border-t border-line px-3 pt-2 text-sm text-muted">
              Voice
              <select value={voice} onChange={(e) => onVoice(e.target.value)} className="h-8 rounded-lg border border-line bg-bg px-2 text-fg">
                {VOICES.map((v) => <option key={v}>{v}</option>)}
              </select>
            </label>
          )}
        </div>
      )}
    </Popover>
  );
}
