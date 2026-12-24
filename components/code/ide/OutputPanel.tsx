"use client";
import { useEffect, useRef, useState } from "react";
import TermLine from "../TermLine";
import { displayPath } from "@/lib/code/folders";
import type { RunState } from "./useRunner";

const WORD: Record<RunState["status"], string> = { setup: "Ready to run", running: "Running", input: "Waiting for you to type", done: "Finished", failed: "Stopped with an error", stopped: "Stopped" };
const button = "h-7 rounded-md border border-line px-2.5 hover:border-faint";

/** What a program printed, with a box to answer it when it asks for something. */
export default function OutputPanel({ run, onAgain, onStop, onSend, onAgree, onOpen, onExplain }: {
  run: RunState | null;
  onAgain: () => void;
  onStop: () => void;
  onSend: (line: string) => void;
  onAgree: (input: string, always: boolean) => void;
  onOpen: (path: string, line: number) => void;
  onExplain: ((text: string) => void) | null;
}) {
  const [line, setLine] = useState("");
  const [input, setInput] = useState("");
  const [always, setAlways] = useState(true);
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const answer = useRef<HTMLInputElement>(null);
  const status = run?.status;
  useEffect(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [run]);
  useEffect(() => {
    if (status === "input") answer.current?.focus();
  }, [status]);

  if (!run) return <div className="grid flex-1 place-items-center p-4 text-center text-muted">Press Run to start the open file. What it prints appears here.</div>;
  const live = status === "running" || status === "input";
  const errors = run.blocks.filter((b) => b.kind === "error").map((b) => b.text).join("");
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-code">
      <div className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-1 text-xs">
        <span className={`size-1.5 shrink-0 rounded-full ${live ? "breathe bg-nv" : status === "failed" ? "bg-danger" : status === "done" ? "bg-nv" : "bg-faint"}`} />
        <span className="truncate text-fg">{displayPath(run.path)}</span>
        <span role="status" className="min-w-0 flex-1 truncate text-faint">{run.busyWith || `${WORD[run.status]}${run.seconds !== null && !live ? ` in ${run.seconds.toFixed(run.seconds < 10 ? 1 : 0)} s` : ""}`}</span>
        {status === "failed" && errors && onExplain && <button onClick={() => onExplain(errors.slice(-3000))} className={button}>Explain</button>}
        {live ? <button onClick={onStop} className={`${button} text-danger`}>Stop</button> : status !== "setup" && <button onClick={onAgain} className={button}>Run again</button>}
      </div>
      <div ref={box} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }} className="min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap break-words px-3 py-2 font-mono text-[13px] leading-[19px]">
        {run.setup && (
          <form onSubmit={(e) => { e.preventDefault(); onAgree(run.setup!.input ? input : "", run.setup!.ask && always); }} className="max-w-xl space-y-3 whitespace-normal font-sans text-[13px]">
            {run.setup.ask && <p className="text-fg">{run.name} can&apos;t run inside a browser, so DevSpace can send this file to <b>{run.setup.service}</b>, a free public service that runs it. Don&apos;t send passwords or private code. To keep it on your computer, open a real folder instead.</p>}
            {run.setup.input && (
              <label className="block text-muted">This program reads input. Type it here, one value per line:
                <textarea autoFocus value={input} onChange={(e) => setInput(e.target.value)} rows={3} spellCheck={false} aria-label="Input for the program" className="mt-1 block w-full rounded-md border border-line bg-bg px-2 py-1 font-mono text-fg outline-none focus:border-nv" />
              </label>
            )}
            <div className="flex items-center gap-3">
              <button autoFocus={!run.setup.input} className="h-8 rounded-md bg-nv px-3 font-medium text-on-nv hover:bg-nv-hover">{run.setup.ask ? "Send and run" : "Run"}</button>
              {run.setup.ask && <label className="flex items-center gap-1.5 text-muted"><input type="checkbox" checked={always} onChange={(e) => setAlways(e.target.checked)} className="accent-nv" />Don&apos;t ask again</label>}
            </div>
          </form>
        )}
        {run.blocks.map((b, i) => b.kind === "image"
          // eslint-disable-next-line @next/next/no-img-element -- a chart the program drew
          ? <img key={i} src={b.text} alt="Drawn by the program" className="my-2 max-w-full rounded bg-white" />
          : <div key={i} className={b.kind === "error" ? "text-danger" : b.kind === "typed" ? "text-nv-text" : b.kind === "note" ? "text-faint" : "text-fg"}>{b.text.replace(/\n$/, "").split("\n").map((t, j) => <div key={j} className="min-h-[19px]"><TermLine spans={[{ text: t }]} root="/project" onOpen={onOpen} /></div>)}</div>)}
        {status === "done" && !run.blocks.length && <p className="text-faint">It finished without printing anything.</p>}
        {status === "input" && (
          <form onSubmit={(e) => { e.preventDefault(); const v = line; setLine(""); onSend(v); }} className="mt-1 flex items-center gap-2">
            <span className="text-nv-text">›</span>
            <input ref={answer} value={line} onChange={(e) => setLine(e.target.value)} aria-label="Answer the program" placeholder="Type your answer and press Enter" spellCheck={false} autoComplete="off" className="h-7 min-w-0 flex-1 rounded-md border border-nv bg-bg px-2 outline-none" />
          </form>
        )}
      </div>
    </div>
  );
}
