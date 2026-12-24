import { useEffect, useRef, useState } from "react";
import TermLine from "./TermLine";

export type TermLine = { kind: "in" | "out"; text: string };
type Props = { lines: TermLine[]; cwd: string; onRun: (command: string) => Promise<void>; busy: boolean; onOpen?: (path: string, line: number) => void };

/** A small terminal for the browser shell: history with arrow keys, output scrollback. */
export default function Terminal({ lines, cwd, onRun, busy, onOpen }: Props) {
  const [value, setValue] = useState("");
  const [past, setPast] = useState<string[]>([]);
  const [at, setAt] = useState(-1);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    end.current?.scrollIntoView();
  }, [lines]);

  async function submit() {
    const command = value.trim();
    if (!command || busy) return;
    setPast((p) => [command, ...p]);
    setAt(-1);
    setValue("");
    await onRun(command);
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-code font-mono text-[13px] leading-6" onClick={(e) => !window.getSelection()?.toString() && (e.currentTarget.querySelector("input") as HTMLInputElement | null)?.focus()}>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-2">
        {lines.length === 0 && <p className="text-faint">Browser shell. Type help to see what you can do.</p>}
        {lines.map((l, i) => (
          <pre key={i} className={`whitespace-pre-wrap break-words ${l.kind === "in" ? "text-fg" : "text-muted"}`}>
            {l.kind === "in" ? <span className="text-nv-text">$ </span> : null}
            {l.kind === "in" ? l.text : l.text.split("\n").map((t, j) => <div key={j} className="min-h-6"><TermLine spans={[{ text: t }]} root="/" onOpen={onOpen} /></div>)}
          </pre>
        ))}
        <div ref={end} />
      </div>
      <div className="flex items-center gap-2 border-t border-line px-4 py-2">
        <span className="text-nv-text">/{cwd}$</span>
        <input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          disabled={busy}
          aria-label="Terminal input"
          spellCheck={false}
          autoComplete="off"
          onKeyDown={(e) => {
            if (e.key === "Enter") void submit();
            if (e.key === "l" && e.ctrlKey) { e.preventDefault(); void onRun("clear"); }
            if (e.key === "c" && e.ctrlKey && !window.getSelection()?.toString()) setValue("");
            if (e.key === "ArrowUp") {
              e.preventDefault();
              const next = Math.min(at + 1, past.length - 1);
              if (past[next] !== undefined) { setAt(next); setValue(past[next]); }
            }
            if (e.key === "ArrowDown") {
              e.preventDefault();
              const next = at - 1;
              setAt(Math.max(next, -1));
              setValue(next >= 0 ? past[next] : "");
            }
          }}
          className="min-w-0 flex-1 bg-transparent outline-none"
        />
      </div>
    </div>
  );
}
