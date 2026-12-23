// The task manager and orchestrator. It owns the cycle
//   understand -> plan -> execute step -> observe -> decide -> ... -> verify -> deliver
// and is independent of React and of any model provider. The UI only calls its methods and subscribes.
import { estimateTokens, fitMessages, shorten, summaryPrompt, UNKNOWN_BUDGET } from "../budget";
import type { Power } from "../models";
import { redactSecrets } from "../secrets";
import type { ApiMsg, Attachment } from "../stream";
import { latestContent, upsertDeliverable, verifyDeliverables } from "./deliverables";
import { MAX_CALLS_PER_REPLY, observation, stepMessages } from "./executor";
import { addUsage, reviewVerdict, ROLES, specialistMessages, toolsFor } from "./agents";
import { assessStep, backoff, classifyError, type RawDeliverable, MAX_REPLANS, MAX_STEP_RETRIES, MAX_TOOL_ROUNDS, parseStepReply } from "./observe";
import { decide } from "./permissions";
import { blockedSteps, conversation, directStep, nextBatch, parsePlan, planFinished, planPrompt } from "./planner";
import type { TaskStore } from "./store";
import { callKey, checkArgs, type ParsedCall, type Tool, type ToolRegistry } from "./tools";
import { ACTIVE, FINISHED, type EventType, type HistoryEvent, type Mode, type ModelPort, type Step, type Task, type ToolResult } from "./types";
import { joinChunk } from "../restart";

const HISTORY_LIMIT = 500;
const MODEL_RETRIES = 3;
const WAITING = "waiting"; // a call that needs the user's approval first

export type RunnerOptions = {
  store: TaskStore;
  tools: ToolRegistry;
  power?: () => Power;
  maxParallelSteps?: number | (() => number); // read-only steps that may run together (memory and model limits)
  maxConcurrentTasks?: number; // the rest wait in the queue
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  now?: () => number;
  makeId?: () => string;
  knownKeys?: () => string[]; // the keys configured in Settings
};

type NewTask = { goal: string; attachments?: Attachment[]; mode: Mode; tools: string[]; title?: string; folder?: Task["folder"]; subagents?: boolean };

const abortableSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason);
    }, { once: true });
  });

class Stop extends Error {}

const MAX_REWORKS = 2; // a reviewer can send work back at most this many times per task


/**
 * Near a step's round limit, the model is told to finish with what it has instead of starting more work; a step
 * that ran out of rounds would otherwise fail and be retried from scratch, losing everything it found.
 */
export function wrapUp(round: number): string {
  const left = MAX_TOOL_ROUNDS - 1 - round;
  if (left > 1) return "";
  return left === 1
    ? "\n\nOne round is left for this step after this one: finish what you are doing, then give <step_result>."
    : "\n\nThis is your last round for this step: do not call any tool. Give <step_result> now with what you found, saying what you could not confirm.";
}

export class Runner {
  private store: TaskStore;
  private tools: ToolRegistry;
  private power: () => Power;
  private maxParallel: () => number;
  private stepRuns = new Map<string, AbortController>(); // per step, so one specialist can be stopped on its own
  private maxTasks: number;
  private sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  private now: () => number;
  private makeId: () => string;
  private knownKeys: () => string[];

  private runs = new Map<string, AbortController>();
  private queue: { id: string; port: ModelPort }[] = [];
  private live = new Map<string, Record<string, string>>();
  private liveListeners = new Set<() => void>();
  private liveTimer: ReturnType<typeof setTimeout> | null = null;
  private idle: Promise<void>[] = [];

  constructor(o: RunnerOptions) {
    this.store = o.store;
    this.tools = o.tools;
    this.power = o.power ?? (() => "medium");
    const par = o.maxParallelSteps ?? 2;
    this.maxParallel = typeof par === "function" ? par : () => par;
    this.maxTasks = o.maxConcurrentTasks ?? 1;
    this.sleep = o.sleep ?? abortableSleep;
    this.now = o.now ?? Date.now;
    this.makeId = o.makeId ?? (() => crypto.randomUUID());
    this.knownKeys = o.knownKeys ?? (() => []);
  }

  // ------------------------------------------------------------ public controls

  /** After loading: tasks that were mid-run when DevSpace closed are marked interrupted, never silently continued. */
  recover() {
    for (const t of this.store.list()) {
      if (!ACTIVE.includes(t.status)) continue;
      this.update(t.id, (x) => ({
        ...x,
        status: "interrupted",
        plan: x.plan.map((s) => (s.status === "running" ? { ...s, status: "pending" } : s)),
        calls: x.calls.map((c) => (c.status === "running" ? { ...c, status: "unknown" } : c)),
      }), ["status", "DevSpace was closed or reloaded while this task ran. Resume continues from the last completed step; actions that may already have happened will ask before running again."]);
    }
  }

  create(input: NewTask, port: ModelPort): string {
    const now = this.now();
    const id = this.makeId();
    const goal = input.goal.trim();
    this.store.put({
      id,
      title: input.title ?? (goal.replace(/\s+/g, " ").slice(0, 56) || "New task"),
      mode: input.mode,
      tools: input.tools,
      folder: input.folder,
      subagents: input.subagents || undefined,
      status: "planning",
      messages: [{ role: "user", content: goal, at: now, attachments: input.attachments?.length ? input.attachments : undefined }],
      plan: [],
      planVersion: 0,
      replans: 0,
      calls: [],
      approvals: [],
      deliverables: [],
      history: [{ at: now, type: "status", text: "Task created. Planning." }],
      created: now,
      updated: now,
    });
    this.enqueue(id, port);
    return id;
  }

