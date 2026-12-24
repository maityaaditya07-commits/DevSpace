"use client";
import { memo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import "katex/dist/katex.min.css";
import { linkComponent, MD_PLUGINS, MD_REHYPE, prepareMath } from "@/lib/markdown";
import { Icon } from "@/components/Icons";
import { Mark } from "@/components/Logo";
import type { User } from "@/lib/auth";
import { linkCitations, siteOf } from "@/lib/research";
import { parseArtifacts, type Segment } from "@/lib/artifacts";
import type { ChatMsg } from "@/lib/stream";

/** File extension for a created file, from its data URL's type. */
const mediaExt = (dataUrl: string) => ({ "image/png": "png", "image/webp": "webp", "audio/wav": "wav", "video/mp4": "mp4", "video/webm": "webm" })[/^data:([^;]+)/.exec(dataUrl)?.[1] ?? ""] ?? "jpg";

export function CodeBlock({ children }: { children?: React.ReactNode }) {
  const ref = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);

  async function copy() {
    await navigator.clipboard.writeText(ref.current?.innerText ?? "");
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <div className="relative overflow-hidden rounded-xl border border-line bg-code font-sans">
      <button onClick={copy} className="absolute right-2 top-2 rounded-md bg-code px-2 py-1 text-xs text-muted transition-colors hover:text-fg">
        {copied ? "Copied" : "Copy"}
      </button>
      <pre ref={ref} className="overflow-x-auto p-4 pr-16 font-mono text-sm leading-6">
        {children}
      </pre>
    </div>
  );
}

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="md md-serif">
      <ReactMarkdown remarkPlugins={PLUGINS} rehypePlugins={MD_REHYPE} components={MD_COMPONENTS}>
        {prepareMath(text)}
      </ReactMarkdown>
    </div>
  );
});
const MD_COMPONENTS = { pre: ({ children }: { children?: React.ReactNode }) => <CodeBlock>{children}</CodeBlock>, a: linkComponent };

const PLUGINS = MD_PLUGINS;

/** Compact token count: 840, 13.7k, 1.2M. */
const compact = (n: number) => (n < 1000 ? String(n) : n < 1_000_000 ? `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k` : `${(n / 1_000_000).toFixed(1)}M`);

/**
 * One quiet line under a reply: which model answered, how long it thought, the tokens it used and what that cost.
 * Token counts are the provider's own (never estimated); the details are in the hover text.
 */
function ReplyInfo({ msg }: { msg: ChatMsg }) {
  const u = msg.usage;
  const known = u && (u.input !== null || u.output !== null);
  const total = known ? (u.total ?? (u.input ?? 0) + (u.output ?? 0)) : null;
  const parts = [
    msg.model ? `Answered by ${msg.model}` : u?.model,
    msg.thought ? `Thought for ${msg.thought >= 60 ? `${Math.floor(msg.thought / 60)}m ${msg.thought % 60}s` : `${msg.thought}s`}` : null,
    total !== null ? `${compact(total)} tokens` : null,
    known && u?.free ? "Free" : null,
  ].filter(Boolean);
  const detail = known
    ? `${(u!.input ?? 0).toLocaleString()} tokens read (your message and the conversation) + ${(u!.output ?? 0).toLocaleString()} written, as reported by the provider. ${u!.free ? "This model runs on a free tier (or on your own machine), so it cost you nothing." : "This model runs on your own connection: its provider's prices apply."}`
    : "The provider did not report token counts for this reply.";
  return (
    <span className="ml-2 flex min-w-0 gap-3 overflow-hidden whitespace-nowrap text-xs text-faint" title={detail}>
      {parts.map((p, i) => <span key={i} className={i ? "shrink-0" : "truncate"}>{p}</span>)}
    </span>
  );
}

type ArtifactSegment = Extract<Segment, { kind: "artifact" }>;

type Props = {
  msg: ChatMsg;
  user: User;
  streaming?: boolean;
  onRetry?: () => void;
  onOpenArtifact?: (key: string) => void;
  onSettings?: () => void;
};

