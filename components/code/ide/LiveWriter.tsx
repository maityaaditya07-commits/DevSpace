"use client";
import { EditorView } from "@codemirror/view";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Pending } from "../DiffsPanel";
import { Icon } from "@/components/Icons";
import { liveState, setWritten } from "@/lib/code/cm";
import { displayPath } from "@/lib/code/folders";
import { liveText, liveWrite, type LiveWrite } from "@/lib/code/livewrite";
import FileIcon from "./FileIcon";

type Props = {
  live: string | null; // the agent's reply so far; null between replies
  busy: boolean;
  pending: Pending[]; // changes waiting for your yes
  read: (path: string) => Promise<string | null>;
  onOpen: (paths: string[]) => void; // written: they open in the editor, the last one in front
  onDecide: (p: Pending, verdict: "accepted" | "rejected") => void;
  onDirect: (() => void) | null; // "write directly from now on"; null when it already does
};

/** The agent's code appearing in the editor while it writes. When the file is written, the real tab takes over. */
export default function LiveWriter({ live, busy, pending, read, onOpen, onDecide, onDirect }: Props) {
  const now = useMemo(() => (live ? liveWrite(live) : null), [live]);
  const [shown, setShown] = useState<LiveWrite | null>(null); // stays after the reply ends, until the file is there
  const [base, setBase] = useState<{ path: string; round: number; text: string | null } | null>(null); // the file before this reply
  const [round, setRound] = useState({ live: false, n: 0, paths: [] as string[] }); // one reply; the files it wrote
  const [hidden, setHidden] = useState(false);
  if ((live !== null) !== round.live) setRound({ live: live !== null, n: round.n + (live !== null ? 1 : 0), paths: live !== null ? [] : round.paths });
  else if (now && round.paths.at(-1) !== now.path) setRound({ ...round, paths: [...round.paths.filter((x) => x !== now.path), now.path] });
  if (now && now !== shown) setShown(now);
  if (!busy && hidden) setHidden(false);

  const path = shown?.path ?? null;
  const waiting = pending.find((x) => x.change.path === path) ?? null;
  const known = base && base.path === path && base.round === round.n ? base : null;
  const { text, from, to } = useMemo(() => {
    if (waiting?.change.content != null && shown?.kind === "file") return { text: waiting.change.content, from: 0, to: waiting.change.content.length };
    return shown && (shown.kind === "file" || known) ? liveText(shown, known?.text ?? null) : { text: "", from: 0, to: 0 };
  }, [shown, known, waiting]);

  useEffect(() => {
    if (!path) return;
    let on = true;
    const n = round.n;
    read(path).then((t) => { if (on) setBase({ path, round: n, text: t }); }, () => { if (on) setBase({ path, round: n, text: null }); });
    return () => { on = false; };
  }, [path, read, round.n]);

  // The reply is over: once the file has changed, its own tab shows it. Otherwise nothing came of it. (The last few
  // characters of a reply can arrive with its end, so the file is compared with what it was, not with what was shown.)
  const before = known?.text;
  const { paths } = round;
  const kind = shown?.kind;
  useEffect(() => {
    if (!path || live !== null || waiting) return;
    let tries = 0;
    const t = setInterval(() => {
      void read(path).then((disk) => {
        const written = disk !== null && ((before !== undefined && disk !== before) || (!!text.trim() && (kind === "file" ? disk.startsWith(text.trimEnd()) : disk.trimEnd() === text.trimEnd())));
        if (!written && (busy || ++tries < 6)) return;
        clearInterval(t);
        if (written) onOpen(paths);
        setShown(null);
      });
    }, 250);
    return () => { clearInterval(t); };
  }, [path, live, waiting, busy, text, before, paths, kind, read, onOpen]);

  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const follow = useRef(true);
  const visible = !!path && !hidden;
  useEffect(() => {
    if (!visible || !path || !host.current) return;
    follow.current = true;
    const v = new EditorView({ parent: host.current, state: liveState(path, "") });
    view.current = v;
    const stop = () => { follow.current = false; }; // you scroll: it stays where you are
    v.scrollDOM.addEventListener("wheel", stop, { passive: true });
    v.scrollDOM.addEventListener("pointerdown", stop);
    return () => { view.current = null; v.destroy(); };
  }, [visible, path]);
  const writing = live !== null;
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    // Only what changed is replaced, so colours and scrolling stay calm.
    const old = v.state.doc.toString();
    let a = 0;
    while (a < old.length && a < text.length && old[a] === text[a]) a++;
    let b = 0;
    while (b < old.length - a && b < text.length - a && old[old.length - 1 - b] === text[text.length - 1 - b]) b++;
    const end = Math.min(to, text.length);
    v.dispatch({
      changes: { from: a, to: old.length - b, insert: text.slice(a, text.length - b) },
      effects: [setWritten.of({ from, to: end, caret: writing }), ...(follow.current ? [EditorView.scrollIntoView(end, { y: "nearest", yMargin: 60 })] : [])],
    });
  }, [text, from, to, visible, writing]);

  if (!visible || !shown || !path) return null;
  return (
    <section aria-label="The agent's code" className="absolute inset-0 z-[8] flex flex-col bg-bg">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-nv/50 bg-side px-3 text-xs">
        {writing && <span className="breathe size-2 shrink-0 rounded-full bg-nv" />}
        <FileIcon path={path} className="min-w-3" />
        <span className="truncate font-medium text-fg">{displayPath(path)}</span>
        <span role="status" className="shrink-0 text-muted">{writing ? (shown.kind === "edit" ? "The agent is editing" : "The agent is writing") : waiting ? "Waiting for you" : "Saving…"}</span>
        <span className="flex-1" />
        {waiting && (
          <>
            {onDirect && <button onClick={onDirect} title="The agent then writes files without asking. Rewind undoes a request." className="shrink-0 rounded px-2 py-1 text-muted hover:text-fg">Always write directly</button>}
            <button onClick={() => { onDecide(waiting, "rejected"); setShown(null); }} className="shrink-0 rounded-md border border-line px-2.5 py-1 hover:border-faint">Reject</button>
            <button onClick={() => onDecide(waiting, "accepted")} className="shrink-0 rounded-md bg-nv px-2.5 py-1 font-medium text-on-nv hover:bg-nv-hover">Accept</button>
            {pending.length > 1 && <button onClick={() => pending.forEach((x) => onDecide(x, "accepted"))} className="shrink-0 rounded-md border border-nv px-2.5 py-1 text-nv-text hover:bg-surface">Accept all {pending.length}</button>}
          </>
        )}
        <button onClick={() => setHidden(true)} aria-label="Hide the agent's code" title="Hide (it keeps working)" className="grid size-6 shrink-0 place-items-center rounded text-muted hover:text-fg"><Icon name="x" className="size-3.5" /></button>
      </div>
      <div ref={host} className="min-h-0 flex-1 overflow-hidden [&_.cm-editor]:h-full" />
    </section>
  );
}
