"use client";
import { useCallback, useEffect, useState } from "react";
import { Icon } from "@/components/Icons";
import { pointTitle, type PointInfo } from "@/lib/code/breakpoints";
import { readLaunch, type LaunchConfig, type VarContext } from "@/lib/code/launch";
import { readTasks, taskCommand, type TaskFile } from "@/lib/code/vscode-files";
import { parseTests, type TestCase } from "@/lib/code/testresults";
import type { LocalClient, LocalError } from "@/lib/local/client";
import { setUserString, useUserJson, useUserString, writeUser } from "@/lib/store";
import type { Point } from "@/local/debug";
import { askInput } from "./ask";
import type { Breakpoints, Debugger } from "./useDebugger";

type TaskItem = { name: string; command: string; source: "package.json" | "tasks.json" | ".vscode"; problem?: string };
const OS = /Win/.test(typeof navigator === "undefined" ? "" : navigator.platform) ? "windows" : /Linux/.test(typeof navigator === "undefined" ? "" : navigator.platform) ? "linux" : "osx";
export type TasksTab = "tasks" | "tests" | "debug";

const input = "h-7 min-w-0 rounded-md border border-line bg-bg px-2 font-mono text-xs outline-none focus:border-nv";
const small = "rounded-md border border-line px-2 py-1 hover:border-faint disabled:opacity-40";
const heading = "mb-1 text-xs text-faint";

/** Tasks, tests and the Node.js debugger. */
export default function TasksTests({ tab, onTab, client, root, folder, activeFile, breakpoints, dbg, onDebug, editPoint, onEditPoint, onPoint, onLaunchFile, context, onRunShell, onTasksFile, onOpen }: {
  tab: TasksTab;
  onTab: (t: TasksTab) => void;
  client: LocalClient;
  root: string;
  folder: string; // the folder's full path, to recognise its files in test output
  activeFile: string | null;
  breakpoints: Breakpoints;
  dbg: Debugger;
  onDebug: () => void; // saves, then starts the chosen program
  editPoint: string | null; // "path:line" of the breakpoint being edited
  onEditPoint: (key: string | null) => void;
  onPoint: (path: string, line: number, info: PointInfo | null) => void;
  onLaunchFile: () => void;
  context: VarContext; // what ${file} and the like stand for
  onRunShell: (cmd: string) => void;
  onTasksFile: () => void;
  onOpen: (path: string, line: number) => void;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col text-[13px]">
      <div role="tablist" className="flex gap-1 border-b border-line px-2 py-1.5 text-xs">
        {(["tasks", "tests", "debug"] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => onTab(t)} className={`rounded px-2 py-0.5 capitalize ${tab === t ? "bg-surface-2 text-fg" : "text-muted hover:text-fg"}`}>{t}</button>
        ))}
      </div>
      {tab === "tasks" && <Tasks client={client} root={root} context={context} onRunShell={onRunShell} onTasksFile={onTasksFile} />}
      {/* Kept while other tabs show, so a long test run isn't lost. */}
      <div className={tab === "tests" ? "contents" : "hidden"}><Tests client={client} root={root} folder={folder} onOpen={onOpen} /></div>
      {tab === "debug" && <Debug client={client} root={root} activeFile={activeFile} breakpoints={breakpoints} dbg={dbg} onDebug={onDebug} editPoint={editPoint} onEditPoint={onEditPoint} onPoint={onPoint} onLaunchFile={onLaunchFile} onOpen={onOpen} />}
    </div>
  );
}

