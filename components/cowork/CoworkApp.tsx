"use client";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { SidebarSlot, TopbarRight, useShell } from "@/components/AppShell";
import { Markdown } from "@/components/chat/Message";
import Message from "@/components/chat/Message";
import Composer from "@/components/Composer";
import ConfirmDialog from "@/components/ConfirmDialog";
import { Icon } from "@/components/Icons";
import { Mark } from "@/components/Logo";
import Modal from "@/components/Modal";
import { useUser } from "@/lib/auth";
import { artifactDocument } from "@/lib/artifacts";
import { parseCowork } from "@/lib/cowork";
import { setEngineParallel, setEnginePower, useEngine, useLive, useStoreError, useTask, useTaskList, type Engine } from "@/lib/engine/browser";
import { latestContent } from "@/lib/engine/deliverables";
import { parseStepReply } from "@/lib/engine/observe";
import { RISK_LABEL } from "@/lib/engine/permissions";
import { FINISHED, type Deliverable, type ModelPort, type Mode, type Step, type Task, type TaskStatus } from "@/lib/engine/types";
import { missingConnection, useConnections, useModelChoice } from "@/lib/settings";
import { setUserString, useUserString } from "@/lib/store";
import { linksIn, researchLevel } from "@/lib/research";
import { useRouter } from "@/lib/router";
import { useLocalClient } from "@/lib/settings";
import { BROWSER, DESKTOP, grantsFor } from "@/lib/tools/catalog";
import { ROLES } from "@/lib/engine/agents";
import { useToolGrants } from "@/lib/tools/log";
import type { RootInfo } from "@/local/protocol";
import { type Attachment } from "@/lib/stream";
import { delay, download, groupByDate } from "@/lib/ui";

const IDEAS = ["Plan a 4-week study schedule for my exams", "Write a project proposal for a campus app", "Turn my notes into a one-page summary"];

// "cowork:open" re-keys the screen only when a task is opened or started from the sidebar;
// "cowork:active" is what the sidebar highlights (it also changes when a first message creates a task).
const openTask = (id: string) => { setUserString("cowork:active", id); setUserString("cowork:open", id); };
const newTask = () => { setUserString("cowork:active", ""); setUserString("cowork:open", `new:${Date.now()}`); };

const STATUS: Record<TaskStatus, string> = {
  planning: "Planning",
  awaiting_plan_approval: "Plan ready",
  awaiting_input: "Needs your answer",
  running: "Working",
  waiting_approval: "Needs approval",
  paused: "Paused",
  verifying: "Verifying",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
  interrupted: "Interrupted",
};
const WORKING: TaskStatus[] = ["planning", "running", "verifying"];

export default function CoworkApp() {
  const engine = useEngine();
  const open = useUserString("cowork:open");
  const active = useUserString("cowork:active");
  return (
    <>
      <TaskList engine={engine} active={active ?? ""} />
      {engine && <CoworkBody key={open || "new"} engine={engine} initialId={open && !open.startsWith("new:") ? open : null} />}
    </>
  );
}