  /** A follow-up instruction or an answer to the planner's question. Completed work is kept; the rest is re-planned. */
  send(id: string, text: string, port: ModelPort, attachments?: Attachment[]) {
    const t = this.store.get(id);
    if (!t || this.isBusy(id)) return;
    this.update(id, (x) => ({
      ...x,
      status: "planning",
      error: undefined,
      replanReason: x.status === "awaiting_input" ? undefined : `the user added new instructions: ${text.slice(0, 300)}`,
      plan: x.plan.filter((s) => s.status === "done"),
      approvals: x.approvals.map((a) => (a.status === "pending" ? { ...a, status: "denied" } : a)), // superseded by the new instructions
      messages: [...x.messages, { role: "user", content: text, at: this.now(), attachments: attachments?.length ? attachments : undefined }],
    }), ["status", "New instructions. Planning the remaining work."]);
    this.enqueue(id, port);
  }

  approvePlan(id: string, port: ModelPort) {
    if (this.store.get(id)?.status !== "awaiting_plan_approval") return;
    this.update(id, (x) => ({ ...x, status: "running" }), ["status", "Plan approved."]);
    this.enqueue(id, port);
  }

  decideApproval(id: string, approvalId: string, allow: boolean, always: boolean, port: ModelPort) {
    const t = this.store.get(id);
    const a = t?.approvals.find((x) => x.id === approvalId);
    if (!t || !a || a.status !== "pending") return;
    this.update(id, (x) => ({
      ...x,
      approvals: x.approvals.map((y) => (y.id === approvalId ? { ...y, status: allow ? "approved" : "denied", always: allow && always } : y)),
      plan: x.plan.map((s) => (s.id === a.stepId && s.status === "waiting" ? { ...s, status: "pending" } : s)), // the step continues from its checkpoint
      status: x.status === "waiting_approval" ? "running" : x.status,
    }), ["approval_decision", `${allow ? "Allowed" : "Denied"}: ${a.preview}${allow && always ? " (for this task)" : ""}`, a.stepId]);
    if (this.store.get(id)?.status === "running") this.enqueue(id, port);
  }

  pause(id: string) {
    const t = this.store.get(id);
    if (!t || FINISHED.includes(t.status)) return;
    this.queue = this.queue.filter((q) => q.id !== id);
    this.update(id, (x) => ({ ...x, status: "paused", plan: x.plan.map((s) => (s.status === "running" ? { ...s, status: "pending" } : s)) }), ["status", "Paused."]);
    this.runs.get(id)?.abort(new Stop("paused"));
  }

  /** Continue a paused, interrupted or failed task from its last checkpoint. */
  resume(id: string, port: ModelPort) {
    const t = this.store.get(id);
    if (!t || this.isBusy(id) || !["paused", "interrupted", "failed"].includes(t.status)) return;
    const next = t.plan.length === 0 ? "planning" : planFinished(t.plan) ? "verifying" : "running";
    this.update(id, (x) => ({
      ...x,
      status: next,
      error: undefined,
      plan: x.plan.map((s) => (s.status === "failed" ? { ...s, status: "pending", retries: 0, error: undefined, transcript: [] } : s)),
    }), ["status", "Resumed."]);
    this.enqueue(id, port);
  }

  cancel(id: string) {
    const t = this.store.get(id);
    if (!t || FINISHED.includes(t.status)) return;
    this.queue = this.queue.filter((q) => q.id !== id);
    this.update(id, (x) => ({
      ...x,
      status: "cancelled",
      plan: x.plan.map((s) => (["pending", "running", "waiting"].includes(s.status) ? { ...s, status: "cancelled" } : s)),
      approvals: x.approvals.map((a) => (a.status === "pending" ? { ...a, status: "denied" } : a)),
    }), ["status", "Cancelled by the user."]);
    this.runs.get(id)?.abort(new Stop("cancelled"));
  }

  /** A fresh copy of the task's goal and plan, waiting for approval to run. */
  duplicate(id: string): string | null {
    const t = this.store.get(id);
    if (!t) return null;
    const now = this.now();
    const copy: Task = {
      ...t,
      id: this.makeId(),
      title: `${t.title} (copy)`,
      status: t.plan.length ? "awaiting_plan_approval" : "awaiting_input",
      messages: t.messages.filter((m) => m.role === "user"),
      plan: t.plan.map((s) => ({ ...s, status: "pending", output: undefined, error: undefined, retries: 0, startedAt: undefined, finishedAt: undefined, transcript: [] })),
      replans: 0,
      calls: [],
      approvals: [],
      deliverables: [],
      history: [{ at: now, type: "status", text: `Copied from "${t.title}".` }],
      error: undefined,
      replanReason: undefined,
      legacy: undefined,
      created: now,
      updated: now,
    };
    this.store.put(copy);
    return copy.id;
  }

