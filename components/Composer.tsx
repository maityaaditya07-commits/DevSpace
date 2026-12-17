"use client";
import { useEffect, useRef, useState } from "react";
import { Icon } from "./Icons";
import ModelPicker from "./ModelPicker";
import { MAX_FILES, readFiles, readFolder } from "@/lib/attach";
import type { Attachment } from "@/lib/stream";
import { useDictation } from "@/lib/voice";

type Props = {
  mode?: "chat" | "cowork"; // which mode's model the picker changes
  webAllowed?: boolean; // false when web search is turned off for this mode (Settings › Tools)
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  onStop: () => void;
  busy: boolean;
  attachments: Attachment[];
  onAttachments: (next: Attachment[]) => void;
  web: boolean;
  onWeb: (on: boolean) => void;
  placeholder?: string;
  focusSignal?: number; // bump to focus the textarea
  notice?: React.ReactNode;
  extraLeft?: React.ReactNode;
};

const tool = "grid size-8 shrink-0 place-items-center rounded-lg text-muted transition-colors hover:bg-surface-2 hover:text-fg sm:size-9";

/** The Chat/Cowork message box: attachments, web search, dictation, model + power level, send. */
export default function Composer({ mode, webAllowed = true, value, onChange, onSend, onStop, busy, attachments, onAttachments, web, onWeb, placeholder = "How can I help you today?", focusSignal = 0, notice, extraLeft }: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const folderPicker = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState("");
  const [reading, setReading] = useState("");
  const [menu, setMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  // The upload menu closes on a click anywhere else or on Escape.
  useEffect(() => {
    if (!menu) return;
    const away = (e: PointerEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenu(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setMenu(false); };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", esc); };
  }, [menu]);
  const dictation = useDictation((text) => onChange((value ? value.trimEnd() + " " : "") + text));

  // Grow with the content, up to 220px.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [value]);

  useEffect(() => {
    if (focusSignal) ref.current?.focus();
  }, [focusSignal]);

  async function addFiles(files: File[]) {
    const { ok, rejected } = await readFiles(files, attachments.length, setReading);
    onAttachments([...attachments, ...ok]);
    setProblem(rejected.length ? `Skipped: ${rejected.join(", ")}` : "");
  }

  async function addFolder(files: File[]) {
    if (!files.length) return;
    setReading("Reading the folder…");
    const { attachment, name } = await readFolder(files);
    setReading("");
    if (attachment) onAttachments([...attachments, attachment]);
    setProblem(attachment ? "" : `Skipped: ${name} (no text or code files in it)`);
  }

  const canSend = (value.trim().length > 0 || attachments.length > 0) && !reading;

  return (
    <div
      className="rounded-3xl border border-line bg-surface shadow-[0_10px_40px_rgba(0,0,0,0.25)] transition-colors focus-within:border-faint"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        void addFiles(Array.from(e.dataTransfer.files));
      }}
    >
      {notice && <div className="px-4 pt-3">{notice}</div>}
      {attachments.length > 0 && (
        <ul className="flex flex-wrap gap-2 px-4 pt-3">
          {attachments.map((a, i) => (
            <li key={`${a.name}${i}`} className="flex items-center gap-2 rounded-lg border border-line bg-bg px-2.5 py-1 text-sm">
              <Icon name={a.kind === "image" ? "eye" : "file"} className="size-4 text-faint" />
              <span className="max-w-[10rem] truncate">{a.name}</span>
              <button onClick={() => onAttachments(attachments.filter((_, j) => j !== i))} aria-label={`Remove ${a.name}`} className="text-faint hover:text-fg">
                <Icon name="x" className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <textarea
        ref={ref}
        value={value}
        rows={1}
        autoFocus
        placeholder={placeholder}
        aria-label="Message"
        onChange={(e) => onChange(e.target.value)}
        onPaste={(e) => {
          const images = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith("image/"));
          if (images.length) {
            e.preventDefault();
            void addFiles(images);
          }
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (!busy && canSend) onSend();
          }
        }}
        className="block max-h-[220px] min-h-14 w-full resize-none bg-transparent px-5 pb-1 pt-4 text-[17px] leading-7 outline-none placeholder:text-faint"
      />
      {reading && <p role="status" className="shimmer px-5 pb-1 text-sm text-muted">{reading}</p>}
      {problem && <p role="status" className="px-5 pb-1 text-sm text-muted">{problem}</p>}
      {dictation.error && (
        <p role="alert" className="flex items-start gap-2 px-5 pb-1 text-sm text-muted">
          <span className="flex-1">{dictation.error}</span>
          <button onClick={dictation.clearError} aria-label="Dismiss" className="text-faint hover:text-fg"><Icon name="x" className="size-4" /></button>
        </p>
      )}

      <div className="flex min-w-0 items-center gap-0.5 px-2 pb-2.5 pt-1 sm:gap-1 sm:px-2.5">
        <div ref={menuRef} className="relative">
          <button onClick={() => setMenu(!menu)} disabled={attachments.length >= MAX_FILES || !!reading} aria-expanded={menu} aria-label="Add files, photos or a folder" title="Add files, photos, audio, video or a folder" className={`${tool} disabled:opacity-40`}>
            <Icon name="plus" />
          </button>
          {menu && (
              <div role="menu" className="fade-in absolute bottom-11 left-0 z-20 w-64 rounded-xl border border-line bg-surface p-1 shadow-lg">
                <button role="menuitem" onClick={() => { setMenu(false); picker.current?.click(); }} className="flex w-full items-start gap-2.5 rounded-lg px-3 py-2 text-left text-sm hover:bg-surface-2">
                  <Icon name="file" className="mt-0.5 size-4 shrink-0 text-muted" />
                  <span>Upload files<span className="block text-xs text-faint">Photos, PDFs, audio, video, text and code</span></span>
                </button>
                <button role="menuitem" onClick={() => { setMenu(false); folderPicker.current?.click(); }} className="flex w-full items-start gap-2.5 rounded-lg px-3 py-2 text-left text-sm hover:bg-surface-2">
                  <Icon name="folder" className="mt-0.5 size-4 shrink-0 text-muted" />
                  <span>Upload a folder<span className="block text-xs text-faint">Its text and code files</span></span>
                </button>
              </div>
          )}
        </div>
        <input ref={picker} type="file" multiple hidden accept="image/*,audio/*,video/*,.pdf,text/*,.md,.json,.csv,.js,.jsx,.ts,.tsx,.py,.html,.css,.java,.c,.cpp,.h,.go,.rs,.rb,.php,.swift,.sh,.yml,.yaml,.xml,.sql,.toml,.docx,.pptx,.xlsx" onChange={(e) => { void addFiles(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
        <input ref={folderPicker} type="file" multiple hidden {...({ webkitdirectory: "" } as object)} onChange={(e) => { void addFolder(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
        {webAllowed && <button
          onClick={() => onWeb(!web)}
          aria-pressed={web}
          title="Search the web"
          className={`flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-sm transition-colors ${web ? "bg-surface-2 text-nv-text" : "text-muted hover:bg-surface-2 hover:text-fg"}`}
        >
          <Icon name="globe" className="size-[18px]" />
          {web && <span>Search</span>}
        </button>}
        {extraLeft}
        <div className="flex-1" />
        {dictation.state === "recording" && (
          <span className="flex items-center gap-2 text-sm text-muted" role="status" aria-live="polite">
            <span className="size-2 rounded-full bg-red-500 breathe" aria-hidden />
            <span className="tabular-nums">{Math.floor(dictation.seconds / 60)}:{String(dictation.seconds % 60).padStart(2, "0")}</span>
            <span className="h-1.5 w-12 overflow-hidden rounded-full bg-surface-2" aria-hidden>
              <span className="block h-full bg-nv transition-[width] duration-100" style={{ width: `${Math.round(dictation.level * 100)}%` }} />
            </span>
            <button onClick={dictation.cancel} aria-label="Cancel dictation" title="Cancel (discard the recording)" className="grid size-7 place-items-center rounded-lg text-faint hover:bg-surface-2 hover:text-fg">
              <Icon name="x" className="size-4" />
            </button>
          </span>
        )}
        {dictation.state === "transcribing" && (
          <span className="flex items-center gap-2 text-sm text-muted" role="status" aria-live="polite">
            <span className="shimmer">Transcribing…</span>
            <button onClick={dictation.cancel} aria-label="Cancel transcription" className="grid size-7 place-items-center rounded-lg text-faint hover:bg-surface-2 hover:text-fg">
              <Icon name="x" className="size-4" />
            </button>
          </span>
        )}
        {dictation.supported && dictation.state !== "transcribing" && (
          <button
            onClick={dictation.toggle}
            aria-pressed={dictation.listening}
            aria-label={dictation.listening ? "Stop and transcribe" : "Dictate"}
            title={dictation.listening ? "Stop and transcribe" : "Dictate (speak, then edit the text before sending)"}
            className={`${tool} ${dictation.listening ? "!text-nv-text" : ""}`}
          >
            <Icon name={dictation.listening ? "check" : "mic"} />
          </button>
        )}
        <ModelPicker mode={mode} />
        {busy ? (
          <button onClick={onStop} aria-label="Stop generating" className="grid size-9 shrink-0 place-items-center rounded-xl bg-surface-2 transition-colors hover:bg-line">
            <span className="size-3 rounded-sm bg-fg" />
          </button>
        ) : (
          <button onClick={onSend} disabled={!canSend} aria-label="Send message" className="grid size-9 shrink-0 place-items-center rounded-xl bg-nv text-black transition-colors hover:bg-nv-hover disabled:bg-surface-2 disabled:text-faint">
            <Icon name="arrowUp" className="size-5" />
          </button>
        )}
      </div>
    </div>
  );
}
