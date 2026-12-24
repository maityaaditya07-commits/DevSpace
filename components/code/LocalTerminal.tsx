"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { findMatches } from "@/lib/code/text";
import { Icon } from "@/components/Icons";
import TermLine from "./TermLine";
import { Screen, type Span } from "@/lib/ansi";
import type { LocalClient, LocalError, ProcInfo, SessionInfo } from "@/lib/local/client";

const STATUS: Record<ProcInfo["status"], string> = { running: "Running", done: "Completed", failed: "Failed", killed: "Stopped", timeout: "Timed out" };

type Mark = { line: Span[]; proc: ProcInfo };

type Props = {
  client: LocalClient;
  root: string;
  path: string; // the folder on disk, to recognise its files in the output
  folders?: { rootId: string; name: string }[];
  onOpen?: (path: string, line: number) => void;
  pendingCommand?: { cmd: string; seq: number } | null;
  onExplainFailure?: (command: string, exitCode: number | null, output: string) => void;
};

let handledCommand = 0; // each requested command runs once, also when the IDE is left and opened again

type TaggedSession = SessionInfo & { rootId: string; folderName?: string };

/** A real terminal in the folder, through the local service. Each tab is a session; the agent's commands show in its own tab. */
export default function LocalTerminal({ client, root, path, folders, pendingCommand, onOpen, onExplainFailure }: Props) {
  const allFolders = folders && folders.length > 0 ? folders : [{ rootId: root, name: "" }];
  const multi = allFolders.length > 1;
  const [sessions, setSessions] = useState<TaggedSession[]>([]);
  const [pty, setPty] = useState(false);
  const [active, setActive] = useState<string | null>(null);
  const [splitId, setSplitId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [showEnv, setShowEnv] = useState(false);
  const [pickFolder, setPickFolder] = useState(false);

  const folderKey = allFolders.map((f) => `${f.rootId}:${f.name}`).join("|");
  const loadAll = useCallback(async () => {
    const res = await Promise.all(
      allFolders.map((f) => client.sessions(f.rootId).then((r) => ({ f, r }))),
    );
    return {
      pty: res[0]?.r.pty ?? false,
      sessions: res.flatMap(({ f, r }) => r.sessions.map((s) => ({ ...s, rootId: f.rootId, folderName: multi ? f.name : undefined }))),
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, root, folderKey]);

  const refresh = useCallback(async () => {
    try {
      const r = await loadAll();
      setPty(r.pty);
      setSessions(r.sessions);
      setError("");
      return r.sessions;
    } catch (e) {
      setError((e as Error).message);
      return null;
    }
  }, [loadAll]);

  // Open a terminal on first show; pick up the agent's session when it appears.
  useEffect(() => {
    let live = true;
    loadAll().then(
      async (r) => {
        if (!live) return;
        let list = r.sessions;
        if (!list.some((s) => s.kind === "user")) {
          const created = await client.openSession(root);
          list = [...list, { ...created, rootId: root, folderName: multi ? allFolders[0]?.name : undefined }];
        }
        if (!live) return;
        setPty(r.pty);
        setSessions(list);
        setActive((a) => a ?? list.find((s) => s.kind === "user")?.id ?? null);
      },
    ).catch((e: Error) => { if (live) setError(e.message); }); // also when the service goes away while a terminal opens
    const t = setInterval(() => void refresh(), 3000);
    return () => { live = false; clearInterval(t); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, root, loadAll, refresh]);

  useEffect(() => {
    if (!pendingCommand || pendingCommand.seq <= handledCommand || !sessions.length) return;
    handledCommand = pendingCommand.seq;
    const { cmd } = pendingCommand;
    const free = sessions.filter((s) => s.kind === "user" && !s.running);
    const target = free.find((s) => s.id === active) ?? free[0];
    void (async () => {
      try {
        // Every terminal may be busy (a dev server, a watcher): the command then gets one of its own.
        const ran = target && (await client.runCommand(target.id, cmd).then(() => true, (e: LocalError) => { if (e.code === "busy") return false; throw e; }));
        if (ran) return setActive(target.id);
        const own = await client.openSession(root);
        setSessions((list) => [...list, { ...own, rootId: root }]);
        setActive(own.id);
        await client.runCommand(own.id, cmd);
      } catch (e) {
        setError((e as Error).message);
      }
    })();
  }, [pendingCommand, sessions, active, client, root]);

  async function add(targetRoot = root, folderName?: string) {
    setPickFolder(false);
    try {
      const s = await client.openSession(targetRoot);
      setSessions((list) => [...list, { ...s, rootId: targetRoot, folderName: multi ? folderName : undefined }]);
      setActive(s.id);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function close(id: string) {
    await client.closeSession(id).catch(() => {});
    const rest = sessions.filter((s) => s.id !== id);
    setSessions(rest);
    if (active === id) setActive(rest.find((s) => s.kind === "user")?.id ?? rest[0]?.id ?? null);
    if (splitId === id) setSplitId(null);
  }

  async function toggleSplit() {
    if (splitId) { setSplitId(null); return; }
    const other = sessions.find((s) => s.id !== active);
    if (other) { setSplitId(other.id); return; }
    try {
      const s = await client.openSession(currentRoot);
      setSessions((list) => [...list, { ...s, rootId: currentRoot, folderName: multi ? allFolders.find((f) => f.rootId === currentRoot)?.name : undefined }]);
      setSplitId(s.id);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const current = sessions.find((s) => s.id === active);
  const splitSession = splitId && splitId !== active ? sessions.find((s) => s.id === splitId) : null;
  const currentRoot = current?.rootId ?? root;
  return (
    <div className="flex h-full min-h-0 flex-col bg-code font-mono text-[13px]">
      <div className="relative flex items-center gap-1 border-b border-line px-2 py-1 font-sans text-xs">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {sessions.map((s) => (
            <span key={s.id} className={`group flex shrink-0 items-center rounded-md ${s.id === active ? "bg-surface-2 text-fg" : "text-muted hover:text-fg"}`}>
              <button onClick={() => setActive(s.id)} className="flex items-center gap-1.5 px-2 py-1">
                {s.running && <span className="breathe size-1.5 rounded-full bg-nv" />}
                {s.name}
                {s.folderName && <span className="text-[11px] text-faint">({s.folderName})</span>}
              </button>
              {s.kind === "user" && <button onClick={() => void close(s.id)} aria-label={`Close ${s.name}`} className="pr-1.5 text-faint opacity-0 hover:text-fg group-hover:opacity-100"><Icon name="x" className="size-3" /></button>}
            </span>
          ))}
          <button
            onClick={() => (multi ? setPickFolder((v) => !v) : void add(root))}
            aria-label="New terminal"
            title="New terminal"
            className="grid size-6 shrink-0 place-items-center rounded text-muted hover:text-fg"
          >
            <Icon name="plus" className="size-3.5" />
          </button>
        </div>
        {pickFolder && multi && (
          <div className="popover absolute left-2 top-full z-20 mt-1 min-w-44 rounded-md border border-line bg-surface py-1 shadow-lg">
            <p className="px-2.5 py-1 text-[11px] font-medium text-faint">Start terminal in…</p>
            {allFolders.map((f) => (
              <button
                key={f.rootId}
                onClick={() => void add(f.rootId, f.name)}
                className="flex w-full items-center gap-2 px-2.5 py-1 text-left text-xs text-fg hover:bg-surface-2"
              >
                <Icon name="folder" className="size-3.5 text-faint" />
                <span className="truncate">{f.name}</span>
              </button>
            ))}
          </div>
        )}
        <span className="shrink-0 text-faint" title={pty ? "Real PTY: interactive programs and colours work" : "No PTY available (needs python3): output and prompts work line by line"}>{pty ? "PTY" : "pipes"}</span>
        <button onClick={() => void toggleSplit()} aria-pressed={!!splitSession} title="Split terminal" className={`shrink-0 rounded px-1.5 py-0.5 ${splitSession ? "bg-surface-2 text-fg" : "text-muted hover:text-fg"}`}>Split</button>
        <button onClick={() => setShowEnv((v) => !v)} aria-pressed={showEnv} className={`shrink-0 rounded px-1.5 py-0.5 ${showEnv ? "bg-surface-2 text-fg" : "text-muted hover:text-fg"}`}>Env</button>
      </div>
      {error && <p className="px-3 py-1 font-sans text-xs text-danger">{error}</p>}
      {showEnv && <EnvPanel client={client} root={currentRoot} />}
      <div className="flex min-h-0 flex-1">
        {current ? <Session key={current.id} client={client} root={currentRoot} session={current} path={path} onOpen={currentRoot === root ? onOpen : undefined} onExplainFailure={onExplainFailure} /> : <div className="flex-1" />}
        {splitSession && (
          <div className="flex min-h-0 flex-1 border-l border-line">
            <Session key={splitSession.id} client={client} root={splitSession.rootId} session={splitSession} path={path} onOpen={splitSession.rootId === root ? onOpen : undefined} onExplainFailure={onExplainFailure} />
          </div>
        )}
      </div>
    </div>
  );
}

function Session({ client, root, session, path, onOpen, onExplainFailure }: { client: LocalClient; root: string; session: SessionInfo; path: string; onOpen?: (path: string, line: number) => void; onExplainFailure?: (command: string, exitCode: number | null, output: string) => void }) {
  const screen = useRef<Screen | null>(null);
  const [lines, setLines] = useState<Span[][]>([[]]);
  const [info, setInfo] = useState<SessionInfo>(session);
  const [last, setLast] = useState<ProcInfo | null>(null);
  const [value, setValue] = useState("");
  const [problem, setProblem] = useState("");
  const [marks, setMarks] = useState<Mark[]>([]); // the line each command was typed on, and how it ended
  const [find, setFind] = useState<string | null>(null); // the find bar's text; null: closed
  const [at, setAt] = useState(0);
  const history = useRef<string[]>([]);
  const cursor = useRef(-1);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const stick = useRef(true);
  const running = info.running;
  const isAgent = session.kind === "agent";

  // Output and process events, replayed from the start of the service's buffer.
  useEffect(() => {
    const ctrl = new AbortController();
    let frame = 0;
    const term = (screen.current = new Screen());
    const paint = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; setLines(term.lines.slice()); }); };
    void client.terminal(session.id, (e) => {
      if (e.type === "output") term.write(e.data);
      else if (e.type === "start") {
        term.write(`\x1b[90m${e.proc.cwd ? e.proc.cwd + " " : ""}$\x1b[0m \x1b[1m${e.proc.command}\x1b[0m`);
        const line = term.lines[term.lines.length - 1];
        term.write("\n");
        setMarks((m) => [...m.filter((x) => x.proc.id !== e.proc.id), { line, proc: e.proc }].slice(-500));
        setInfo((i) => ({ ...i, running: e.proc }));
      } else {
        setInfo((i) => ({ ...i, running: null, cwd: e.cwd }));
        setLast(e.proc);
        setMarks((m) => m.map((x) => (x.proc.id === e.proc.id ? { ...x, proc: e.proc } : x)));
        if (e.proc.status !== "done") term.write(`\x1b[${e.proc.status === "failed" ? "31" : "33"}m[${STATUS[e.proc.status]}${e.proc.code !== null ? `, exit ${e.proc.code}` : e.proc.signal ? `, ${e.proc.signal}` : ""}]\x1b[0m\n`);
      }
      paint();
    }, (s) => { if (s) setInfo(s); }, ctrl.signal);
    client.history(root).then((h) => { history.current = h.map((x) => x.command); }, () => {});
    return () => { ctrl.abort(); cancelAnimationFrame(frame); };
  }, [client, root, session.id]);

  useEffect(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });

  // Tell the service how wide the terminal is, so tools wrap and draw progress bars to fit.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const ro = new ResizeObserver(() => {
      clearTimeout(t);
      t = setTimeout(() => void client.resize(session.id, Math.floor(el.clientWidth / 7.8), Math.floor(el.clientHeight / 19)).catch(() => {}), 200);
    });
    ro.observe(el);
    return () => { ro.disconnect(); clearTimeout(t); };
  }, [client, session.id]);

  const byLine = useMemo(() => new Map(marks.map((m) => [m.line, m])), [marks]);
  const textOf = (l: Span[]) => l.map((x) => x.text).join("");
  const hits = useMemo(() => (find ? findMatches(lines.map((l) => l.map((x) => x.text).join("")).join("\n"), { text: find }, 2000).matches : []), [find, lines]);
  const now = hits.length ? ((at % hits.length) + hits.length) % hits.length : -1;
  // Matches are painted by the browser over the text, so coloured output and links stay as they are.
  useEffect(() => {
    const el = box.current;
    const marksOf = typeof CSS !== "undefined" && "highlights" in CSS ? CSS.highlights : null;
    if (!el || !hits.length) return;
    const starts: number[] = [];
    let n = 0;
    for (const l of lines) { starts.push(n); n += l.reduce((k, x) => k + x.text.length, 0) + 1; }
    const range = (m: { from: number; to: number }) => {
      let row = starts.length - 1;
      while (row > 0 && starts[row] > m.from) row--;
      const rowEl = el.querySelector(`[data-row="${row}"]`);
      if (!rowEl) return null;
      const out = new Range();
      let left = m.from - starts[row];
      let size = m.to - m.from;
      const walk = document.createTreeWalker(rowEl, NodeFilter.SHOW_TEXT);
      for (let t = walk.nextNode(); t; t = walk.nextNode()) {
        const len = t.textContent!.length;
        if (left > len || (left === len && size)) { left -= len; continue; }
        if (left >= 0) { out.setStart(t, left); left = -1; size += out.startOffset; }
        if (size <= len) { out.setEnd(t, size); return out; }
        size -= len;
      }
      return null;
    };
    const current = range(hits[now]);
    marksOf?.set("term-find", new Highlight(...hits.slice(0, 500).map(range).filter((x): x is Range => !!x)));
    if (current) {
      marksOf?.set("term-find-now", new Highlight(current));
      stick.current = false;
      (current.startContainer.parentElement as HTMLElement | null)?.scrollIntoView({ block: "nearest" });
    }
    return () => { marksOf?.delete("term-find"); marksOf?.delete("term-find-now"); };
  }, [hits, now, lines]);

  const outputOf = (m: Mark) => {
    const from = lines.indexOf(m.line);
    if (from < 0) return "";
    let to = from + 1;
    while (to < lines.length && !byLine.has(lines[to])) to++;
    return lines.slice(from + 1, to).map(textOf).join("\n").trimEnd();
  };
  /** Scrolls to the command before or after the top of the view. */
  const jump = (step: 1 | -1) => {
    const el = box.current;
    if (!el) return;
    const tops = [...el.querySelectorAll<HTMLElement>("[data-command]")].map((x) => x.offsetTop - el.offsetTop);
    const to = step === 1 ? tops.find((t) => t > el.scrollTop + 4) : tops.findLast((t) => t < el.scrollTop - 4);
    if (step === 1 && to === undefined) { stick.current = true; el.scrollTop = el.scrollHeight; return; }
    stick.current = false;
    el.scrollTop = to ?? 0;
  };

  async function submit() {
    const text = value;
    setValue("");
    setProblem("");
    try {
      if (running) await client.sendInput(session.id, text + "\n"); // answer a prompt
      else if (text.trim() === "clear") { screen.current?.clear(); setLines([[]]); }
      else if (text.trim()) {
        history.current = [...history.current.filter((h) => h !== text), text].slice(-500);
        cursor.current = -1;
        await client.runCommand(session.id, text);
      }
    } catch (e) {
      setProblem((e as Error).message);
    }
  }

  function key(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "l" && e.ctrlKey) { e.preventDefault(); screen.current?.clear(); return setLines([[]]); }
    if (e.key === "Enter") { e.preventDefault(); void submit(); }
    else if (e.key === "c" && e.ctrlKey && !window.getSelection()?.toString()) { e.preventDefault(); if (running) void client.sendSignal(session.id, "SIGINT").catch(() => {}); else setValue(""); }
    else if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !running) {
      e.preventDefault();
      const h = history.current;
      if (!h.length) return;
      const next = e.key === "ArrowUp" ? (cursor.current < 0 ? h.length - 1 : Math.max(0, cursor.current - 1)) : cursor.current < 0 ? -1 : cursor.current + 1;
      cursor.current = next >= h.length ? -1 : next;
      setValue(cursor.current < 0 ? "" : h[cursor.current]);
    }
  }

  return (
    <div
      data-terminal
      onKeyDown={(e) => {
        const mod = e.metaKey || e.ctrlKey;
        if (mod && e.key.toLowerCase() === "f") { e.preventDefault(); setFind((f) => f ?? ""); }
        else if (mod && (e.key === "ArrowUp" || e.key === "ArrowDown")) { e.preventDefault(); jump(e.key === "ArrowUp" ? -1 : 1); }
      }}
      className="relative flex min-h-0 flex-1 flex-col"
      onClick={() => find === null && !window.getSelection()?.toString() && input.current?.focus()}>
      <div ref={box} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }} className="min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap break-all px-3 py-2 leading-[19px]">
        {lines.map((line, i) => {
          const m = byLine.get(line);
          if (!m) return <div key={i} data-row={i} className="min-h-[19px]"><TermLine spans={line} root={path} onOpen={onOpen} /></div>;
          const { status, code } = m.proc;
          return (
            <div key={i} data-row={i} data-command className="group relative min-h-[19px]">
              <span title={`${STATUS[status]}${code !== null ? `, exit ${code}` : ""}`} className={`absolute -left-2.5 top-[6px] size-[7px] rounded-full ${status === "running" ? "breathe bg-nv" : status === "done" ? "bg-nv" : "bg-danger"}`} />
              <TermLine spans={line} root={path} onOpen={onOpen} />
              <span className="absolute right-0 top-0 hidden gap-2 bg-code pl-2 font-sans text-[11px] text-muted group-hover:flex">
                <button onClick={(e) => { e.stopPropagation(); void navigator.clipboard.writeText(outputOf(m)).catch(() => {}); }} className="hover:text-fg">Copy output</button>
                {!isAgent && !running && <button onClick={(e) => { e.stopPropagation(); void client.runCommand(session.id, m.proc.command).catch((x: Error) => setProblem(x.message)); }} className="hover:text-fg">Run again</button>}
              </span>
            </div>
          );
        })}
        {isAgent && lines.length <= 1 && <p className="font-sans text-xs text-faint">Commands the agent runs appear here.</p>}
      </div>
      {find !== null && (
        <div role="search" className="absolute right-3 top-1 z-10 flex items-center gap-1 rounded-md border border-line bg-surface px-1.5 py-1 font-sans text-xs shadow-lg">
          <input
            autoFocus
            value={find}
            onChange={(e) => { setFind(e.target.value); setAt(-1); }}
            onKeyDown={(e) => {
              if (e.key === "Escape") { e.preventDefault(); setFind(null); input.current?.focus(); }
              if (e.key === "Enter") { e.preventDefault(); setAt((n) => n + (e.shiftKey ? 1 : -1)); }
            }}
            placeholder="Find in terminal"
            aria-label="Find in terminal"
            spellCheck={false}
            className="h-6 w-40 bg-transparent px-1 outline-none placeholder:text-faint"
          />
          <span className="min-w-14 text-right text-faint">{!find ? "" : hits.length ? `${now + 1} of ${hits.length}` : "No results"}</span>
          <button onClick={() => setAt((n) => n - 1)} disabled={!hits.length} aria-label="Previous match" title="Previous (Enter)" className="grid size-6 place-items-center rounded text-muted hover:text-fg disabled:opacity-40"><Icon name="arrowUp" className="size-3.5" /></button>
          <button onClick={() => setAt((n) => n + 1)} disabled={!hits.length} aria-label="Next match" title="Next (Shift+Enter)" className="grid size-6 place-items-center rounded text-muted hover:text-fg disabled:opacity-40"><Icon name="arrowUp" className="size-3.5 rotate-180" /></button>
          <button onClick={() => { setFind(null); input.current?.focus(); }} aria-label="Close find" className="grid size-6 place-items-center rounded text-muted hover:text-fg"><Icon name="x" className="size-3.5" /></button>
        </div>
      )}
      {problem && <p className="px-3 font-sans text-xs text-danger">{problem}</p>}
      <div className="flex items-center gap-2 border-t border-line px-3 py-1.5">
        <span className="max-w-[40%] shrink-0 truncate text-faint" title={info.cwd || "."}>{running ? ">" : `${info.cwd || "."} $`}</span>
        <input
          ref={input}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={key}
          disabled={isAgent}
          aria-label={running ? "Input for the running program" : "Command"}
          placeholder={isAgent ? "The agent's commands (read only)" : running ? "Type input for the program, Enter to send" : "Type a command"}
          spellCheck={false}
          autoComplete="off"
          className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-faint disabled:opacity-60"
        />
        {running ? (
          <span className="flex shrink-0 gap-1 font-sans text-xs">
            <button onClick={() => void client.sendSignal(session.id, "SIGINT").catch(() => {})} title="Ctrl+C" className="rounded border border-line px-1.5 py-0.5 hover:border-faint">Ctrl+C</button>
            <button onClick={() => void client.sendSignal(session.id, "SIGKILL").catch(() => {})} className="rounded border border-line px-1.5 py-0.5 text-danger hover:border-danger">Kill</button>
          </span>
        ) : last && (
          <span className={`flex shrink-0 items-center gap-1.5 font-sans text-xs ${last.status === "done" ? "text-nv-text" : "text-danger"}`}>
            <span>{STATUS[last.status]}{last.code !== null ? ` · exit ${last.code}` : ""}{last.endedAt ? ` · ${((last.endedAt - last.startedAt) / 1000).toFixed(1)} s` : ""}</span>
            {last.status === "failed" && onExplainFailure && (
              <button
                onClick={() => onExplainFailure(last.command, last.code, lines.slice(-30).map((l) => l.map((s) => s.text).join("")).join("\n"))}
                className="rounded border border-line px-1.5 py-0.5 text-[11px] text-fg hover:border-faint"
              >
                Explain
              </button>
            )}
          </span>
        )}
      </div>
    </div>
  );
}

