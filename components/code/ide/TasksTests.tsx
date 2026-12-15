"use client";
import { useCallback, useEffect, useState } from "react";
import { Icon } from "@/components/Icons";
import type { DebugSnapshot, LocalClient } from "@/lib/local/client";

type TaskItem = { name: string; command: string; source: "package.json" | "tasks.json" };
type TestCase = { name: string; ok: boolean };

/** Tasks, Test Explorer and Node.js Debugger view for the IDE. */
export default function TasksTests({ client, root, activeFile, onRunShell, onOpenLocation, onNote }: {
  client: LocalClient;
  root: string;
  activeFile: string | null;
  onRunShell: (cmd: string) => void;
  onOpenLocation: (path: string, line: number, col?: number) => void;
  onNote: (note: string) => void;
}) {
  const [tab, setTab] = useState<"tasks" | "tests" | "debug">("tasks");
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [testCmd, setTestCmd] = useState("npm test");
  const [testBusy, setTestBusy] = useState(false);
  const [testCases, setTestCases] = useState<TestCase[] | null>(null);
  const [testRaw, setTestRaw] = useState("");
  const [bpText, setBpText] = useState("");
  const [dbg, setDbg] = useState<DebugSnapshot | null>(null);

  const fetchTasks = useCallback(async (): Promise<TaskItem[]> => {
    const found: TaskItem[] = [];
    try {
      const pkg = await client.read(root, "package.json");
      if (pkg.content) {
        const parsed = JSON.parse(pkg.content) as { scripts?: Record<string, string> };
        for (const [k] of Object.entries(parsed.scripts ?? {})) {
          found.push({ name: k, command: `npm run ${k}`, source: "package.json" });
        }
      }
    } catch { /* no package.json */ }
    try {
      const tj = await client.read(root, ".devspace/tasks.json");
      if (tj.content) {
        const parsed = JSON.parse(tj.content) as { tasks?: { label: string; command: string }[] };
        for (const t of parsed.tasks ?? []) {
          if (t.label && t.command) found.push({ name: t.label, command: t.command, source: "tasks.json" });
        }
      }
    } catch { /* no tasks.json */ }
    return found;
  }, [client, root]);

  const loadTasks = useCallback(() => {
    void fetchTasks().then(setTasks);
  }, [fetchTasks]);

  useEffect(() => {
    let live = true;
    void fetchTasks().then((list) => { if (live) setTasks(list); });
    return () => { live = false; };
  }, [fetchTasks]);

  useEffect(() => {
    if (!dbg || dbg.status === "stopped") return;
    const t = setInterval(() => {
      void client.debugState(root, dbg.id).then(setDbg, () => {});
    }, 600);
    return () => clearInterval(t);
  }, [dbg, client, root]);

  async function runTests() {
    setTestBusy(true);
    try {
      const r = await client.exec(root, testCmd, { mode: "auto", timeoutMs: 60_000 });
      const out = r.output;
      setTestRaw(out);
      const parsed: TestCase[] = [];
      for (const line of out.split("\n")) {
        const m = /^\s*(✔|✓|ok \d+ -|PASS)\s+(.+)$/.exec(line);
        const f = /^\s*(✖|✕|✗|not ok \d+ -|FAIL)\s+(.+)$/.exec(line);
        if (m) parsed.push({ name: m[2].trim(), ok: true });
        else if (f) parsed.push({ name: f[2].trim(), ok: false });
      }
      setTestCases(parsed);
    } catch (e) {
      onNote((e as Error).message);
    } finally {
      setTestBusy(false);
    }
  }

  async function startDebug() {
    if (!activeFile || !/\.(js|mjs|cjs|ts|mts)$/i.test(activeFile)) {
      return onNote("Open a JavaScript/Node file to debug.");
    }
    const bps = bpText.split(",").map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0);
    try {
      const s = await client.debugStart(root, activeFile, bps);
      setDbg(s);
    } catch (e) {
      onNote((e as Error).message);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col text-[13px]">
      <div className="flex gap-1 border-b border-line px-2 py-1.5 text-xs">
        {(["tasks", "tests", "debug"] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)} className={`rounded px-2 py-0.5 capitalize ${tab === t ? "bg-surface-2 text-fg" : "text-muted hover:text-fg"}`}>{t}</button>
        ))}
      </div>

      {tab === "tasks" && (
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          <div className="mb-2 flex items-center justify-between px-1">
            <span className="text-xs text-faint">Project scripts &amp; tasks</span>
            <button onClick={() => void loadTasks()} aria-label="Refresh tasks" className="text-muted hover:text-fg"><Icon name="retry" className="size-3.5" /></button>
          </div>
          {tasks.length === 0 && <p className="px-1 text-xs text-faint">No scripts in package.json or .devspace/tasks.json.</p>}
          <ul className="space-y-1">
            {tasks.map((t) => (
              <li key={`${t.source}:${t.name}`} className="flex items-center justify-between gap-2 rounded border border-line px-2 py-1 hover:border-nv">
                <div className="min-w-0">
                  <p className="truncate font-medium text-fg">{t.name}</p>
                  <p className="truncate font-mono text-[11px] text-faint">{t.command}</p>
                </div>
                <button onClick={() => onRunShell(t.command)} className="shrink-0 rounded bg-nv px-2 py-0.5 text-xs text-black">Run</button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {tab === "tests" && (
        <div className="flex min-h-0 flex-1 flex-col p-2">
          <div className="mb-2 flex gap-1">
            <input value={testCmd} onChange={(e) => setTestCmd(e.target.value)} aria-label="Test command" className="h-7 min-w-0 flex-1 rounded border border-line bg-bg px-2 font-mono text-xs outline-none focus:border-nv" />
            <button onClick={() => void runTests()} disabled={testBusy} className="h-7 shrink-0 rounded bg-nv px-2.5 text-xs font-medium text-black disabled:opacity-40">{testBusy ? "Running…" : "Run"}</button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {testCases && testCases.length > 0 ? (
              <ul className="space-y-0.5">
                {testCases.map((tc, i) => (
                  <li key={i} className="flex items-center gap-1.5 px-1 py-0.5 text-xs">
                    <span className={tc.ok ? "text-nv-text" : "text-red-500"}>{tc.ok ? "✔" : "✖"}</span>
                    <span className="truncate text-fg">{tc.name}</span>
                  </li>
                ))}
              </ul>
            ) : testRaw ? (
              <pre className="whitespace-pre-wrap font-mono text-[11px] text-muted">{testRaw.slice(-2000)}</pre>
            ) : (
              <p className="px-1 text-xs text-faint">Run tests to inspect results.</p>
            )}
          </div>
        </div>
      )}

      {tab === "debug" && (
        <div className="flex min-h-0 flex-1 flex-col space-y-2 overflow-y-auto p-2 text-xs">
          <p className="text-faint">Target: <span className="font-mono text-fg">{activeFile ?? "No file open"}</span></p>
          <input value={bpText} onChange={(e) => setBpText(e.target.value)} placeholder="Breakpoints (line numbers, e.g. 12, 24)" aria-label="Breakpoint line numbers" className="h-7 rounded border border-line bg-bg px-2 font-mono outline-none focus:border-nv" />
          <div className="flex flex-wrap gap-1">
            {!dbg || dbg.status === "stopped" ? (
              <button onClick={() => void startDebug()} className="rounded bg-nv px-2.5 py-1 font-medium text-black">Start Debugging</button>
            ) : (
              <>
                <button onClick={() => void client.debugAction(root, dbg.id, "resume").then(setDbg)} disabled={dbg.status !== "paused"} className="rounded border border-line px-2 py-1 hover:border-nv disabled:opacity-40">Continue</button>
                <button onClick={() => void client.debugAction(root, dbg.id, "stepOver").then(setDbg)} disabled={dbg.status !== "paused"} className="rounded border border-line px-2 py-1 hover:border-nv disabled:opacity-40">Step Over</button>
                <button onClick={() => void client.debugAction(root, dbg.id, "stepInto").then(setDbg)} disabled={dbg.status !== "paused"} className="rounded border border-line px-2 py-1 hover:border-nv disabled:opacity-40">Step Into</button>
                <button onClick={() => void client.debugAction(root, dbg.id, "stepOut").then(setDbg)} disabled={dbg.status !== "paused"} className="rounded border border-line px-2 py-1 hover:border-nv disabled:opacity-40">Step Out</button>
                <button onClick={() => void client.debugStop(root, dbg.id).then(() => setDbg(null))} className="rounded border border-red-500/50 px-2 py-1 text-red-500">Stop</button>
              </>
            )}
          </div>
          {dbg && (
            <div className="space-y-2">
              <p className="text-muted">Status: <span className="text-fg">{dbg.status}</span>{dbg.error ? ` — ${dbg.error}` : ""}</p>
              {dbg.frames.length > 0 && (
                <div>
                  <p className="mb-1 font-semibold uppercase tracking-wide text-faint">Call Stack</p>
                  <ul className="space-y-0.5">
                    {dbg.frames.map((f) => (
                      <li key={f.callFrameId}>
                        <button onClick={() => onOpenLocation(f.file, f.line, f.col)} className="flex w-full justify-between gap-2 rounded px-1 py-0.5 text-left hover:bg-surface">
                          <span className="truncate text-fg">{f.functionName}</span>
                          <span className="shrink-0 font-mono text-faint">{f.file}:{f.line}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {dbg.vars.length > 0 && (
                <div>
                  <p className="mb-1 font-semibold uppercase tracking-wide text-faint">Variables</p>
                  <ul className="space-y-0.5 font-mono text-[11px]">
                    {dbg.vars.map((v) => (
                      <li key={v.name} className="flex justify-between gap-2 px-1">
                        <span className="text-nv-text">{v.name}</span>
                        <span className="truncate text-muted">{v.value}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {dbg.output.length > 0 && (
                <pre className="max-h-32 overflow-auto rounded bg-code p-1.5 font-mono text-[11px] text-muted">{dbg.output.join("\n")}</pre>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