  /** Change how a task runs from now on (check-in or autonomous, and which tools it may use). */
  configure(id: string, change: { mode?: Mode; tools?: string[]; folder?: Task["folder"] | null; subagents?: boolean }) {
    const t = this.store.get(id);
    if (!t) return;
    const mode = change.mode ?? t.mode;
    const tools = change.tools ?? t.tools;
    const folder = change.folder === undefined ? t.folder : change.folder ?? undefined;
    const subagents = change.subagents ?? !!t.subagents;
    if (mode === t.mode && tools.join() === t.tools.join() && folder?.rootId === t.folder?.rootId && subagents === !!t.subagents) return;
    this.update(id, (x) => ({ ...x, mode, tools, folder, subagents: subagents || undefined }), ["note", `Now ${mode === "auto" ? "autonomous" : "checking in"}; tools: ${tools.join(", ") || "none"}${folder ? `; folder: ${folder.name}` : ""}${subagents ? "; specialists on (from the next plan)" : ""}.`]);
  }

  /** Stops everything without recording anything (used when the account is deleted). */
  shutdown() {
    this.queue = [];
    for (const ctrl of this.runs.values()) ctrl.abort(new Stop("shutdown"));
  }

  remove(id: string) {
    this.cancel(id);
    this.store.remove(id);
  }

  isBusy = (id: string) => this.runs.has(id) || this.queue.some((q) => q.id === id);
  isQueued = (id: string) => !this.runs.has(id) && this.queue.some((q) => q.id === id);

  /** Text the model is writing right now, per step ("plan" while planning). Not persisted. */
  liveText = (id: string): Record<string, string> | undefined => this.live.get(id);
  subscribeLive = (listener: () => void) => {
    this.liveListeners.add(listener);
    return () => void this.liveListeners.delete(listener);
  };

  /** Resolves when no task is running or queued (used by tests). */
  async settled() {
    while (this.idle.length) await Promise.allSettled([...this.idle]);
  }

  // ------------------------------------------------------------ queue

  private enqueue(id: string, port: ModelPort) {
    if (this.isBusy(id)) return;
    this.queue.push({ id, port });
    this.pump();
  }

  private pump() {
    while (this.runs.size < this.maxTasks && this.queue.length) {
      const { id, port } = this.queue.shift()!;
      const ctrl = new AbortController();
      this.runs.set(id, ctrl);
      const run = this.drive(id, port, ctrl.signal).finally(() => {
        this.runs.delete(id);
        this.live.delete(id);
        this.emitLive();
        this.idle = this.idle.filter((p) => p !== run);
        this.pump();
      });
      this.idle.push(run);
    }
  }

  private async drive(id: string, port: ModelPort, signal: AbortSignal) {
    try {
      for (let guard = 0; guard < 500 && !signal.aborted; guard++) {
        const t = this.store.get(id);
        if (!t) return;
        if (t.status === "planning") await this.plan(t, port, signal);
        else if (t.status === "running") {
          if (!(await this.advance(t, port, signal))) return;
        } else if (t.status === "verifying") this.verify(t);
        else return; // waiting for the user, paused or finished
      }
    } catch (e) {
      if (signal.aborted) return; // pause and cancel already recorded the new status
      const err = classifyError(e);
      this.update(id, (x) => ({ ...x, status: "failed", error: err, plan: x.plan.map((s) => (s.status === "running" ? { ...s, status: "pending" } : s)) }), ["error", err.message]);
    }
  }

  // ------------------------------------------------------------ plan

  /** Long tasks: summarize the older conversation with the light model, so prompts stay within the budget. */
  private async compact(taskId: string, port: ModelPort, signal: AbortSignal) {
    const t = this.store.get(taskId);
    if (!t) return;
    const budget = port.budget ?? UNKNOWN_BUDGET;
    const text = conversation(t).map((m) => m.content).join("\n\n");
    if (estimateTokens(text) < budget * 0.4) return;
    const from = t.summary?.upTo ?? 0;
    const upTo = t.messages.length - 2;
    if (upTo <= from) return;
    let summary = "";
    try {
      for await (const chunk of (port.light ?? port).stream(summaryPrompt(t.messages.slice(from, upTo).map((m) => `${m.role === "user" ? "User" : "Cowork"}: ${shorten(m.content, 4000)}`).join("\n\n"), t.summary?.text), signal)) summary = joinChunk(summary, chunk);
    } catch {
      return; // the prompt is still fitted to the budget below
    }
    if (summary.trim()) this.update(taskId, (x) => ({ ...x, summary: { upTo, text: summary.trim() } }), ["note", "Summarized the earlier conversation to fit the model's context."]);
  }

