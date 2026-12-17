"use client";
import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/Icons";
import ModelPicker from "@/components/ModelPicker";
import Popover from "@/components/Popover";
import { COMMANDS, PERMISSION_MODES } from "@/lib/agent";

type Props = {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onStop: () => void;
  busy: boolean;
  mode: string;
  onMode: (mode: string) => void;
  /** The choices for the mode chip (real folders show the permission profiles). Default: ask, plan, auto. */
  modes?: readonly { id: string; label: string; hint: string }[];
  paths: string[];
  focusFile: string | null;
  onFocusFile: (path: string | null) => void;
  placeholder?: string;
  /** Adds picked files or a folder to the project (browser sessions); absent where uploads don't apply. */
  onUpload?: (files: File[]) => void;
};

const ICON: Record<string, "list" | "rewind" | "pencil" | "sliders" | "layers"> = { plan: "list", auto: "rewind", autonomous: "rewind", balanced: "sliders", sandboxed: "layers", ask: "pencil" };

/** CLI-style prompt box: slash commands, @file mentions, permission modes (Shift+Tab cycles them). */
export default function CodeComposer({ value, onChange, onSubmit, onStop, busy, mode, onMode, modes = PERMISSION_MODES, paths, focusFile, onFocusFile, placeholder = "Ask DevSpace Code…", onUpload }: Props) {
  const nextMode = (m: string) => modes[(modes.findIndex((x) => x.id === m) + 1) % modes.length].id;
  const ref = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(0);
  const [sel, setSel] = useState(0);
  const filePicker = useRef<HTMLInputElement>(null);
  const folderPicker = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [value]);

  const slash = value.startsWith("/") && !value.includes(" ") ? COMMANDS.filter((c) => c.name.startsWith(value.toLowerCase())) : [];
  const mention = /(^|\s)@([\w./-]*)$/.exec(value.slice(0, caret));
  const files = mention ? paths.filter((p) => p.toLowerCase().includes(mention[2].toLowerCase())).slice(0, 6) : [];
  const items = slash.length ? slash.map((c) => ({ key: c.name, label: c.name, hint: c.hint })) : files.map((f) => ({ key: f, label: f, hint: "" }));
  const index = Math.min(sel, Math.max(items.length - 1, 0));

  function pick(i: number) {
    const item = items[i];
    if (!item) return;
    if (slash.length) {
      const cmd = COMMANDS.find((c) => c.name === item.key)!;
      onChange(cmd.name + (cmd.args ? " " : ""));
    } else if (mention) {
      const start = caret - mention[2].length - 1;
      const next = `${value.slice(0, start)}@${item.key} ${value.slice(caret)}`;
      onChange(next);
      setCaret(start + item.key.length + 2);
    }
    setSel(0);
    ref.current?.focus();
  }

  const active = modes.find((m) => m.id === mode) ?? modes[0];

  return (
    <div className="relative">
      {items.length > 0 && (
        <ul role="listbox" aria-label={slash.length ? "Commands" : "Files"} className="popover absolute bottom-full left-0 z-30 mb-2 max-h-64 w-full overflow-y-auto rounded-2xl border border-line bg-bg p-1.5 shadow-2xl shadow-black/30">
          {items.map((item, i) => (
            <li key={item.key}>
              <button role="option" aria-selected={i === index} onMouseDown={(e) => { e.preventDefault(); pick(i); }} className={`flex w-full items-center gap-3 rounded-lg px-3 py-1.5 text-left transition-colors ${i === index ? "bg-surface-2" : "hover:bg-surface"}`}>
                <span className="font-mono text-sm text-nv-text">{item.label}</span>
                <span className="truncate text-sm text-faint">{item.hint}</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="rounded-2xl border border-line bg-surface transition-colors focus-within:border-faint">
        <div className="flex items-start gap-2 px-4 pt-3.5">
          <span className="mt-0.5 font-mono text-nv-text" aria-hidden>›</span>
          <textarea
            ref={ref}
            value={value}
            rows={1}
            autoFocus
            spellCheck={false}
            placeholder={placeholder}
            aria-label="Prompt"
            onChange={(e) => { onChange(e.target.value); setCaret(e.target.selectionStart); setSel(0); }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
            onKeyDown={(e) => {
              if (e.key === "Tab" && e.shiftKey) {
                e.preventDefault();
                onMode(nextMode(mode));
                return;
              }
              if (items.length) {
                if (e.key === "ArrowDown") { e.preventDefault(); setSel((index + 1) % items.length); return; }
                if (e.key === "ArrowUp") { e.preventDefault(); setSel((index - 1 + items.length) % items.length); return; }
                if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && value !== items[index].key)) { e.preventDefault(); pick(index); return; }
                if (e.key === "Escape") { onChange(value + " "); return; }
              }
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (!busy && value.trim()) onSubmit();
              }
            }}
            className="max-h-[200px] min-h-7 w-full resize-none bg-transparent font-mono text-[15px] leading-7 outline-none placeholder:text-faint"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1 px-2.5 pb-2.5 pt-1">
          {onUpload && (
            <Popover
              up
              className="w-60"
              trigger={({ toggle }) => (
                <button onClick={toggle} aria-label="Add files or a folder to the project" title="Add files or a folder to the project" className="grid size-8 place-items-center rounded-lg text-muted transition-colors hover:bg-surface-2 hover:text-fg">
                  <Icon name="plus" className="size-4" />
                </button>
              )}
            >
              {(close) => (
                <div>
                  <button onClick={() => { close(); filePicker.current?.click(); }} className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm hover:bg-surface"><Icon name="file" className="size-4 text-muted" /> Upload files</button>
                  <button onClick={() => { close(); folderPicker.current?.click(); }} className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm hover:bg-surface"><Icon name="folder" className="size-4 text-muted" /> Upload a folder</button>
                </div>
              )}
            </Popover>
          )}
          {onUpload && <input ref={filePicker} type="file" multiple hidden onChange={(e) => { onUpload(Array.from(e.target.files ?? [])); e.target.value = ""; }} />}
          {onUpload && <input ref={folderPicker} type="file" multiple hidden {...({ webkitdirectory: "" } as object)} onChange={(e) => { onUpload(Array.from(e.target.files ?? [])); e.target.value = ""; }} />}
          <button
            onClick={() => onMode(nextMode(mode))}
            title={`${active.hint}. Shift+Tab to change.`}
            className={`flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-sm transition-colors hover:bg-surface-2 ${mode === "plan" ? "text-nv-text" : mode === "auto" || mode === "autonomous" || mode === "sandboxed" ? "text-fg" : "text-muted"}`}
          >
            <Icon name={ICON[mode] ?? "pencil"} className="size-4" />
            {active.label}
          </button>
          <Popover
            up
            className="max-h-72 w-72 overflow-y-auto"
            trigger={({ toggle }) => (
              <button onClick={toggle} title="Which file to focus on" aria-label="Focus file" className="flex h-8 items-center gap-1.5 rounded-lg px-2.5 font-mono text-sm text-muted transition-colors hover:bg-surface-2 hover:text-fg">
                <Icon name="code" className="size-4" />
                <span className="max-w-[9rem] truncate">{focusFile ?? "no file"}</span>
              </button>
            )}
          >
            {(close) => (
              <ul>
                <li><button onClick={() => { onFocusFile(null); close(); }} className="w-full rounded-lg px-3 py-1.5 text-left text-sm text-muted hover:bg-surface">No focus</button></li>
                {paths.map((p) => (
                  <li key={p}><button onClick={() => { onFocusFile(p); close(); }} className={`w-full truncate rounded-lg px-3 py-1.5 text-left font-mono text-sm hover:bg-surface ${p === focusFile ? "text-nv-text" : ""}`}>{p}</button></li>
                ))}
              </ul>
            )}
          </Popover>
          {/* Model and send stay together at the right, also when the row wraps on a narrow screen. */}
          <div className="ml-auto flex min-w-0 items-center gap-1">
            <ModelPicker mode="code" />
            {busy ? (
              <button onClick={onStop} aria-label="Stop" className="grid size-8 shrink-0 place-items-center rounded-lg bg-surface-2 transition-colors hover:bg-line"><span className="size-3 rounded-sm bg-fg" /></button>
            ) : (
              <button onClick={onSubmit} disabled={!value.trim()} aria-label="Send" className="grid size-8 shrink-0 place-items-center rounded-lg bg-nv text-black transition-colors hover:bg-nv-hover disabled:bg-surface-2 disabled:text-faint">
                <Icon name="arrowUp" className="size-[18px]" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
