import { useEffect, useMemo, useRef, useState } from "react";
import { buildPreview, cleanPick, openInTab, PICKER, type Files, type Picked } from "@/lib/files";
import { Icon } from "../Icons";

const action = "rounded-lg px-3 py-1.5 text-sm text-muted transition-colors hover:bg-surface hover:text-fg";

/** Live preview of a page (index.html unless another is given) in a sandboxed iframe (no access to this site's storage). `onPick`: point at a part of the page to ask for a change to it. */
export default function Preview({ files, page = "index.html", onPick }: { files: Files; page?: string; onPick?: (picked: Picked, page: string) => void }) {
  const html = useMemo(() => buildPreview(files, page), [files, page]);
  const [reload, setReload] = useState(0);
  const [picking, setPicking] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    if (!picking || !onPick) return;
    const hear = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow) return;
      const picked = cleanPick(e.data);
      if (!picked) return;
      setPicking(false);
      onPick(picked, page);
    };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setPicking(false); };
    window.addEventListener("message", hear);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("message", hear); window.removeEventListener("keydown", esc); };
  }, [picking, onPick, page]);

  if (html === null) {
    return <div className="grid flex-1 place-items-center p-6 text-center text-faint">Nothing to preview yet. Add an index.html file, or ask the agent to build something.</div>;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-end gap-1 border-b border-line px-3 py-1.5">
        <span className="min-w-0 flex-1 truncate text-xs text-faint">{picking ? "Click the part you want to change (Esc to stop)" : page}</span>
        {onPick && <button onClick={() => setPicking((v) => !v)} aria-pressed={picking} title="Click a part of the page and say what to change" className={`flex items-center gap-1.5 ${action} ${picking ? "text-nv-text" : ""}`}><Icon name="pick" className="size-4" />Point</button>}
        <button onClick={() => setReload((n) => n + 1)} className={action}>Refresh</button>
        <button onClick={() => openInTab(html)} aria-label="Open in new tab" title="Open in new tab" className={action}><Icon name="external" className="size-4" /></button>
      </div>
      <iframe ref={frame} key={`${reload}${picking}`} title="Preview" sandbox="allow-scripts allow-modals allow-forms" srcDoc={picking ? html + PICKER : html} className="min-h-0 flex-1 bg-white" />
    </div>
  );
}