  private async plan(t: Task, port: ModelPort, signal: AbortSignal) {
    await this.compact(t.id, port, signal);
    t = this.store.get(t.id) ?? t;
    port = port.plan ?? port; // a separate planning model, when routing chose one
    const tools = this.tools.usable(t.tools);
    const keep = t.plan.filter((s) => s.status === "done");
    const direct = directStep(t, tools.map((x) => x.name));
    if (direct) {
      this.update(t.id, (x) => ({ ...x, plan: [...keep, direct], planVersion: x.planVersion + 1, replanReason: undefined, status: "running" }), ["plan", "A direct question: answering in one step."]);
      return;
    }
    const quick = !this.careful();
    const messages = planPrompt(t, tools, this.power(), t.replanReason);
    let text = await this.model(t.id, "plan", port, messages, signal, "main", quick);
    this.check(signal);
    let parsed = parsePlan(text, tools.map((x) => x.name), keep, t.mode, !!t.subagents);
    if ("error" in parsed) {
      // one corrective attempt, with the problem spelled out
      text = await this.model(t.id, "plan", port, [...messages, { role: "assistant", content: text }, { role: "user", content: `${parsed.error} Answer again using exactly the <plan><step id=".." tools=".." after="..">..</step></plan> format.` }], signal, "main", quick);
      this.check(signal);
      parsed = parsePlan(text, tools.map((x) => x.name), keep, t.mode, !!t.subagents);
    }
    if ("question" in parsed) {
      this.update(t.id, (x) => ({ ...x, status: "awaiting_input", messages: [...x.messages, { role: "assistant", content: parsed.question, at: this.now() }] }), ["question", "Waiting for your answer before planning."]);
      return;
    }
    if ("error" in parsed) {
      this.update(t.id, (x) => ({ ...x, status: "failed", error: { code: "plan", message: `Planning failed: ${parsed.error}`, recoverable: true } }), ["error", `Planning failed: ${parsed.error}`]);
      return;
    }
    const replan = t.planVersion > 0;
    const steps = parsed.steps;
    const status = t.mode === "ask" ? "awaiting_plan_approval" : "running";
    this.update(t.id, (x) => ({
      ...x,
      plan: [...keep, ...steps],
      planVersion: x.planVersion + 1,
      replans: replan ? x.replans + 1 : x.replans,
      replanReason: undefined,
      status,
    }), [replan ? "replan" : "plan", `${replan ? "Re-planned" : "Planned"} ${steps.length} step${steps.length === 1 ? "" : "s"}${status === "awaiting_plan_approval" ? ". Waiting for your approval." : "."}`], ...parsed.notes.map((n): [EventType, string] => ["note", n]));
  }

  // ------------------------------------------------------------ execute

  /** Runs the next ready step(s). Returns false when the task has to wait or stop. */
  private async advance(t: Task, port: ModelPort, signal: AbortSignal): Promise<boolean> {
    if (t.approvals.some((a) => a.status === "pending")) {
      this.update(t.id, (x) => ({ ...x, status: "waiting_approval" }));
      return false;
    }
    const failed = t.plan.find((s) => s.status === "failed");
    if (failed) {
      if (t.replans >= MAX_REPLANS) {
        const message = `Step "${failed.description}" failed: ${failed.error ?? "unknown error"}. Re-planning did not help.`;
        this.update(t.id, (x) => ({ ...x, status: "failed", error: { code: "step", message, recoverable: true } }), ["error", message]);
        return false;
      }
      const blocked = blockedSteps(t.plan).length;
      this.update(t.id, (x) => ({
        ...x,
        status: "planning",
        replanReason: `step ${failed.id} ("${failed.description}") failed: ${failed.error ?? "unknown error"}`,
        plan: x.plan.filter((s) => s.status === "done"), // completed results are kept; everything else is planned again
      }), ["replan", `Step ${failed.id} failed${blocked ? ` (blocking ${blocked} later step${blocked === 1 ? "" : "s"})` : ""}, so the remaining work will be re-planned.`]);
      return true;
    }
    if (planFinished(t.plan)) {
      this.update(t.id, (x) => ({ ...x, status: "verifying" }));
      return true;
    }
    const batch = nextBatch(t.plan, (name) => this.tools.get(name)?.risk === "read", Math.max(1, this.maxParallel()), (name) => this.tools.get(name)?.resource);
    if (!batch.length) {
      const message = "No step can run: the plan's dependencies are stuck.";
      this.update(t.id, (x) => ({ ...x, status: "failed", error: { code: "stuck", message, recoverable: false } }), ["error", message]);
      return false;
    }
    await Promise.all(batch.map((s) => this.executeStep(t.id, s.id, port, signal)));
    const after = this.store.get(t.id);
    return !!after && after.status === "running";
  }

  private async executeStep(taskId: string, stepId: string, port: ModelPort, taskSignal: AbortSignal) {
    // Each step has its own stop, on top of the task's pause and cancel.
    const own = new AbortController();
    const key = `${taskId}:${stepId}`;
    this.stepRuns.set(key, own);
    const signal = AbortSignal.any([taskSignal, own.signal]);
    try {
      await this.runStep(taskId, stepId, port, signal);
    } catch (e) {
      if (taskSignal.aborted || !own.signal.aborted) throw e;
      // Stopped by the user: this step fails for good; the rest is re-planned without it.
      this.clearLive(taskId, stepId);
      this.updateStep(taskId, stepId, (s) => ({ ...s, status: "failed", retries: MAX_STEP_RETRIES, error: "Stopped by you.", finishedAt: this.now() }), ["step_failed", "Stopped by you."]);
    } finally {
      this.stepRuns.delete(key);
    }
  }

  /** Stops one running step (a specialist), leaving the rest of the task running. */
  stopStep(taskId: string, stepId: string) {
    this.stepRuns.get(`${taskId}:${stepId}`)?.abort(new Stop("step stopped"));
  }