function Message({ msg, user, streaming, onRetry, onOpenArtifact, onSettings }: Props) {
  const [copied, setCopied] = useState(false);
  const [vote, setVote] = useState<"up" | "down" | null>(null);

  if (msg.role === "user") {
    return (
      <div className="rise-fast flex justify-end" aria-label={`${user.name || "You"} said`}>
        <div className="flex min-w-0 max-w-[85%] flex-col items-end gap-2">
          {msg.attachments && (
            <ul className="flex flex-wrap justify-end gap-2">
              {msg.attachments.map((a, i) => (
                <li key={i} className="flex items-center gap-2 rounded-lg border border-line bg-surface px-2.5 py-1 text-sm">
                  <Icon name={a.kind === "image" ? "eye" : "file"} className="size-4 text-faint" />
                  <span className="max-w-[12rem] truncate">{a.name}</span>
                </li>
              ))}
            </ul>
          )}
          {msg.content && <div className="whitespace-pre-wrap break-words rounded-2xl bg-surface-2 px-4 py-2.5 text-[16px] leading-7">{msg.content}</div>}
          {msg.redacted ? <p className="text-xs text-faint">{msg.redacted} secret{msg.redacted === 1 ? "" : "s"} removed before sending and saving.</p> : null}
        </div>
      </div>
    );
  }

  const segments = parseArtifacts(msg.content);
  const plain = segments.filter((s) => s.kind === "text").map((s) => (s as { text: string }).text).join("\n").trim();

  async function copy() {
    await navigator.clipboard.writeText(plain || msg.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  const action = "grid size-8 place-items-center rounded-lg text-faint transition-colors hover:bg-surface hover:text-fg";

  return (
    <div className="rise-fast space-y-4">
      {msg.sources && msg.sources.length > 0 && (
        <details className="text-sm text-muted">
          <summary className="flex w-fit cursor-pointer select-none items-center gap-2 transition-colors hover:text-fg">
            <Icon name="globe" className="size-4" /> Read {msg.sources.length} source{msg.sources.length === 1 ? "" : "s"}
            <Icon name="chevronDown" className="size-3.5" />
          </summary>
          <ol className="mt-2 divide-y divide-line rounded-xl border border-line">
            {msg.sources.map((s, i) => (
              <li key={s.url}>
                <a href={s.url} target="_blank" rel="noopener noreferrer nofollow" className="flex min-w-0 items-baseline gap-2 px-3 py-2 transition-colors hover:text-fg">
                  <span className="w-5 shrink-0 text-right text-faint">{i + 1}</span>
                  <span className="min-w-0 flex-1 truncate">{s.title}</span>
                  <span className="max-w-[40%] shrink-0 truncate text-xs text-faint">{siteOf(s.url)}</span>
                </a>
              </li>
            ))}
          </ol>
        </details>
      )}

      {msg.media && (
        <figure className="space-y-2">
          {msg.media.kind === "image" ? (
            // A data URL made by DevSpace itself (not model-written markup), so it is safe to show.
            // eslint-disable-next-line @next/next/no-img-element
            <img src={msg.media.dataUrl} alt={msg.media.prompt} className="max-h-[512px] w-auto max-w-full rounded-xl border border-line" />
          ) : msg.media.kind === "video" ? (
            <video controls loop playsInline src={msg.media.dataUrl} className="max-h-[512px] w-auto max-w-full rounded-xl border border-line" />
          ) : (
            <audio controls src={msg.media.dataUrl} className="w-full max-w-md" />
          )}
          <figcaption className="flex flex-wrap items-center gap-x-3 text-xs text-faint">
            <span>{msg.media.kind === "image" ? "Image" : msg.media.kind === "video" ? (msg.media.from === "image" ? "Video from your picture" : "Video") : "Speech"} · {msg.media.by}{msg.media.by === "Sana" ? " (Pollinations adds a small watermark)" : ""}</span>
            <a href={msg.media.dataUrl} download={`devspace-${msg.media.kind}.${mediaExt(msg.media.dataUrl)}`} className="hover:text-fg hover:underline">Download</a>
          </figcaption>
        </figure>
      )}
      {streaming && !msg.content && !msg.media && <p role="status" className="shimmer font-serif text-lg">{msg.status ? `${msg.status}${msg.thinking ? ` ${msg.thinking.seconds}s` : ""}` : (msg.thinking ? `Thinking… ${msg.thinking.seconds}s` : "Thinking…")}</p>}
      {msg.failed ? (
        <div className="space-y-2">
          <p role="alert" className="text-danger">{msg.content}</p>
          {onSettings && /Settings/.test(msg.content) && (
            <button onClick={onSettings} className="rounded-lg border border-line px-3 py-1.5 text-sm transition-colors hover:border-faint">Open Settings</button>
          )}
        </div>
      ) : (
        segments.map((s, i) =>
          s.kind === "text" ? (
            s.text.trim() && <Markdown key={i} text={linkCitations(s.text, msg.sources)} />
          ) : (
            <button
              key={i}
              onClick={() => onOpenArtifact?.(s.key)}
              className="flex w-full items-center gap-4 rounded-2xl border border-line bg-raised px-4 py-3 text-left shadow-card transition-colors hover:border-faint"
            >
              <span className="grid size-10 place-items-center rounded-lg bg-surface-2"><Icon name={(s as ArtifactSegment).type === "code" ? "code" : "layers"} className="size-5" /></span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{s.title}</span>
                <span className="block text-sm text-faint">{s.done ? `${s.type} · Click to open` : "Writing…"}</span>
              </span>
            </button>
          ),
        )
      )}

      {msg.trimmed && !streaming && <p role="note" className="text-sm text-muted">Note: {msg.trimmed}</p>}
      {msg.stopped && !streaming && (
        <p role="alert" className="text-sm text-danger">The reply stopped before it was finished: {msg.stopped} {onRetry ? "Press Retry to try again, or pick another model." : ""}</p>
      )}
      {streaming ? (
        msg.content && <Mark height={22} className="breathe" />
      ) : (
        <div className="flex items-center gap-0.5">
          <button onClick={copy} aria-label="Copy reply" title="Copy" className={action}><Icon name={copied ? "check" : "copy"} className="size-[17px]" /></button>
          <button onClick={() => setVote(vote === "up" ? null : "up")} aria-pressed={vote === "up"} aria-label="Good reply" className={`${action} ${vote === "up" ? "!text-nv-text" : ""}`}><Icon name="thumbUp" className="size-[17px]" /></button>
          <button onClick={() => setVote(vote === "down" ? null : "down")} aria-pressed={vote === "down"} aria-label="Bad reply" className={`${action} ${vote === "down" ? "!text-fg" : ""}`}><Icon name="thumbDown" className="size-[17px]" /></button>
          {onRetry && <button onClick={onRetry} aria-label="Retry" title="Retry" className={action}><Icon name="retry" className="size-[17px]" /></button>}
          {(msg.usage || msg.model || msg.thought) && <ReplyInfo msg={msg} />}
        </div>
      )}
    </div>
  );
}

// Finished messages never re-render while the latest one streams.
export default memo(Message);
