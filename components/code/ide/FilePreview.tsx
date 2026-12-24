"use client";
import type { EditorState } from "@codemirror/state";
import { useEffect, useMemo, useState } from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import "katex/dist/katex.min.css";
import { displayPath } from "@/lib/code/folders";
import type { Editors, Snapshot } from "@/lib/code/editors";
import { HAS_PREVIEW, mediaType } from "@/lib/code/file-icons";
import { joinPath } from "@/lib/code/vscode-files";
import { MD_PLUGINS, MD_REHYPE, prepareMath } from "@/lib/markdown";

type Load = (path: string) => Promise<Blob>;

/** A web address for a file's bytes, for as long as it is shown. */
function useMedia(path: string | null, load: Load | null, version?: string) {
  const [state, setState] = useState<{ path: string; url: string; size: number } | { path: string; error: string } | null>(null);
  useEffect(() => {
    if (!path || !load) return;
    let url = "";
    let live = true;
    load(path).then((b) => {
      if (!live) return;
      url = URL.createObjectURL(b);
      setState({ path, url, size: b.size });
    }, (e: Error) => { if (live) setState({ path, error: e.message }); });
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [path, load, version]);
  return state && state.path === path ? state : null;
}

const size = (n: number) => (n < 1000 ? `${n} B` : n < 1e6 ? `${(n / 1000).toFixed(1)} KB` : `${(n / 1e6).toFixed(1)} MB`);

/** An image, sound or video from the folder. */
function MediaPreview({ path, load, version }: { path: string; load: Load | null; version?: string }) {
  const type = mediaType(path);
  const media = useMedia(type ? path : null, load, version);
  const [shape, setShape] = useState("");
  const [full, setFull] = useState(false);
  const note = !type || !load ? `${displayPath(path)} is a binary file and can't be shown in the editor.` : !media ? "Loading…" : "error" in media ? media.error : null;
  if (note || !media || !("url" in media)) return <div className="absolute inset-0 z-[6] grid place-items-center bg-bg p-6 text-center text-muted">{note}</div>;
  return (
    <div className="absolute inset-0 z-[6] flex flex-col bg-bg">
      <div className={`min-h-0 flex-1 overflow-auto p-4 ${full ? "" : "grid place-items-center"}`}>
        {type!.startsWith("image/") ? (
          <button onClick={() => setFull((v) => !v)} title={full ? "Fit to the window" : "Show at full size"} className={full ? "cursor-zoom-out" : "h-full w-full cursor-zoom-in"}>
            {/* eslint-disable-next-line @next/next/no-img-element -- a file from your own folder, not a site asset */}
            <img src={media.url} alt={displayPath(path)} onLoad={(e) => setShape(`${e.currentTarget.naturalWidth} × ${e.currentTarget.naturalHeight}`)} className={`checker ${full ? "max-w-none" : "mx-auto max-h-full max-w-full object-contain"}`} />
          </button>
        ) : type!.startsWith("audio/") ? <audio controls src={media.url} /> : <video controls src={media.url} className="max-h-full max-w-full" />}
      </div>
      <p className="shrink-0 border-t border-line px-3 py-1 text-xs text-faint">{[shape, size(media.size)].filter(Boolean).join("   ")}</p>
    </div>
  );
}

function Picture({ src, alt, load }: { src: string; alt?: string; load: Load | null }) {
  const web = /^https:\/\//i.test(src);
  const media = useMedia(web ? null : src, load);
  const url = web ? src : media && "url" in media ? media.url : null;
  if (!url) return <span className="text-faint">[{alt || "picture"}{media && "error" in media ? ": not found" : ""}]</span>;
  // eslint-disable-next-line @next/next/no-img-element -- pictures of a document being previewed
  return <img src={url} alt={alt ?? ""} className="inline-block max-w-full" />;
}

/** A Markdown file as it will look. Raw HTML in it is shown as text, so a document can never run anything here. */
function MarkdownPreview({ path, text, load, onOpen }: { path: string; text: string; load: Load | null; onOpen: (path: string) => void }) {
  const components = useMemo(() => {
    const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
    const local = (href: string) => {
      const clean = decodeURIComponent(href.split(/[?#]/)[0]);
      return joinPath(clean.startsWith("/") ? "" : `/${dir}`, clean).slice(1);
    };
    return {
      img: ({ src, alt }: { src?: unknown; alt?: string }) => (typeof src === "string" && src ? <Picture src={/^https:\/\//i.test(src) ? src : local(src)} alt={alt} load={load} /> : null),
      a: ({ href, children }: { href?: string; children?: React.ReactNode }) => {
        if (!href || href.startsWith("#")) return <span className="underline decoration-faint">{children}</span>;
        if (/^[a-z][a-z\d+.-]*:/i.test(href)) return <a href={href} target="_blank" rel="noopener noreferrer nofollow">{children}</a>;
        return <a href={href} onClick={(e) => { e.preventDefault(); onOpen(local(href)); }} title={`Open ${local(href)}`}>{children}</a>;
      },
    };
  }, [path, load, onOpen]);
  const body = text.replace(/^---\n[\s\S]*?\n---\n/, ""); // settings at the top of a document
  return (
    <div className="absolute inset-0 z-[6] overflow-auto bg-bg px-8 py-6">
      <div className="md mx-auto max-w-3xl font-sans text-[15px]">
        <ReactMarkdown remarkPlugins={MD_PLUGINS} rehypePlugins={MD_REHYPE} components={components} urlTransform={defaultUrlTransform}>{prepareMath(body)}</ReactMarkdown>
      </div>
    </div>
  );
}

/** A drawing as it will look. Shown as a picture, so nothing inside it can run. */
function SvgPreview({ text }: { text: string }) {
  return (
    <div className="absolute inset-0 z-[6] grid place-items-center overflow-auto bg-bg p-6">
      {/* eslint-disable-next-line @next/next/no-img-element -- the text being edited */}
      <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`} alt="Preview of the drawing" className="checker max-h-full max-w-full" />
    </div>
  );
}

/** What covers a file's text: a picture that has none, or (when `id` is in `previewing`) the file as it will look. */
export default function FileLooks({ path, binary, editors, snapshot, id, previewing, load, onOpen }: { path: string; binary: boolean; editors: Editors<EditorState>; snapshot: Snapshot; id: string; previewing: Set<string>; load: Load | null; onOpen: (path: string) => void }) {
  if (binary) return <MediaPreview key={path} path={path} load={load} />;
  if (!previewing.has(id) || !HAS_PREVIEW.test(path)) return null;
  const text = snapshot.tabs.length ? editors.state(path)?.doc.toString() ?? "" : ""; // `snapshot` is new after every edit
  return /\.svg$/i.test(path) ? <SvgPreview text={text} /> : <MarkdownPreview path={path} text={text} load={load} onOpen={onOpen} />;
}