  private async runStep(taskId: string, stepId: string, port: ModelPort, signal: AbortSignal) {
    await this.compact(taskId, port, signal);
    this.updateStep(taskId, stepId, (s) => ({ ...s, status: "running", startedAt: s.startedAt ?? this.now() }), ["step_start", this.step(taskId, stepId)?.description ?? stepId]);
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const t = this.store.get(taskId)!;
      const step = t.plan.find((s) => s.id === stepId)!;
      const tools = this.tools.usable(toolsFor(t, step)); // a specialist gets only its role's tools
      let reply: string;
      const last = step.transcript[step.transcript.length - 1];
      if (last?.role === "assistant" && typeof last.content === "string") {
        reply = last.content; // resuming: this reply's tool calls were not all answered yet
      } else {
        const messages = step.agent ? specialistMessages(t, step, tools, this.power()) : stepMessages(t, step, tools, this.power());
        reply = await this.model(taskId, stepId, port, messages, signal, step.agent ?? "main", step.tools.length > 0 && !this.careful());
        this.check(signal);
        this.updateStep(taskId, stepId, (s) => ({ ...s, transcript: [...s.transcript, { role: "assistant", content: reply }] }));
      }
      const parsed = parseStepReply(reply);
      const refused: string[] = [];
      for (const d of parsed.deliverables) {
        const cur = this.store.get(taskId)!;
        const why = this.mayWrite(cur, step, d.name);
        if (why) { refused.push(why); continue; }
        const { deliverables, event } = upsertDeliverable(cur, d, stepId, this.now());
        if (event) this.update(taskId, (x) => ({ ...x, deliverables }), [event.type, event.text, stepId]);
      }
      if (refused.length) {
        this.updateStep(taskId, stepId, (s) => ({ ...s, transcript: [...s.transcript, { role: "user", content: `Not saved: ${refused.join(" ")}` }] }), ["note", refused.join(" ")]);
        continue;
      }
      if (parsed.calls.length) {
        const outcome = await this.runCalls(taskId, stepId, parsed.calls.slice(0, MAX_CALLS_PER_REPLY), signal);
        this.check(signal);
        if (outcome === "waiting") {
          this.updateStep(taskId, stepId, (s) => ({ ...s, status: "waiting" }));
          this.update(taskId, (x) => ({ ...x, status: "waiting_approval" }));
          return;
        }
        this.updateStep(taskId, stepId, (s) => ({ ...s, transcript: [...s.transcript, { role: "user", content: outcome + wrapUp(round) }] }));
        continue;
      }
      const latest = this.store.get(taskId)!;
      const verdict = assessStep(step, parsed, latest.calls, tools.map((x) => x.name));
      if (verdict.done && step.agent === "reviewer") {
        // The reviewer's verdict is required and acted on, not just recorded.
        const review = reviewVerdict(reply);
        if (!review) {
          this.updateStep(taskId, stepId, (s) => ({ ...s, transcript: [...s.transcript, { role: "user", content: 'Give your verdict: <review verdict="pass">...</review> or <review verdict="fail">what must be fixed</review>, then <step_result>.' }] }));
          continue;
        }
        if (!review.pass && this.sendBack(taskId, step, review.feedback)) return;
        if (!review.pass) this.event(taskId, "note", `The Reviewer still found problems after ${MAX_REWORKS} rounds of fixes: ${review.feedback.slice(0, 300)} The final check decides whether the task is complete.`, stepId);
      }
      if (verdict.done) {
        this.updateStep(taskId, stepId, (s) => ({ ...s, status: "done", output: verdict.output, error: undefined, finishedAt: this.now() }), ["step_done", verdict.output.slice(0, 200)]);
        this.clearLive(taskId, stepId);
        return;
      }
      this.updateStep(taskId, stepId, (s) => ({ ...s, transcript: [...s.transcript, { role: "user", content: verdict.feedback + wrapUp(round) }] }), ["note", verdict.feedback]);
    }
    this.failStep(taskId, stepId, `The step did not finish within ${MAX_TOOL_ROUNDS} rounds.`);
  }

  private failStep(taskId: string, stepId: string, error: string) {
    const step = this.step(taskId, stepId);
    if (!step) return;
    this.clearLive(taskId, stepId);
    if (step.retries < MAX_STEP_RETRIES) {
      this.updateStep(taskId, stepId, (s) => ({ ...s, status: "pending", retries: s.retries + 1, error, input: `An earlier attempt failed: ${error} Try a different approach.`, transcript: [] }), ["retry", `Retrying (${step.retries + 1}/${MAX_STEP_RETRIES}): ${error}`]);
    } else {
      this.updateStep(taskId, stepId, (s) => ({ ...s, status: "failed", error, finishedAt: this.now() }), ["step_failed", error]);
    }
  }

  /** Executes the calls of one reply. Returns the observation for the model, or "waiting" when the user must approve one. */
  /** Why a step may not write this file now, or null. Specialists that don't write files can't; a file another running step is writing is theirs until they finish. */
  private mayWrite(t: Task, step: Step, name: string): string | null {
    if (step.agent && !ROLES[step.agent].writes) return `The ${ROLES[step.agent].label} does not write files; describe the content in <step_result> instead.`;
    const d = t.deliverables.find((x) => x.name === name);
    const owner = d?.versions[d.versions.length - 1]?.stepId;
    const other = owner && owner !== step.id ? t.plan.find((s) => s.id === owner && (s.status === "running" || s.status === "waiting")) : undefined;
    return other ? `${name} is being written by step ${other.id}${other.agent ? ` (${ROLES[other.agent].label})` : ""}; write a different file or leave it to that step.` : null;
  }

  /** A failed review sends the reviewed steps back once, with the reviewer's feedback, and reviews again after. */
  private sendBack(taskId: string, review: Step, feedback: string): boolean {
    const t = this.store.get(taskId)!;
    if ((t.reworks ?? 0) >= MAX_REWORKS) return false;
    const targets = t.plan.filter((s) => review.dependsOn.includes(s.id) && s.status === "done" && s.agent !== "reviewer");
    if (!targets.length) return false;
    this.update(taskId, (x) => ({
      ...x,
      reworks: (x.reworks ?? 0) + 1,
      plan: x.plan.map((s) =>
        targets.some((r) => r.id === s.id) ? { ...s, status: "pending", input: `The reviewer found problems. Fix them: ${feedback}`, transcript: [], output: undefined }
          : s.id === review.id ? { ...s, status: "pending", transcript: [] } : s),
    }), ["note", `Reviewer sent ${targets.map((s) => s.id).join(", ")} back: ${feedback.slice(0, 200)}`]);
    this.clearLive(taskId, review.id);
    return true;
  }

  private async runCalls(taskId: string, stepId: string, calls: ParsedCall[], signal: AbortSignal): Promise<string> {
    const lines: string[] = [];
    // Lookups next to each other run at the same time; anything that changes something, or shares one browser, goes alone.
    const together = (c: ParsedCall) => {
      const tool = this.tools.get(c.tool);
      return !c.error && tool?.risk === "read" && !tool.serviceGated && !tool.resource;
    };
    for (let i = 0; i < calls.length;) {
      const group = [calls[i++]];
      const keys = new Set([callKey(group[0].tool, group[0].args)]);
      while (i < calls.length && together(group[0]) && together(calls[i]) && !keys.has(callKey(calls[i].tool, calls[i].args))) {
        keys.add(callKey(calls[i].tool, calls[i].args));
        group.push(calls[i++]);
      }
      const results = await Promise.all(group.map((c) => this.runCall(taskId, stepId, c, signal)));
      if (results.includes(WAITING)) return WAITING;
      lines.push(...results);
    }
    return `Tool results:\n\n${lines.join("\n\n")}`;
  }

  /** One call: checked, approved where needed, run once. Returns what the model is told, or WAITING for the user. */
  private async runCall(taskId: string, stepId: string, call: ParsedCall, signal: AbortSignal): Promise<string> {
    const t = this.store.get(taskId)!;
    const tool = this.tools.get(call.tool);
    if (call.error) return observation(call, `ERROR: ${call.error}`);
    const own = t.plan.find((s) => s.id === stepId);
    if (!tool || !(own ? toolsFor(t, own) : t.tools).includes(call.tool)) return observation(call, own?.agent ? `ERROR: the ${ROLES[own.agent].label} may not use ${call.tool}.` : "ERROR: this tool is not available in this task.");
    const why = tool.unavailable();
    if (why) return observation(call, `ERROR: unavailable: ${why}`);
    const bad = checkArgs(tool, call.args);
    if (bad) return observation(call, `ERROR: ${bad}`);

    const key = callKey(call.tool, call.args);
    const prior = [...t.calls].reverse().find((c) => c.key === key && c.stepId === stepId);
    if (prior?.status === "ok" && prior.result) {
      return observation(call, prior.result); // never repeat a call that already succeeded
    }
    const uncertain = prior?.status === "unknown" && tool.risk !== "read";
    // An action the local service held for the user: wait for the answer, then run it once with that approval.
    const held = [...t.approvals].reverse().find((a) => a.stepId === stepId && a.serviceApproval && callKey(a.tool, a.args) === key);
    if (held?.status === "pending") return "waiting";
    if (held?.status === "denied") {
      return observation(call, "ERROR: the user denied this action. Do not try it again; continue without it or explain what is missing.");
    }
    // Service-gated tools: the service decides per action (and asks), so the engine doesn't ask a second time.
    const decision = uncertain ? "ask" : tool.serviceGated ? "allow" : decide(tool.risk, t.mode, tool.name, t.approvals);
    if (decision === "deny") return observation(call, "ERROR: not permitted.");
    if (decision === "ask") {
      const approval = [...t.approvals].reverse().find((a) => a.stepId === stepId && callKey(a.tool, a.args) === key);
      if (!approval) {
        const preview = tool.preview?.(call.args) ?? `${tool.name} ${JSON.stringify(call.args)}`;
        this.update(taskId, (x) => ({
          ...x,
          approvals: [...x.approvals, { id: this.makeId(), stepId, tool: tool.name, args: call.args, preview, risk: tool.risk, note: uncertain ? "This may already have run before DevSpace was closed." : undefined, status: "pending", at: this.now() }],
        }), ["approval_request", `Needs your approval: ${preview}`, stepId]);
        return "waiting";
      }
      if (approval.status === "pending") return "waiting";
      if (approval.status === "denied") {
        return observation(call, "ERROR: the user denied this action. Do not try it again; continue without it or explain what is missing.");
      }
    }
    const result = await this.execute(taskId, stepId, tool, call, key, signal, held?.status === "approved" ? held.serviceApproval : undefined);
    if (result.error?.code === "held") return "waiting";
    return observation(call, result);
  }

  private async execute(taskId: string, stepId: string, tool: Tool, call: ParsedCall, key: string, signal: AbortSignal, approval?: string): Promise<ToolResult> {
    this.check(signal); // never start a tool after pause or cancel
    const id = this.makeId();
    const startedAt = this.now();
    this.update(taskId, (x) => ({ ...x, calls: [...x.calls, { id, key, stepId, tool: tool.name, args: call.args, status: "running", startedAt }] }), ["tool_call", tool.preview?.(call.args) ?? `${tool.name} ${JSON.stringify(call.args)}`, stepId]);
    let result: ToolResult;
    try {
      result = await tool.run(call.args, { signal, taskId, approval });
      result = { ...result, text: redactSecrets(result.text, this.knownKeys()).text }; // keys never enter the task
      // Documents made with the create_document tool become deliverables, validated like any other.
      const doc = (result.data as { deliverable?: RawDeliverable } | undefined)?.deliverable;
      if (result.ok && doc) {
        const { deliverables, event } = upsertDeliverable(this.store.get(taskId)!, { ...doc, complete: true }, stepId, this.now());
        if (event) this.update(taskId, (x) => ({ ...x, deliverables }), [event.type, event.text, stepId]);
      }
    } catch (e) {
      if (signal.aborted) throw e;
      const ap = heldBy(e);
      if (ap) {
        // The local service is holding this exact action for the user's approval: ask in the task, wait.
        this.update(taskId, (x) => ({
          ...x,
          calls: x.calls.filter((c) => c.id !== id),
          approvals: [...x.approvals, { id: this.makeId(), stepId, tool: tool.name, args: call.args, preview: ap.summary ? `${ap.summary}${ap.reason ? ` (${ap.reason})` : ""}` : (tool.preview?.(call.args) ?? tool.name), risk: "external", serviceApproval: ap.id, status: "pending", at: this.now() }],
        }), ["approval_request", `Needs your approval: ${ap.summary ?? tool.name}`, stepId]);
        return { ok: false, text: "Waiting for the user's approval.", error: { code: "held", message: "Waiting for approval", recoverable: true } };
      }
      const error = classifyError(e);
      result = { ok: false, text: error.message, error };
    }
    this.update(taskId, (x) => ({
      ...x,
      calls: lighten(x.calls.map((c) => (c.id === id ? { ...c, status: result.ok ? "ok" : "error", result, finishedAt: this.now() } : c))),
    }), ["tool_result", `${tool.name}: ${result.ok ? "ok" : `error: ${result.error?.message ?? result.text}`}`.slice(0, 300), stepId]);
    return result;
  }

  // ------------------------------------------------------------ verify and deliver

  /** Completion depends on execution results, not on what the model says. */
  private verify(t: Task) {
    const unfinished = t.plan.filter((s) => s.status !== "done" && s.status !== "skipped");
    if (unfinished.length) {
      this.update(t.id, (x) => ({ ...x, status: "running" }));
      return;
    }
    const problems = verifyDeliverables(t.deliverables);
    if (!problems.length) {
      this.update(t.id, (x) => ({ ...x, status: "completed", messages: [...x.messages, { role: "assistant", content: summary(x), at: this.now() }] }), ["verify", `Verified: ${t.plan.length} step(s) done${t.deliverables.length ? `, ${t.deliverables.length} deliverable(s) valid` : ""}.`], ["status", "Completed."]);
      return;
    }
    // Send each broken deliverable back to the step that wrote it, within the retry limit.
    const owners = new Set(t.deliverables.filter((d) => !d.complete || d.problems.length).map((d) => d.versions[d.versions.length - 1]?.stepId).filter(Boolean));
    const retryable = t.plan.filter((s) => owners.has(s.id) && s.retries < MAX_STEP_RETRIES);
    if (!retryable.length) {
      const message = `Deliverables failed verification: ${problems.join("; ")}`;
      this.update(t.id, (x) => ({ ...x, status: "failed", error: { code: "verify", message, recoverable: true } }), ["verify", message]);
      return;
    }
    const ids = new Set(retryable.map((s) => s.id));
    this.update(t.id, (x) => ({
      ...x,
      status: "running",
      plan: x.plan.map((s) => (ids.has(s.id) ? { ...s, status: "pending", retries: s.retries + 1, input: `Fix these problems in your deliverables: ${problems.join("; ")}`, transcript: [] } : s)),
    }), ["verify", `Verification found problems; sending them back: ${problems.join("; ")}`]);
  }

  // ------------------------------------------------------------ model calls, state helpers

  private async model(taskId: string, liveKey: string, port: ModelPort, messages: ApiMsg[], signal: AbortSignal, owner = "main", quick = false): Promise<string> {
    for (let attempt = 0; ; attempt++) {
      let text = "";
      let reported: { input: number | null; output: number | null } | null = null;
      try {
        for await (const chunk of port.stream(fitMessages(messages, port.budget ?? UNKNOWN_BUDGET).messages, signal, { quick, onUsage: (u) => { reported = u; } })) {
          text = joinChunk(text, chunk);
          this.setLive(taskId, liveKey, text);
        }
        const got = reported;
        this.update(taskId, (x) => ({ ...x, usage: { ...x.usage, [owner]: addUsage(x.usage?.[owner], got) } }));
        return text;
      } catch (e) {
        if (signal.aborted) throw e;
        const err = classifyError(e);
        if (!err.recoverable || attempt >= MODEL_RETRIES) throw e;
        const wait = backoff(attempt);
        this.event(taskId, "retry", `${err.message} Retrying in ${Math.round(wait / 1000)} s (${attempt + 1}/${MODEL_RETRIES}).`);
        await this.sleep(wait, signal);
      }
    }
  }

  /** High and Max: the user asked for depth, so nothing skips its thinking. Below that, planning and lookups do. */
  private careful = () => this.power() === "high" || this.power() === "max";

  /** After pause or cancel, stop before touching state again. */
  private check(signal: AbortSignal) {
    if (signal.aborted) throw signal.reason ?? new Stop("stopped");
  }

  private step = (taskId: string, stepId: string) => this.store.get(taskId)?.plan.find((s) => s.id === stepId);

  private update(id: string, change: (t: Task) => Task, ...events: ([EventType, string] | [EventType, string, string | undefined])[]) {
    const t = this.store.get(id);
    if (!t) return;
    const now = this.now();
    const next = change(t);
    const added: HistoryEvent[] = events.map(([type, text, stepId]) => ({ at: now, type, text, stepId }));
    this.store.put({ ...next, updated: now, history: added.length ? [...next.history, ...added].slice(-HISTORY_LIMIT) : next.history });
  }

  private updateStep(taskId: string, stepId: string, change: (s: Step) => Step, event?: [EventType, string]) {
    this.update(taskId, (t) => ({ ...t, plan: t.plan.map((s) => (s.id === stepId ? change(s) : s)) }), ...(event ? [[event[0], event[1], stepId] as [EventType, string, string]] : []));
  }

  private event(taskId: string, type: EventType, text: string, stepId?: string) {
    this.update(taskId, (t) => t, [type, text, stepId]);
  }

  private setLive(taskId: string, key: string, text: string) {
    this.live.set(taskId, { ...this.live.get(taskId), [key]: text });
    if (!this.liveTimer) this.liveTimer = setTimeout(() => this.emitLive(), 50);
  }

  private clearLive(taskId: string, key: string) {
    const cur = this.live.get(taskId);
    if (!cur || !(key in cur)) return;
    const next = { ...cur };
    delete next[key];
    this.live.set(taskId, next);
    this.emitLive();
  }

  private emitLive() {
    if (this.liveTimer) clearTimeout(this.liveTimer);
    this.liveTimer = null;
    this.liveListeners.forEach((l) => l());
  }
}