function TaskList({ engine, active }: { engine: Engine | null; active: string }) {
  const { closeMenu } = useShell();
  const tasks = useTaskList(engine);
  const [pendingDelete, setPendingDelete] = useState<{ id: string; title: string; running: boolean } | null>(null);
  return (
    <SidebarSlot>
      <button onClick={() => { newTask(); closeMenu(); }} className="flex items-center gap-3 rounded-lg border border-line px-3 py-2 text-[15px] font-medium transition-colors hover:border-nv">
        <Icon name="plus" className="size-[18px] text-nv-text" /> New task
      </button>
      <nav aria-label="Tasks" className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1">
        {!engine && <p className="px-2 text-sm text-faint">Loading tasks…</p>}
        {engine && tasks.length === 0 && <p className="px-2 text-sm text-faint">No tasks yet.</p>}
        {groupByDate(tasks).map((g) => (
          <section key={g.label} className="mb-3">
            <p className="mb-1 px-2 text-xs text-faint">{g.label}</p>
            <ul className="space-y-0.5">
              {g.items.map((t) => (
                <li key={t.id} className="group relative">
                  <button onClick={() => { openTask(t.id); closeMenu(); }} aria-current={t.id === active} title={STATUS[t.status]} className={`flex w-full items-center gap-2 truncate rounded-lg py-2 pl-3 pr-9 text-left text-[15px] transition-colors hover:bg-surface ${t.id === active ? "bg-surface-2 text-fg" : "text-muted"}`}>
                    <StatusDot status={t.status} />
                    <span className="truncate">{t.title}</span>
                  </button>
                  <button onClick={() => setPendingDelete({ id: t.id, title: t.title, running: WORKING.includes(t.status) })} aria-label={`Delete task: ${t.title}`} className="absolute right-1 top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded text-faint opacity-0 transition-opacity hover:text-fg focus-visible:opacity-100 group-hover:opacity-100">
                    <Icon name="trash" className="size-4" />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </nav>
      {pendingDelete && (
        <ConfirmDialog
          title="Delete task?"
          message={<>Are you sure you want to delete <span className="font-medium text-fg">{pendingDelete.title}</span>?{pendingDelete.running ? " It's still running and will be stopped." : ""} Its steps and results will be removed. This can&apos;t be undone.</>}
          onCancel={() => setPendingDelete(null)}
          onConfirm={() => {
            engine?.runner.remove(pendingDelete.id);
            if (pendingDelete.id === active) newTask();
            setPendingDelete(null);
          }}
        />
      )}
    </SidebarSlot>
  );
}

function StatusDot({ status }: { status: TaskStatus }) {
  if (status === "completed") return <span className="size-2 shrink-0 rounded-full bg-nv" />;
  if (WORKING.includes(status)) return <span className="breathe size-2 shrink-0 rounded-full bg-nv" />;
  if (status === "failed" || status === "interrupted") return <span className="size-2 shrink-0 rounded-full bg-red-500" />;
  if (status === "waiting_approval" || status === "awaiting_plan_approval" || status === "awaiting_input") return <span className="size-2 shrink-0 rounded-full border-2 border-nv" />;
  return <span className="size-2 shrink-0 rounded-full border border-faint" />;
}

function StepIcon({ status }: { status: Step["status"] | "active" }) {
  if (status === "done") return <span className="grid size-5 place-items-center rounded-full bg-nv text-black"><Icon name="check" className="size-3.5" /></span>;
  if (status === "running" || status === "active") return <span className="relative grid size-5 place-items-center"><span className="breathe absolute inset-0 rounded-full border-2 border-nv" /><span className="size-2 rounded-full bg-nv" /></span>;
  if (status === "failed") return <span className="grid size-5 place-items-center rounded-full bg-red-500 text-bg"><Icon name="x" className="size-3.5" /></span>;
  if (status === "waiting") return <span className="size-5 rounded-full border-2 border-nv" />;
  if (status === "cancelled" || status === "skipped") return <span className="grid size-5 place-items-center rounded-full border-2 border-line text-faint"><Icon name="x" className="size-3" /></span>;
  return <span className="size-5 rounded-full border-2 border-line" />;
}

function CoworkBody({ engine, initialId }: { engine: Engine; initialId: string | null }) {
  const user = useUser();
  const { openSettings } = useShell();
  const [conn] = useConnections();
  const { model: picked, power } = useModelChoice("cowork");
  const router = useRouter("cowork", power);
  const [taskId, setTaskId] = useState<string | null>(initialId);
  const task = useTask(engine, taskId);
  const live = useLive(engine, taskId);
  const saveError = useStoreError(engine);
  const [newMode, setNewMode] = useState<Mode>("auto");
  const [newWeb, setNewWeb] = useState(false);
  const [newTeam, setNewTeam] = useState(false);
  const [newFolder, setNewFolder] = useState<Task["folder"]>(undefined);
  const grants = useToolGrants();
  const allowed = useMemo(() => new Set(grantsFor("cowork", grants.cowork ?? null)), [grants]);
  const client = useLocalClient();
  const [roots, setRoots] = useState<RootInfo[] | null>(null);
  const [draft, setDraft] = useState("");
  const [files, setFiles] = useState<Attachment[]>([]);
  const [rail, setRail] = useState(false);
  const [view, setView] = useState<Deliverable | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  const missing = router.route("execute").primary ? null : missingConnection(picked, conn);
  // Steps run on the execution model; planning and summaries on their own routes (lib/routing.ts).
  const port: ModelPort = useMemo(() => router.port("execute") ?? { label: picked.label, stream: () => { throw new Error("No connected model. Check Settings."); } }, [router, picked.label]);
  const { runner } = engine;
  const mode = task?.mode ?? newMode;
  const web = task ? task.tools.includes("web_search") : newWeb;
  const working = !!task && (WORKING.includes(task.status) || runner.isBusy(task.id));
  const steps = task?.plan ?? [];
  const doneCount = steps.filter((s) => s.status === "done").length;

  useEffect(() => {
    setEnginePower(power);
  }, [power]);
  // Specialists that run together: one on a local model or a small machine, up to three otherwise.
  useEffect(() => {
    const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8;
    setEngineParallel(picked.provider === "ollama" ? 1 : memory <= 4 ? 1 : memory <= 8 ? 2 : 3);
  }, [picked.provider]);
  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTo({ top: el.scrollHeight });
  }, [task, live]);

  function submit() {
    const text = draft.trim();
    if ((!text && !files.length) || missing || working) return; // keep the draft so it can be sent once connected
    const goal = text || "Please work from the attached files.";
    const sending = files;
    setDraft("");
    setFiles([]);
    stick.current = true;
    if (!task) {
      const id = runner.create({ goal, attachments: sending, mode: newMode, tools: toolsFor(newWeb || researchLevel(goal, false) !== "none" || linksIn(goal).length > 0, newFolder), folder: newFolder, subagents: newTeam }, port);
      setTaskId(id);
      setUserString("cowork:active", id);
    } else {
      runner.send(task.id, goal, port, sending);
    }
  }

  const setMode = (m: Mode) => (task ? runner.configure(task.id, { mode: m }) : setNewMode(m));
  const folder = task ? task.folder : newFolder;
  // A task gets only the tools Cowork is given (Settings › Tools), and file tools only with a folder attached.
  const toolsFor = (webOn: boolean, f: Task["folder"]) =>
    [...(webOn ? ["web_search", "web_read"] : []), "create_document", ...(f ? ["list_files", "read_file", "search"] : []), ...BROWSER, ...DESKTOP].filter((t) => allowed.has(t));
  const setWeb = (on: boolean) => (task ? runner.configure(task.id, { tools: toolsFor(on, task.folder) }) : setNewWeb(on));
  const setFolder = (f: Task["folder"]) => (task ? runner.configure(task.id, { folder: f ?? null, tools: toolsFor(web, f) }) : setNewFolder(f));

  if (!user) return null;

  const team = task ? !!task.subagents : newTeam;
  const teamChip = (
    <button
      onClick={() => (task ? runner.configure(task.id, { subagents: !team }) : setNewTeam(!team))}
      aria-pressed={team}
      aria-label={team ? "Specialists" : "One agent"}
      title={team ? "The planner may hand larger steps to specialists (researcher, coder, reviewer, tester, writer). Small tasks stay with one agent." : "One agent does everything (the default). Turn on to let the planner use specialists on larger tasks."}
      className={`flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-2 text-sm transition-colors hover:bg-surface-2 lg:px-2.5 ${team ? "text-nv-text" : "text-muted hover:text-fg"}`}
    >
      <Icon name="layers" className="size-4" />
      <span className="hidden whitespace-nowrap lg:inline">{team ? "Specialists" : "One agent"}</span>
    </button>
  );

  const approvalChip = (
    <button
      onClick={() => setMode(mode === "auto" ? "ask" : "auto")}
      aria-label={mode === "auto" ? "Autonomous" : "Ask check-ins"}
      title={mode === "auto" ? "Works through the whole task on its own. Risky actions still ask." : "Shows the plan for approval and asks before changing anything"}
      className="flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-2 text-sm text-muted transition-colors hover:bg-surface-2 hover:text-fg lg:px-2.5"
    >
      <Icon name={mode === "auto" ? "rewind" : "chat"} className="size-4" />
      <span className="hidden whitespace-nowrap lg:inline">{mode === "auto" ? "Autonomous" : "Ask check-ins"}</span>
    </button>
  );

  const folderChip = client && allowed.has("read_file") && (
    <div className="relative">
      <button
        onClick={() => (roots ? setRoots(null) : void client.roots().then((r) => setRoots(r.filter((x) => !x.sandboxOf)), () => setRoots([])))}
        title={folder ? `Cowork can read ${folder.name} (credential files excluded)` : "Let Cowork read files in an approved folder"}
        aria-label={folder ? `Folder: ${folder.name}` : "Folder"}
        className={`flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-2 lg:px-2.5 text-sm transition-colors hover:bg-surface-2 ${folder ? "text-nv-text" : "text-muted hover:text-fg"}`}
      >
        <Icon name="folder" className="size-4" />
        <span className="hidden max-w-[8rem] truncate lg:inline">{folder ? folder.name : "Folder"}</span>
      </button>
      {roots && (
        <div className="absolute bottom-full left-0 z-30 mb-1 w-64 rounded-xl border border-line bg-surface p-1 shadow-lg">
          {roots.length === 0 && <p className="px-2 py-1 text-xs text-faint">No approved folders. Open one from Code first.</p>}
          {roots.map((r) => (
            <button key={r.id} onClick={() => { setFolder({ rootId: r.id, name: r.name }); setRoots(null); }} className="block w-full truncate rounded-lg px-2 py-1.5 text-left text-sm hover:bg-surface-2" title={r.path}>{r.name}</button>
          ))}
          {folder && <button onClick={() => { setFolder(undefined); setRoots(null); }} className="block w-full rounded-lg px-2 py-1.5 text-left text-sm text-muted hover:bg-surface-2">No folder</button>}
        </div>
      )}
    </div>
  );

  const notice = (missing || saveError) && (
    <div className="space-y-2">
      {saveError && <p role="alert" className="rounded-xl bg-surface-2 px-3 py-2 text-sm text-red-500">{saveError}</p>}
      {missing && (
        <p className="flex items-center justify-between gap-3 rounded-xl bg-surface-2 px-3 py-2 text-sm text-muted">
          {missing}
          <button onClick={() => openSettings("connections")} className="shrink-0 font-medium text-nv-text hover:underline">Open Settings</button>
        </p>
      )}
    </div>
  );

  const composer = (
    <Composer
      mode="cowork"
      webAllowed={allowed.has("web_search")}
      value={draft}
      onChange={setDraft}
      onSend={submit}
      onStop={() => task && runner.pause(task.id)}
      busy={working}
      attachments={files}
      onAttachments={setFiles}
      web={web}
      onWeb={setWeb}
      extraLeft={<>{approvalChip}{teamChip}{folderChip}</>}
      placeholder={!task ? "Describe what you want done" : task.status === "awaiting_input" ? "Answer the question" : "Reply or add instructions"}
      notice={notice}
    />
  );

  const railBody = task && (
    <div className="space-y-7 p-5">
      <section>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-medium">Progress</h2>
          {steps.length > 0 && <span className="text-sm text-faint">{doneCount} of {steps.length}</span>}
        </div>
        {steps.length > 0 && (
          <div className="mb-4 h-1.5 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuenow={doneCount} aria-valuemax={steps.length}>
            <div className="h-full origin-left bg-nv transition-transform duration-500 ease-[var(--ease)]" style={{ transform: `scaleX(${steps.length ? doneCount / steps.length : 0})` }} />
          </div>
        )}
        {steps.length === 0 && <p className="text-sm text-faint">Steps appear here once the plan is made.</p>}
        <ol className="space-y-3">
          {steps.map((s) => (
            <li key={s.id} className="rise-fast flex items-start gap-3 text-[15px]">
              <span className="mt-0.5"><StepIcon status={s.status} /></span>
              <span className={s.status === "pending" ? "text-faint" : s.status === "done" ? "text-muted" : s.status === "failed" ? "text-red-500" : "text-fg"}>
                {s.description}
                {s.retries > 0 && <span className="ml-1 text-xs text-faint">(retry {s.retries})</span>}
              </span>
            </li>
          ))}
        </ol>
      </section>
      <section>
        <h2 className="mb-3 font-medium">Deliverables</h2>
        {task.deliverables.length === 0 && <p className="text-sm text-faint">Finished files show up here.</p>}
        <ul className="space-y-2">
          {task.deliverables.map((d) => (
            <li key={d.name}>
              <button onClick={() => setView(d)} className="flex w-full items-center gap-3 rounded-xl border border-line px-3 py-2.5 text-left transition-colors hover:border-nv">
                <Icon name="file" className="size-5 text-faint" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{d.name}</span>
                  <span className={`block text-xs ${d.complete && !d.problems.length ? "text-faint" : "text-red-500"}`}>{deliverableLine(d)}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </section>
      <section>
        <h2 className="mb-3 font-medium">Activity</h2>
        <ol className="space-y-2 text-sm">
          {[...task.history].reverse().slice(0, 40).map((e, i) => (
            <li key={i} className={`flex gap-2 ${e.type === "error" || e.type === "step_failed" ? "text-red-500" : "text-muted"}`}>
              <span className="shrink-0 text-faint">{new Date(e.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
              <span className="min-w-0 break-words">{e.text}</span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );

  return (
    <>
      <TopbarRight>
        {task && <TaskControls task={task} engine={engine} port={port} canRun={!missing} />}
        {task && (
          <button onClick={() => setRail(true)} className="flex h-9 items-center gap-2 rounded-lg border border-line px-3 text-sm text-muted transition-colors hover:text-fg lg:hidden">
            <Icon name="list" className="size-4" /> {doneCount}/{steps.length || "·"}
          </button>
        )}
      </TopbarRight>

      <div className="flex min-h-0 flex-1">
        {/* One column in both states, so the composer never remounts on the first send; it starts centered and slides down. */}
        <div className="flex min-w-0 flex-1 flex-col">
          {!task ? (
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4">
              <div className="mx-auto mt-auto w-full max-w-3xl pb-8 pt-8">
                <h1 className="rise flex flex-col items-center justify-center gap-3 text-center font-serif text-3xl sm:text-4xl lg:flex-row lg:gap-4 lg:text-5xl" style={delay(100)}>
                  <Mark height={40} className="pop shrink-0" />
                  <span className="blur-in" style={delay(250)}>What should we get done?</span>
                </h1>
                <p className="rise mt-3 text-center text-muted" style={delay(300)}>Give a goal. Cowork plans it, works through the steps and hands back finished files.</p>
                <div className="rise mt-6 flex flex-wrap justify-center gap-2" style={delay(400)}>
                  {IDEAS.map((idea) => (
                    <button key={idea} onClick={() => setDraft(idea)} className="rounded-full border border-line px-4 py-1.5 text-[15px] text-muted transition-colors hover:border-nv hover:text-fg">{idea}</button>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <div ref={scroller} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }} className="min-h-0 flex-1 overflow-y-auto">
              <div className="mx-auto w-full max-w-3xl space-y-8 px-4 py-6">
                {task.legacy && <LegacyTask task={task} onOpen={setView} />}
                <TaskView task={task} engine={engine} port={port} live={live} canRun={!missing} onOpen={setView} onSettings={() => openSettings("connections")} />
              </div>
            </div>
          )}
          <div className={`mx-auto w-full max-w-3xl px-4 pb-4 ${task ? "" : "rise"}`} style={task ? undefined : delay(350)}>{composer}</div>
          {/* Same element in both states: the space under the composer closes and it slides down, keeping focus. */}
          <div aria-hidden className="slide-space" style={{ flexGrow: !task ? "var(--slide-grow)" : 0 }} />
        </div>

        {task && <aside className="hidden w-80 shrink-0 overflow-y-auto border-l border-line lg:block" aria-label="Progress and deliverables">{railBody}</aside>}
      </div>

      {rail && task && (
        <div className="fixed inset-0 z-30 lg:hidden">
          <div className="absolute inset-0 bg-black/60" onClick={() => setRail(false)} aria-hidden />
          <aside className="panel-in absolute inset-y-0 right-0 w-80 max-w-full overflow-y-auto border-l border-line bg-bg">
            <button onClick={() => setRail(false)} aria-label="Close" className="absolute right-3 top-3 grid size-8 place-items-center rounded-lg text-muted hover:bg-surface"><Icon name="x" className="size-4" /></button>
            {railBody}
          </aside>
        </div>
      )}

      {view && task && <DeliverableModal d={task.deliverables.find((d) => d.name === view.name) ?? view} task={task} onClose={() => setView(null)} />}
    </>
  );
}

const deliverableLine = (d: Deliverable) =>
  !d.complete ? "Writing… (incomplete)" : d.problems.length ? `Problem: ${d.problems[0]}` : `${d.type} · v${d.versions.length} · ${Math.max(1, Math.round(latestContent(d).length / 1000))} KB`;

const control = "flex h-9 items-center gap-1.5 rounded-lg border border-line px-3 text-sm text-muted transition-colors hover:text-fg disabled:opacity-40";

function TaskControls({ task, engine, port, canRun }: { task: Task; engine: Engine; port: ModelPort; canRun: boolean }) {
  const { runner } = engine;
  const queued = runner.isQueued(task.id);
  const finished = FINISHED.includes(task.status);
  return (
    <div className="flex items-center gap-2">
      <span className="hidden text-sm text-faint xl:inline">{queued ? "Queued" : STATUS[task.status]}</span>
      {!finished && task.status !== "paused" && task.status !== "interrupted" && <button onClick={() => runner.pause(task.id)} className={control}>Pause</button>}
      {["paused", "interrupted", "failed"].includes(task.status) && <button disabled={!canRun} onClick={() => runner.resume(task.id, port)} className={control}>Resume</button>}
      {!finished && <button onClick={() => runner.cancel(task.id)} className={control}>Cancel</button>}
      <button onClick={() => { const id = runner.duplicate(task.id); if (id) openTask(id); }} title="Copy this task's goal and plan" aria-label="Duplicate" className={control}><Icon name="copy" className="size-4" /><span className="hidden xl:inline">Duplicate</span></button>
    </div>
  );
}

type ViewProps = { task: Task; engine: Engine; port: ModelPort; live: Record<string, string> | undefined; canRun: boolean; onOpen: (d: Deliverable) => void; onSettings: () => void };

function TaskView({ task, engine, port, live, canRun, onOpen, onSettings }: ViewProps) {
  const user = useUser()!;
  const { runner } = engine;
  // A migrated task shows its old conversation above (LegacyTask); here only what the new engine added.
  const skip = task.legacy ? task.legacy.filter((m) => m.role === "user").length : 1;
  const goal = task.legacy ? undefined : task.messages[0];
  const rest = task.messages.slice(skip);
  const showPlan = task.plan.length > 0 && !(task.legacy && task.planVersion <= 1);
  const pending = task.approvals.filter((a) => a.status === "pending");
  const client = useLocalClient();
  const [held, setHeld] = useState("");
  /** Your answer. For an action the local service is holding, the service records it first (as you, never the agent). */
  const decide = async (a: Task["approvals"][number], allow: boolean) => {
    setHeld("");
    if (a.serviceApproval) {
      if (!client) return setHeld("Connect the local service (Settings › This computer) to answer this.");
      try {
        await client.decide(a.serviceApproval, allow);
      } catch (e) {
        if (allow) return setHeld(`${(e as Error).message} The agent will ask again if it still needs this.`);
      }
    }
    runner.decideApproval(task.id, a.id, allow, false, port);
  };
  return (
    <>
      {held && <p role="alert" className="rounded-xl bg-surface-2 px-3 py-2 text-sm text-red-500">{held}</p>}
      {goal && <Message msg={{ role: "user", content: goal.content, attachments: goal.attachments }} user={user} />}

      {showPlan && (
        <div className="rise-fast space-y-3">
          <p className="flex items-center gap-2 font-medium"><Icon name="list" className="size-4 text-nv-text" /> Plan{task.planVersion > 1 && <span className="text-sm font-normal text-faint">revised {task.planVersion - 1}×</span>}</p>
          <ol className="space-y-2">
            {task.plan.map((s, i) => <StepCard key={s.id} n={i + 1} step={s} calls={task.calls} deliverables={task.deliverables} live={live?.[s.id]} onOpen={onOpen} onStop={s.agent && (s.status === "running" || s.status === "waiting") ? () => runner.stopStep(task.id, s.id) : undefined} />)}
          </ol>
          {task.usage && <UsageLine usage={task.usage} />}
          {task.status === "awaiting_plan_approval" && (
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-nv/60 p-4">
              <p className="min-w-0 flex-1 text-[15px]">Plan ready. Approve it to start, or reply with changes.</p>
              <button disabled={!canRun} onClick={() => runner.approvePlan(task.id, port)} className="rounded-lg bg-nv px-4 py-2 text-sm font-medium text-black transition-colors hover:bg-nv-hover disabled:opacity-40">Approve and run</button>
            </div>
          )}
        </div>
      )}

      {pending.map((a) => (
        <div key={a.id} className="rise-fast space-y-3 rounded-xl border border-nv/60 p-4">
          <p className="text-[15px]"><span className="font-medium">Approval needed:</span> {a.preview}</p>
          <p className="text-sm text-muted">{RISK_LABEL[a.risk]}{a.note ? `. ${a.note}` : ""}</p>
          <div className="flex flex-wrap gap-2">
            <button disabled={!canRun} onClick={() => void decide(a, true)} className="rounded-lg bg-nv px-3 py-1.5 text-sm font-medium text-black transition-colors hover:bg-nv-hover disabled:opacity-40">Allow once</button>
            {a.risk === "write" && <button disabled={!canRun} onClick={() => runner.decideApproval(task.id, a.id, true, true, port)} className="rounded-lg border border-line px-3 py-1.5 text-sm transition-colors hover:border-nv disabled:opacity-40">Allow for this task</button>}
            <button onClick={() => void decide(a, false)} className="rounded-lg px-3 py-1.5 text-sm text-faint transition-colors hover:text-fg">Deny</button>
          </div>
        </div>
      ))}

      {rest.map((m, i) =>
        m.role === "user" ? (
          <Message key={i} msg={{ role: "user", content: m.content, attachments: m.attachments }} user={user} />
        ) : (
          <div key={i} className="rise-fast"><Markdown text={m.content} /></div>
        ),
      )}

      {task.status === "planning" && <p className="shimmer font-serif text-lg">{runner.isQueued(task.id) ? "Queued behind another task…" : "Planning…"}</p>}
      {task.status === "verifying" && <p className="shimmer font-serif text-lg">Verifying deliverables…</p>}
      {task.error && ["failed", "interrupted", "paused"].includes(task.status) && (
        <div className="space-y-2">
          <p role="alert" className="text-red-500">{task.error.message}</p>
          {task.error.code === "connection" && <button onClick={onSettings} className="rounded-lg border border-line px-3 py-1.5 text-sm transition-colors hover:border-nv">Open Settings</button>}
        </div>
      )}
      {task.status === "interrupted" && <p className="text-sm text-muted">This task was interrupted when DevSpace closed or reloaded. Resume continues from the last completed step.</p>}
    </>
  );
}

type StepProps = { n: number; step: Step; calls: Task["calls"]; deliverables: Deliverable[]; live?: string; onOpen: (d: Deliverable) => void; onStop?: () => void };

// Memoized: live text for one step doesn't re-render the others.
const StepCard = memo(function StepCard({ n, step, calls: allCalls, deliverables, live, onOpen, onStop }: StepProps) {
  const [open, setOpen] = useState(false);
  const calls = allCalls.filter((c) => c.stepId === step.id);
  const files = deliverables.filter((d) => d.versions.some((v) => v.stepId === step.id));
  const writing = step.status === "running" && live !== undefined ? parseStepReply(live) : null;
  const expandable = calls.length > 0 || !!step.output || !!step.error || !!writing;
  return (
    <li className="overflow-hidden rounded-xl border border-line">
      <button onClick={() => setOpen((o) => !o)} disabled={!expandable} aria-expanded={open} className="flex w-full items-start gap-3 px-3 py-2.5 text-left text-[15px] transition-colors enabled:hover:bg-surface">
        <span className="mt-0.5"><StepIcon status={step.status} /></span>
        <span className="min-w-0 flex-1">
          <span className={step.status === "pending" ? "text-faint" : ""}>{n}. {step.description}</span>
          {step.agent && <span className="ml-2 rounded border border-line px-1.5 py-px align-middle text-[11px] text-muted" title="The specialist that owns this step">{ROLES[step.agent].label}</span>}
          <span className="block text-xs text-faint">
            {[step.tools.length ? `uses ${step.tools.join(", ")}` : "", calls.length ? `${calls.length} tool call${calls.length === 1 ? "" : "s"}` : "", step.retries ? `retried ${step.retries}×` : "", step.status === "running" ? "working…" : "", step.status === "waiting" ? "waiting for approval" : ""].filter(Boolean).join(" · ")}
          </span>
        </span>
        {expandable && <Icon name="chevronDown" className={`mt-1 size-4 text-faint transition-transform ${open || writing ? "rotate-180" : ""}`} />}
      </button>
      {onStop && (
        <div className="flex justify-end border-t border-line px-3 py-1.5">
          <button onClick={onStop} className="rounded-lg px-2 py-1 text-xs text-muted transition-colors hover:bg-surface-2 hover:text-fg">Stop this {ROLES[step.agent!].label.toLowerCase()}</button>
        </div>
      )}
      {(open || writing) && (
        <div className="space-y-3 border-t border-line px-3 py-3 text-sm">
          {calls.map((c) => (
            <details key={c.id} className="rounded-lg border border-line">
              <summary className="cursor-pointer px-3 py-1.5 font-mono text-[13px]">
                <span className={c.status === "ok" ? "text-nv-text" : c.status === "running" ? "text-muted" : "text-red-500"}>{c.status}</span> {c.tool} {JSON.stringify(c.args)}
              </summary>
              {c.result && <pre className="max-h-64 overflow-auto whitespace-pre-wrap border-t border-line bg-code p-3 font-mono text-[13px] leading-5">{c.result.text}</pre>}
              {/* Screenshots from DevSpace's browser: shown to you (only a data URL the service returned, never a remote image). */}
              {typeof (c.result?.data as { image?: unknown } | undefined)?.image === "string" && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test((c.result!.data as { image: string }).image) && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={(c.result!.data as { image: string }).image} alt="Screenshot of DevSpace's browser" className="block max-h-96 w-full border-t border-line object-contain" />
              )}
            </details>
          ))}
          {writing?.prose && <p className="whitespace-pre-wrap text-muted">{writing.prose.replace(/<review\s+verdict=["'](pass|fail)["']\s*>/gi, (_m, v: string) => `Verdict: ${v.toLowerCase()} · `).replace(/<\/review>/gi, "").slice(-600)}</p>}
          {step.output && <Markdown text={step.output} />}
          {step.error && step.status !== "done" && <p className="text-red-500">{step.error}</p>}
          {files.map((d) => (
            <button key={d.name} onClick={() => onOpen(d)} className="flex w-full items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2 text-left transition-colors hover:border-nv">
              <Icon name="file" className="size-5" /><span className="min-w-0 flex-1 truncate font-medium">{d.name}</span><span className="text-xs text-faint">{d.complete ? "Open" : "Writing…"}</span>
            </button>
          ))}
        </div>
      )}
    </li>
  );
});

/** Tasks from the earlier one-reply Cowork, shown as they were. */
function LegacyTask({ task, onOpen }: { task: Task; onOpen: (d: Deliverable) => void }) {
  const user = useUser()!;
  return (
    <>
      {(task.legacy ?? []).map((m, i) => {
        if (m.role === "user") return <Message key={i} msg={m} user={user} />;
        const parsed = parseCowork(m.content);
        return (
          <div key={i} className="rise-fast space-y-3">
            {m.failed ? <p role="alert" className="text-red-500">{m.content}</p> : parsed.prose && <Markdown text={parsed.prose} />}
            {!m.failed && parsed.deliverables.map((d) => {
              const stored = task.deliverables.find((x) => x.name === d.name);
              return (
                <button key={d.name} onClick={() => stored && onOpen(stored)} className="flex w-full items-center gap-3 rounded-2xl border border-line bg-surface px-4 py-3 text-left transition-colors hover:border-nv">
                  <Icon name="file" className="size-5" /><span className="min-w-0 flex-1 truncate font-medium">{d.name}</span><span className="text-sm text-faint">{d.done ? "Open" : "Incomplete"}</span>
                </button>
              );
            })}
          </div>
        );
      })}
      <p className="text-sm text-faint">Made with the earlier version of Cowork (no tools were used). Reply to continue it with the new engine.</p>
    </>
  );
}

function DeliverableModal({ d, task, onClose }: { d: Deliverable; task: Task; onClose: () => void }) {
  const [version, setVersion] = useState(d.versions.length);
  const v = d.versions[Math.min(version, d.versions.length) - 1] ?? d.versions[d.versions.length - 1];
  const content = v?.content ?? "";
  const html = d.type === "html" ? artifactDocument({ type: "html", content }) : null;
  const step = task.plan.find((s) => s.id === v?.stepId);
  return (
    <Modal title={d.name} onClose={onClose} wide>
      <div className="flex items-center gap-2 border-b border-line px-5 py-3">
        <p className="min-w-0 flex-1 truncate font-medium">{d.name}</p>
        {d.versions.length > 1 && (
          <select aria-label="Version" value={v?.version} onChange={(e) => setVersion(Number(e.target.value))} className="h-8 rounded-lg border border-line bg-bg px-2 text-sm">
            {d.versions.map((x) => <option key={x.version} value={x.version}>v{x.version}</option>)}
          </select>
        )}
        <button onClick={() => navigator.clipboard.writeText(content)} className="h-8 rounded-lg border border-line px-3 text-sm transition-colors hover:border-nv">Copy</button>
        <button onClick={() => download(d.name, content)} className="h-8 rounded-lg bg-nv px-3 text-sm font-medium text-black transition-colors hover:bg-nv-hover">Export</button>
        <button onClick={onClose} aria-label="Close" className="grid size-8 place-items-center rounded-lg text-muted hover:bg-surface"><Icon name="x" className="size-4" /></button>
      </div>
      <div className="space-y-1 border-b border-line px-5 py-2 text-sm text-muted">
        <p>From task “{task.title}”{step ? `, step: ${step.description}` : ""}.</p>
        {!d.complete && <p className="text-red-500">Incomplete: the file was cut off.</p>}
        {d.problems.map((p) => <p key={p} className="text-red-500">{p}</p>)}
        {d.sources.length > 0 && (
          <p>Sources: {d.sources.map((s, i) => <a key={s.url} href={s.url} target="_blank" rel="noreferrer" className="mr-2 underline hover:text-fg">[{i + 1}] {s.title}</a>)}</p>
        )}
      </div>
      <div className="min-h-[18rem] flex-1 overflow-auto">
        {d.type === "markdown" ? <div className="p-6"><Markdown text={content} /></div>
          : html ? <iframe title={d.name} sandbox="allow-scripts allow-modals allow-forms" srcDoc={html} className="h-[60dvh] w-full bg-white" />
          : <pre className="bg-code p-5 font-mono text-sm leading-6">{content}</pre>}
      </div>
    </Modal>
  );
}

/** Model calls per agent, with the token counts the provider reported (calls without counts are said so, never guessed). */
function UsageLine({ usage }: { usage: NonNullable<Task["usage"]> }) {
  const rows = Object.entries(usage);
  if (!rows.length) return null;
  const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
  return (
    <p className="text-xs text-faint">
      Usage: {rows.map(([who, u]) => `${who === "main" ? "Main agent" : ROLES[who as keyof typeof ROLES]?.label ?? who} ${u.calls} call${u.calls === 1 ? "" : "s"}${u.reported ? `, ${k(u.input)} in / ${k(u.output)} out` : ""}${u.reported < u.calls ? ` (${u.calls - u.reported} without counts from the provider)` : ""}`).join(" · ")}
    </p>
  );
}