function Tasks({ client, root, context, onRunShell, onTasksFile }: { client: LocalClient; root: string; context: VarContext; onRunShell: (cmd: string) => void; onTasksFile: () => void }) {
  const [vscode, setVscode] = useState<TaskFile | null>(null);
  const [note, setNote] = useState("");
  const start = (t: TaskItem) => {
    setNote("");
    try {
      const line = t.source === ".vscode" && vscode ? taskCommand(vscode, t.name, context, askInput) : t.command;
      if (line) onRunShell(line);
    } catch (e) { setNote((e as Error).message); }
  };
  const [tasks, setTasks] = useState<TaskItem[] | null>(null);
  const load = useCallback(async (): Promise<{ list: TaskItem[]; file: TaskFile | null; problem: string }> => {
    let problem = "";
    const read = async <T,>(path: string) => client.read(root, path).then((f) => JSON.parse(f.content ?? "null") as T, () => null);
    const file = await client.read(root, ".vscode/tasks.json").then((f) => readTasks(f.content ?? "", OS), (e: LocalError) => { if (e.code === "not_found") return null; throw e; }).catch((e: Error) => { problem = `tasks.json: ${e.message}`; return null; });
    const [pkg, own, project] = await Promise.all([
      read<{ scripts?: Record<string, string> }>("package.json"),
      read<{ tasks?: { label?: string; command?: string }[] }>(".devspace/tasks.json"),
      client.devProject(root).catch(() => null),
    ]);
    const run = `${project?.packageManager ?? "npm"} run`;
    const list = [
      ...Object.keys(pkg?.scripts ?? {}).map((name) => ({ name, command: `${run} ${name}`, source: "package.json" as const })),
      ...(file?.tasks ?? []).map((t) => ({ name: t.name, command: t.problem ?? (t.raw.type === "npm" ? `npm run ${String(t.raw.script)}` : [t.raw.command, ...(Array.isArray(t.raw.args) ? t.raw.args : [])].filter((x) => typeof x === "string").join(" ") || `after ${String(t.raw.dependsOn)}`), source: ".vscode" as const, problem: t.problem })),
      ...(own?.tasks ?? []).flatMap((t) => (t.label && t.command ? [{ name: t.label, command: t.command, source: "tasks.json" as const }] : [])),
    ];
    return { list, file, problem };
  }, [client, root]);
  const show = useCallback((r: { list: TaskItem[]; file: TaskFile | null; problem: string }) => { setTasks(r.list); setVscode(r.file); setNote(r.problem); }, []);
  useEffect(() => {
    let live = true;
    void load().then((r) => { if (live) show(r); });
    return () => { live = false; };
  }, [load, show]);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-2">
      <div className="mb-2 flex items-center justify-between px-1">
        <span className="text-xs text-faint">From this project</span>
        <button onClick={onTasksFile} title="Open .vscode/tasks.json" className="ml-auto mr-2 text-xs text-muted hover:text-fg">Edit tasks</button>
        <button onClick={() => void load().then(show)} aria-label="Refresh tasks" title="Refresh" className="text-muted hover:text-fg"><Icon name="retry" className="size-3.5" /></button>
      </div>
      {tasks?.length === 0 && <p className="px-1 text-xs text-faint">Scripts in package.json appear here. Add your own with Edit tasks.</p>}
      {note && <p role="alert" className="mb-2 px-1 text-xs text-danger">{note}</p>}
      <ul className="space-y-1">
        {tasks?.map((t) => (
          <li key={`${t.source}:${t.name}`} className="flex items-center justify-between gap-2 rounded-lg border border-line px-2.5 py-1.5">
            <div className="min-w-0">
              <p className="truncate font-medium text-fg">{t.name}</p>
              <p className="truncate font-mono text-[11px] text-faint">{t.command}</p>
            </div>
            <button onClick={() => start(t)} disabled={!!t.problem} aria-label={`Run ${t.name}`} className="disabled:opacity-40 shrink-0 rounded-md bg-nv px-2.5 py-0.5 text-xs font-medium text-on-nv hover:bg-nv-hover">Run</button>
          </li>
        ))}
      </ul>
    </div>
  );
}

type Run = { cases: TestCase[]; output: string; ok: boolean; seconds: number };