/** The completion message is built from what actually happened, not written by the model. */
function summary(t: Task): string {
  const ran = new Map<string, number>();
  for (const c of t.calls) if (c.status === "ok") ran.set(c.tool, (ran.get(c.tool) ?? 0) + 1);
  const tools = [...ran].map(([name, n]) => `${name} ×${n}`).join(", ");
  const files = t.deliverables.map((d) => `**${d.name}** (${d.type}, v${d.versions.length}${d.sources.length ? `, ${d.sources.length} cited source${d.sources.length === 1 ? "" : "s"}` : ""})`);
  const last = [...t.plan].reverse().find((s) => s.status === "done")?.output ?? "";
  return [
    `Completed ${t.plan.length} step${t.plan.length === 1 ? "" : "s"}${tools ? ` using ${tools}` : " without tools"}.`,
    files.length ? `Deliverables: ${files.join(", ")}.` : "",
    last,
  ].filter(Boolean).join("\n\n");
}

export { latestContent };

/** The approval record of an action the local service is holding for the user, if this error is one. */
function heldBy(e: unknown): { id: string; summary?: string; reason?: string } | null {
  const ap = (e as { details?: { approval?: { id?: unknown; summary?: unknown; reason?: unknown } } } | null)?.details?.approval;
  return ap && typeof ap.id === "string" ? { id: ap.id, summary: typeof ap.summary === "string" ? ap.summary : undefined, reason: typeof ap.reason === "string" ? ap.reason : undefined } : null;
}

const HEAVY = 100_000; // characters of result data (a screenshot is 300-450k)
const KEEP_HEAVY = 3;
/** Long tasks: only the newest few large results (screenshots) keep their data, so stored tasks don't grow without bound. */
export function lighten(calls: Task["calls"]): Task["calls"] {
  let kept = 0;
  const out = [...calls];
  for (let i = out.length - 1; i >= 0; i--) {
    const r = out[i].result;
    if (!r || r.data === undefined) continue;
    const size = typeof r.data === "string" ? r.data.length : JSON.stringify(r.data).length;
    if (size <= HEAVY) continue;
    if (kept++ < KEEP_HEAVY) continue;
    out[i] = { ...out[i], result: { ...r, data: undefined, text: `${r.text}\n(Its large data, such as a screenshot, is no longer stored.)` } };
  }
  return out;
}
