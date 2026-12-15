"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "@/components/Icons";
import { Screen, type Span } from "@/lib/ansi";
import type { LocalClient, ProcInfo, SessionInfo } from "@/lib/local/client";

const COLOR: Record<string, string> = {
  faint: "text-faint", red: "text-red-500", green: "text-nv-text", yellow: "text-yellow-500", blue: "text-blue-500", magenta: "text-fuchsia-500", cyan: "text-cyan-500", fg: "text-fg",
};
const STATUS: Record<ProcInfo["status"], string> = { running: "Running", done: "Completed", failed: "Failed", killed: "Stopped", timeout: "Timed out" };

type Props = {
  client: LocalClient;
  root: string;
  folders?: { rootId: string; name: string }[];
  pendingCommand?: { cmd: string; seq: number } | null;
  onExplainFailure?: (command: string, exitCode: number | null, output: string) => void;
};

type TaggedSession = SessionInfo & { rootId: string; folderName?: string };

/** A real terminal in the folder, through the local service. Each tab is a session; the agent's commands show in its own tab. */
export default function LocalTerminal({ client, root, folders, pendingCommand, onExplainFailure }: Props) {
  const allFolders = folders && folders.length > 0 ? folders : [{ rootId: root, name: "" }];
  const multi = allFolders.length > 1;
  const [sessions, setSessions] = useState<TaggedSession[]>([]);
  const [pty, setPty] = useState(false);
  const [active, setActive] = useState<string | null>(null);
  const [splitId, setSplitId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [showEnv, setShowEnv] = useState(false);
  const [pickFolder, setPickFolder] = useState(false);
  const lastCmdSeq = useRef(0);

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
      (e: Error) => { if (live) setError(e.message); },
    );
    const t = setInterval(() => void refresh(), 3000);
    return () => { live = false; clearInterval(t); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, root, loadAll, refresh]);

  useEffect(() => {
    if (!pendingCommand || pendingCommand.seq === lastCmdSeq.current) return;
    const target = sessions.find((s) => s.id === active && s.kind === "user") ?? sessions.find((s) => s.kind === "user");
    if (!target) return;
    lastCmdSeq.current = pendingCommand.seq;
    void client.sendInput(target.id, `${pendingCommand.cmd}\n`).catch((e: Error) => setError(e.message));
  }, [pendingCommand, sessions, active, client]);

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
      {error && <p className="px-3 py-1 font-sans text-xs text-red-500">{error}</p>}
      {showEnv && <EnvPanel client={client} root={currentRoot} />}
      <div className="flex min-h-0 flex-1">
        {current ? <Session key={current.id} client={client} root={currentRoot} session={current} onExplainFailure={onExplainFailure} /> : <div className="flex-1" />}
        {splitSession && (
          <div className="flex min-h-0 flex-1 border-l border-line">
            <Session key={splitSession.id} client={client} root={splitSession.rootId} session={splitSession} onExplainFailure={onExplainFailure} />
          </div>
        )}
      </div>
    </div>
  );
}

function Session({ client, root, session, onExplainFailure }: { client: LocalClient; root: string; session: SessionInfo; onExplainFailure?: (command: string, exitCode: number | null, output: string) => void }) {
  const screen = useRef<Screen | null>(null);
  const [lines, setLines] = useState<Span[][]>([[]]);
  const [info, setInfo] = useState<SessionInfo>(session);
  const [last, setLast] = useState<ProcInfo | null>(null);
  const [value, setValue] = useState("");
  const [problem, setProblem] = useState("");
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
        term.write(`\x1b[90m${e.proc.cwd ? e.proc.cwd + " " : ""}$\x1b[0m \x1b[1m${e.proc.command}\x1b[0m\n`);
        setInfo((i) => ({ ...i, running: e.proc }));
      } else {
        setInfo((i) => ({ ...i, running: null, cwd: e.cwd }));
        setLast(e.proc);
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
    <div className="flex min-h-0 flex-1 flex-col" onClick={() => !window.getSelection()?.toString() && input.current?.focus()}>
      <div ref={box} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }} className="min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap break-all px-3 py-2 leading-[19px]">
        {lines.map((line, i) => <div key={i} className="min-h-[19px]">{line.map((s: Span, j) => <span key={j} className={`${s.color ? COLOR[s.color] : ""} ${s.bold ? "font-semibold" : ""}`}>{s.text}</span>)}</div>)}
        {isAgent && lines.length <= 1 && <p className="font-sans text-xs text-faint">Commands the agent runs appear here.</p>}
      </div>
      {problem && <p className="px-3 font-sans text-xs text-red-500">{problem}</p>}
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
            <button onClick={() => void client.sendSignal(session.id, "SIGINT").catch(() => {})} title="Ctrl+C" className="rounded border border-line px-1.5 py-0.5 hover:border-nv">Ctrl+C</button>
            <button onClick={() => void client.sendSignal(session.id, "SIGKILL").catch(() => {})} className="rounded border border-line px-1.5 py-0.5 text-red-500 hover:border-red-500">Kill</button>
          </span>
        ) : last && (
          <span className={`flex shrink-0 items-center gap-1.5 font-sans text-xs ${last.status === "done" ? "text-nv-text" : "text-red-500"}`}>
            <span>{STATUS[last.status]}{last.code !== null ? ` · exit ${last.code}` : ""}{last.endedAt ? ` · ${((last.endedAt - last.startedAt) / 1000).toFixed(1)} s` : ""}</span>
            {last.status === "failed" && onExplainFailure && (
              <button
                onClick={() => onExplainFailure(last.command, last.code, lines.slice(-30).map((l) => l.map((s) => s.text).join("")).join("\n"))}
                className="rounded border border-line px-1.5 py-0.5 text-[11px] text-fg hover:border-nv"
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
        <button disabled={!name.trim()} className="rounded-md bg-nv px-2 text-black disabled:opacity-40">Set</button>
      </form>
      {problem && <p className="text-red-500">{problem}</p>}
    </div>
  );
}