function Tests({ client, root, folder, onOpen }: { client: LocalClient; root: string; folder: string; onOpen: (path: string, line: number) => void }) {
  const command = useUserString(`code:test:${root}`) || "npm test";
  const [busy, setBusy] = useState(false);
  const [run, setRun] = useState<Run | null>(null);
  const [problem, setProblem] = useState("");
  const [output, setOutput] = useState(false);

  async function start() {
    setBusy(true);
    setProblem("");
    try {
      const r = await client.exec(root, command, { mode: "auto", timeoutMs: 300_000 });
      setRun({ cases: parseTests(r.output, folder), output: r.output, ok: r.proc.status === "done", seconds: r.durationMs / 1000 });
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const failed = run?.cases.filter((c) => !c.ok) ?? [];
  const passed = run?.cases.filter((c) => c.ok && !c.skipped).length ?? 0;
  const skipped = run?.cases.filter((c) => c.skipped).length ?? 0;
  const list = run ? [...failed, ...run.cases.filter((c) => c.ok)] : []; // failures first
  return (
    <div className="flex min-h-0 flex-1 flex-col p-2">
      <form onSubmit={(e) => { e.preventDefault(); if (!busy) void start(); }} className="mb-2 flex gap-1">
        <input value={command} onChange={(e) => setUserString(`code:test:${root}`, e.target.value)} aria-label="Test command" className={`${input} flex-1`} />
        <button disabled={busy} className="h-7 shrink-0 rounded-md bg-nv px-2.5 text-xs font-medium text-on-nv disabled:opacity-40">{busy ? "Running…" : "Run"}</button>
      </form>
      {problem && <p role="alert" className="px-1 text-xs text-danger">{problem}</p>}
      {!run && !problem && <p className="px-1 text-xs text-faint">{busy ? "Your tests are running." : "Run your tests to see each result here."}</p>}
      {run && (
        <>
          <div className="mb-1 flex items-center gap-2 px-1 text-xs">
            <span role="status" className={`min-w-0 flex-1 ${run.ok ? "text-nv-text" : "text-danger"}`}>
              {run.cases.length ? `${failed.length ? `${failed.length} failed, ` : ""}${passed} passed${skipped ? `, ${skipped} skipped` : ""}` : run.ok ? "Finished without errors" : "The command failed"} <span className="text-faint">in {run.seconds.toFixed(1)} s</span>
            </span>
            {run.cases.length > 0 && <button onClick={() => setOutput((v) => !v)} aria-pressed={output} className="text-muted hover:text-fg">{output ? "Results" : "Output"}</button>}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {output || !run.cases.length ? <pre className="whitespace-pre-wrap break-words px-1 font-mono text-[11px] text-muted">{run.output.slice(-20_000)}</pre> : (
              <ul>
                {list.map((c, i) => (
                  <li key={i}>
                    <button disabled={!c.at} onClick={() => c.at && onOpen(c.at.path, c.at.line)} title={c.at ? `Open ${c.at.path} at line ${c.at.line}` : c.name} className="flex w-full items-center gap-2 rounded px-1 py-0.5 text-left text-xs enabled:hover:bg-surface">
                      <Icon name={c.skipped ? "chevronRight" : c.ok ? "check" : "x"} className={`size-3.5 ${c.skipped ? "text-faint" : c.ok ? "text-nv-text" : "text-danger"}`} />
                      <span className={`truncate ${c.skipped ? "text-faint" : "text-fg"}`}>{c.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  );
}

const STATUS = { starting: "Starting", running: "Running", paused: "Stopped", stopped: "Finished" } as const;

const NONE: string[] = [];

function Debug({ client, root, activeFile, breakpoints, dbg, onDebug, editPoint, onEditPoint, onPoint, onLaunchFile, onOpen }: {
  client: LocalClient;
  root: string;
  activeFile: string | null;
  breakpoints: Breakpoints;
  dbg: Debugger;
  onDebug: () => void;
  editPoint: string | null;
  onEditPoint: (key: string | null) => void;
  onPoint: (path: string, line: number, info: PointInfo | null) => void;
  onLaunchFile: () => void;
  onOpen: (path: string, line: number) => void;
}) {
  const { state, on, evaluate } = dbg;
  const [expression, setExpression] = useState("");
  const watched = useUserJson<string[]>(`code:watch:${root}`, NONE);
  const setWatched = (list: string[]) => writeUser(`code:watch:${root}`, list);
  const [values, setValues] = useState<Record<string, { value: string; failed: boolean }>>({});
  const paused = state?.status === "paused";
  const frame = paused ? state.frames[0]?.callFrameId : undefined; // new at every stop
  useEffect(() => {
    if (!frame) return;
    let live = true;
    void Promise.all(watched.map((w) => evaluate(w).then((v) => [w, v] as const, (e: Error) => [w, { value: e.message, failed: true }] as const))).then((all) => { if (live) setValues(Object.fromEntries(all)); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `evaluate` is new on every render; the stop and the list decide
  }, [frame, watched]);

  const chosen = useUserString(`code:launch:${root}`) ?? "";
  const stopOnError = useUserString("code:stop-on-error") ?? "uncaught";
  const [configs, setConfigs] = useState<LaunchConfig[]>([]);
  const [broken, setBroken] = useState("");
  useEffect(() => {
    let live = true;
    const load = () => void client.read(root, ".vscode/launch.json").then((f) => {
      if (!live) return;
      try {
        setConfigs(readLaunch(f.content ?? ""));
        setBroken("");
      } catch (e) { setBroken(`launch.json: ${(e as Error).message}`); }
    }, (e: LocalError) => { if (live && e.code === "not_found") setConfigs([]); });
    load();
    const t = setInterval(load, 4000); // you may be editing it
    return () => { live = false; clearInterval(t); };
  }, [client, root]);
  const config = configs.find((c) => c.name === chosen);
  const points = Object.entries(breakpoints).flatMap(([path, list]) => list.map((point) => ({ path, point })));
  return (
    <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-2 text-xs">
      {!on ? (
        <div className="space-y-2">
          <button onClick={onDebug} disabled={!!config?.problem} title="F5" className="w-full truncate rounded-md bg-nv px-2 py-1.5 font-medium text-on-nv hover:bg-nv-hover disabled:opacity-40">{config ? config.name : `Debug ${activeFile ? activeFile.split("/").pop() : "the open file"}`}</button>
          <div className="flex gap-1">
            <select value={config ? chosen : ""} onChange={(e) => setUserString(`code:launch:${root}`, e.target.value || null)} aria-label="What to debug" className={`${input} flex-1 font-sans`}>
              <option value="">The open file</option>
              {configs.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
            </select>
            <button onClick={onLaunchFile} title="Open .vscode/launch.json" className={small}>{configs.length ? "Edit" : "Set up"}</button>
          </div>
          {(config?.problem || broken) && <p role="alert" className="text-danger">{config?.problem || broken}</p>}
          <label className="flex items-center gap-2 text-muted"><span className="shrink-0">Stop on</span>
            <select value={stopOnError} onChange={(e) => setUserString("code:stop-on-error", e.target.value)} title="Node treats errors in ES modules as handled: choose All errors to stop at those" className={`${input} flex-1 font-sans`}>
              <option value="uncaught">Uncaught errors</option><option value="all">All errors</option><option value="never">No errors</option>
            </select>
          </label>
          {!points.length && <p className="text-faint">Click beside a line number to add a breakpoint. Right-click there for conditions.</p>}
        </div>
      ) : (
        <div className="space-y-2">
          <p className={paused ? "text-nv-text" : "text-muted"}>{STATUS[state!.status]}{paused && state!.frames[0] ? ` at line ${state!.frames[0].line} of ${state!.frames[0].file}` : ""}</p>
          <div className="flex flex-wrap gap-1">
            {([["resume", "Continue", "F5"], ["stepOver", "Step over", "F10"], ["stepInto", "Step into", "F11"], ["stepOut", "Step out", "⇧F11"]] as const).map(([op, label, keys]) => <button key={op} onClick={() => void dbg.step(op)} disabled={!paused} title={`${label} (${keys})`} className={small}>{label}</button>)}
            <button onClick={() => void dbg.stop()} title="Stop (⇧F5)" className={`${small} text-danger`}>Stop</button>
          </div>
        </div>
      )}
      {state?.thrown && <p role="alert" className="break-words text-danger">{state.thrown}</p>}
      {state?.error && <p role="alert" className="text-danger">{state.error}</p>}
      {paused && state.vars.length > 0 && (
        <section>
          <h3 className={heading}>Variables</h3>
          <ul className="space-y-0.5 font-mono text-[11px]">
            {state.vars.map((v) => <li key={v.name} className="flex gap-2 px-1"><span className="shrink-0 text-nv-text">{v.name}</span><span className="truncate text-muted" title={v.value}>{v.value}</span></li>)}
          </ul>
        </section>
      )}
      <section>
        <h3 className={heading}>Watch</h3>
        <ul className="mb-1 space-y-0.5 font-mono text-[11px]">
          {watched.map((w) => {
            const v = paused ? values[w] : undefined;
            return (
              <li key={w} className="group flex items-center gap-2 px-1">
                <span className="shrink-0 text-nv-text">{w}</span>
                <span className={`min-w-0 flex-1 truncate ${v?.failed ? "text-danger" : "text-fg"}`} title={v?.value}>{v?.value ?? ""}</span>
                <button onClick={() => setWatched(watched.filter((x) => x !== w))} aria-label={`Stop watching ${w}`} className="text-faint opacity-0 hover:text-fg focus:opacity-100 group-hover:opacity-100"><Icon name="x" className="size-3" /></button>
              </li>
            );
          })}
        </ul>
        <form onSubmit={(e) => {
          e.preventDefault();
          const text = expression.trim();
          setExpression("");
          if (text && !watched.includes(text)) setWatched([...watched, text].slice(-50));
        }}>
          <input value={expression} onChange={(e) => setExpression(e.target.value)} placeholder="Add a value, e.g. items.length" aria-label="Expression" spellCheck={false} className={`${input} w-full`} />
        </form>
      </section>
      {paused && state.frames.length > 0 && (
        <section>
          <h3 className={heading}>Called from</h3>
          <ul>
            {state.frames.map((f) => {
              const mine = !f.file.startsWith("node:") && !f.file.startsWith("..");
              return <li key={f.callFrameId}><button disabled={!mine} onClick={() => onOpen(f.file, f.line)} className="flex w-full justify-between gap-2 rounded px-1 py-0.5 text-left enabled:hover:bg-surface disabled:opacity-50"><span className="truncate text-fg">{f.functionName}</span><span className="shrink-0 font-mono text-[11px] text-faint">{f.file.split("/").pop()}:{f.line}</span></button></li>;
            })}
          </ul>
        </section>
      )}
      {points.length > 0 && (
        <section>
          <h3 className={heading}>Breakpoints</h3>
          <ul>{points.map(({ path, point }) => <PointRow key={`${path}:${point.line}`} path={path} point={point} open={editPoint === `${path}:${point.line}`} onToggle={onEditPoint} onChange={(info) => onPoint(path, point.line, info)} onOpen={() => onOpen(path, point.line)} />)}</ul>
        </section>
      )}
      {!!state?.output.length && (
        <section>
          <h3 className={heading}>Output</h3>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md bg-code p-2 font-mono text-[11px] text-muted">{state.output.join("\n")}</pre>
        </section>
      )}
    </div>
  );
}

/** One breakpoint: on or off, and (opened) when it stops or what it prints. */
function PointRow({ path, point, open, onToggle, onChange, onOpen }: { path: string; point: Point; open: boolean; onToggle: (key: string | null) => void; onChange: (info: PointInfo | null) => void; onOpen: () => void }) {
  const { line, ...info } = point;
  const special = !!(info.condition || info.log || info.hits);
  const field = (label: string, key: "condition" | "log", placeholder: string) => (
    <label className="block text-faint">{label}
      <input autoFocus={key === "condition"} defaultValue={info[key] ?? ""} onBlur={(e) => { if (e.target.value.trim() !== (info[key] ?? "")) onChange({ ...info, [key]: e.target.value }); }} onKeyDown={(e) => { if (e.key === "Enter") { e.currentTarget.blur(); onToggle(null); } }} placeholder={placeholder} spellCheck={false} className={`${input} mt-0.5 w-full`} />
    </label>
  );
  return (
    <li className="rounded">
      <div className="group flex items-center gap-2 px-1 py-0.5 hover:bg-surface">
        <input type="checkbox" className="accent-nv" checked={!info.off} onChange={(e) => onChange({ ...info, off: !e.target.checked })} aria-label={`Use the breakpoint at ${path}:${line}`} />
        <button onClick={onOpen} title={pointTitle(info)} className="flex min-w-0 flex-1 items-center gap-2 text-left"><span className={`truncate ${info.off ? "text-faint" : "text-fg"}`}>{path.split("/").pop()}</span><span className="font-mono text-[11px] text-faint">{line}</span>{special && <span className="min-w-0 truncate text-faint">{info.log ? "prints" : "conditional"}</span>}</button>
        <button onClick={() => onToggle(open ? null : `${path}:${line}`)} aria-expanded={open} aria-label={`Edit the breakpoint at ${path}:${line}`} title="Condition, message" className="text-faint hover:text-fg"><Icon name="pencil" className="size-3" /></button>
        <button onClick={() => onChange(null)} aria-label={`Remove the breakpoint at ${path}:${line}`} title="Remove" className="text-faint hover:text-fg"><Icon name="x" className="size-3" /></button>
      </div>
      {open && (
        <div className="space-y-1.5 px-1 pb-2 pt-1">
          {field("Only when", "condition", "e.g. count > 5")}
          {field("Print this instead of stopping", "log", "e.g. total is {total}")}
          <label className="flex items-center gap-2 text-faint">Start at time
            <input type="number" min={1} value={info.hits ?? 1} onChange={(e) => onChange({ ...info, hits: Math.floor(Number(e.target.value)) })} className={`${input} w-16`} />
          </label>
        </div>
      )}
    </li>
  );
}
