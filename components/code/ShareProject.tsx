import { useEffect, useMemo, useState } from "react";
import type { Files } from "@/lib/files";
import { MAX_LINK, pack, shareable } from "@/lib/code/sharelink";
import { makeZip } from "@/lib/code/zip";
import { Icon } from "../Icons";
import Modal from "../Modal";

/** Share a browser session: a link that holds the project itself, or a ZIP file. */
export default function ShareProject({ title, files, onClose }: { title: string; files: Files; onClose: () => void }) {
  const safe = useMemo(() => shareable(files), [files]);
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const count = Object.keys(safe.files).length;

  useEffect(() => {
    let on = true;
    pack({ title, files: safe.files }).then((hash) => { if (on) setLink(`${location.origin}/share#${hash}`); }, () => { if (on) setLink(""); });
    return () => { on = false; };
  }, [title, safe]);

  const tooLong = link !== null && link.length > MAX_LINK;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link!);
      setCopied(true);
    } catch {
      window.prompt("Copy this link:", link!);
    }
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([makeZip(files)], { type: "application/zip" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${title.replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "project"}.zip`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  return (
    <Modal title="Share this project" onClose={onClose}>
      <div className="flex items-center justify-between border-b border-line px-4 py-3">
        <h2 className="font-medium">Share this project</h2>
        <button onClick={onClose} aria-label="Close" className="text-muted hover:text-fg"><Icon name="x" className="size-4" /></button>
      </div>
      <div className="space-y-4 p-4 text-sm">
        <div>
          <p className="text-fg">Link</p>
          <p className="mt-1 text-muted">Holds a copy of {count} file{count === 1 ? "" : "s"} as they are now. Nothing is uploaded, and a link can&apos;t be taken back once you have sent it.</p>
          {(safe.left.length > 0 || safe.blanked > 0) && <p className="mt-2 text-warn">{[safe.left.length > 0 && `Left out: ${safe.left.join(", ")}.`, safe.blanked > 0 && `${safe.blanked} key${safe.blanked === 1 ? "" : "s"} or token${safe.blanked === 1 ? "" : "s"} blanked.`].filter(Boolean).join(" ")}</p>}
          {tooLong || link === "" ? <p className="mt-2 text-warn">This project is too large for a link. Download it instead.</p> : (
            <button onClick={() => void copy()} disabled={!link || !count} className="mt-3 rounded-lg bg-nv px-4 py-2 font-medium text-on-nv transition-colors hover:bg-nv-hover disabled:opacity-40">{copied ? "Copied" : "Copy link"}</button>
          )}
        </div>
        <div className="border-t border-line pt-4">
          <p className="text-fg">ZIP file</p>
          <p className="mt-1 text-muted">Every file in the project, for yourself, including any private ones.</p>
          <button onClick={download} className="mt-3 rounded-lg border border-line px-4 py-2 text-muted transition-colors hover:border-faint hover:text-fg">Download</button>
        </div>
      </div>
    </Modal>
  );
}
