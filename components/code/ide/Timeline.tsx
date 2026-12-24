"use client";
import { useEffect, useState } from "react";
import { Icon } from "@/components/Icons";
import type { FileCommit, LocalClient } from "@/lib/local/client";
import { setUserString, useUserString } from "@/lib/store";
import type { Compare } from "./DiffPane";

/** The commits that changed the open file, also under its earlier names. Choosing one shows what it changed. */
export default function Timeline({ client, root, path, head, onCompare }: { client: LocalClient; root: string; path: string | null; head: string | null; onCompare: (c: Compare) => void }) {
  const open = useUserString("code:timeline") === "1";
  const [found, setFound] = useState<{ path: string; commits: FileCommit[] } | null>(null);
  useEffect(() => {
    if (!open || !path) return;
    let live = true;
    client.gitFileLog(root, path).then((commits) => { if (live) setFound({ path, commits }); }, () => { if (live) setFound({ path, commits: [] }); });
    return () => { live = false; };
  }, [client, root, path, head, open]); // `head` changes with every commit
  const commits = found && found.path === path ? found.commits : null;
  const show = (c: FileCommit) => onCompare({
    path: c.path,
    note: `${c.subject} (${c.short})`,
    load: async () => {
      const [before, after] = await Promise.all([c.before ? client.gitShow(root, c.before, `${c.hash}^`) : null, client.gitShow(root, c.path, c.hash)]);
      return { before: before ?? "", after: after ?? "" };
    },
  });
  return (
    <div className="flex max-h-[35%] shrink-0 flex-col border-t border-line">
      <button onClick={() => setUserString("code:timeline", open ? "0" : "1")} aria-expanded={open} className="flex h-[26px] w-full shrink-0 items-center gap-1 px-1 text-[11px] font-semibold">
        <Icon name="chevronRight" className={`size-3.5 transition-transform ${open ? "rotate-90" : ""}`} /> Timeline
      </button>
      {open && (commits?.length ? (
        <ul aria-label="Timeline" className="min-h-0 overflow-y-auto pb-1">
          {commits.map((c) => (
            <li key={c.hash}>
              <button onClick={() => show(c)} title={`${c.subject}\n${c.author}, ${new Date(c.at).toLocaleString()}`} className="flex h-[22px] w-full items-center gap-2 pl-[22px] pr-2 text-left text-[13px] text-muted hover:bg-surface hover:text-fg">
                <span className="min-w-0 flex-1 truncate">{c.subject}</span>
                <span className="shrink-0 text-[11px] text-faint">{new Date(c.at).toLocaleDateString([], { month: "short", day: "numeric" })}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : <p className="px-6 pb-2 text-xs text-faint">{!path ? "Open a file to see its commits." : commits ? "No commits for this file yet." : "Loading…"}</p>)}
    </div>
  );
}