/** Variables for this folder's commands. Values stay in the local service; DevSpace and the agent only see names. */
function EnvPanel({ client, root }: { client: LocalClient; root: string }) {
  const [names, setNames] = useState<string[] | null>(null);
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [problem, setProblem] = useState("");
  useEffect(() => {
    let live = true;
    client.envNames(root).then((n) => { if (live) setNames(n); }, (e: Error) => { if (live) setProblem(e.message); });
    return () => { live = false; };
  }, [client, root]);
  const save = async (set: Record<string, string>, unset: string[] = []) => {
    try {
      setNames(await client.setEnv(root, set, unset));
      setName("");
      setValue("");
      setProblem("");
    } catch (e) {
      setProblem((e as Error).message);
    }
  };
  return (
    <div className="space-y-2 border-b border-line px-3 py-2 font-sans text-xs">
      <p className="text-muted">Environment variables for commands in this folder. Values are kept by the local service and hidden from the agent&apos;s view of command output.</p>
      <div className="flex flex-wrap gap-1.5">
        {names?.map((n) => (
          <span key={n} className="flex items-center gap-1 rounded-md border border-line px-2 py-0.5 font-mono">
            {n}
            <button onClick={() => void save({}, [n])} aria-label={`Remove ${n}`} className="text-faint hover:text-fg"><Icon name="x" className="size-3" /></button>
          </span>
        ))}
        {names?.length === 0 && <span className="text-faint">None set.</span>}
      </div>
      <form onSubmit={(e) => { e.preventDefault(); if (name.trim()) void save({ [name.trim()]: value }); }} className="flex gap-1.5">
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="NAME" aria-label="Variable name" className="h-7 w-32 rounded-md border border-line bg-bg px-2 font-mono outline-none focus:border-nv" />
        <input value={value} onChange={(e) => setValue(e.target.value)} type="password" placeholder="value" aria-label="Variable value" className="h-7 min-w-0 flex-1 rounded-md border border-line bg-bg px-2 font-mono outline-none focus:border-nv" />
        <button disabled={!name.trim()} className="rounded-md bg-nv px-2 text-on-nv disabled:opacity-40">Set</button>
      </form>
      {problem && <p className="text-danger">{problem}</p>}
    </div>
  );
}
