// Task planner: turns a goal into a structured, validated plan (and re-plans after failures or new instructions).
import { POWER_PROMPT, type Power } from "../models";
import type { ApiMsg } from "../stream";
import { todayLine } from "../today";
import { describeTools, type Tool } from "./tools";
import type { Mode, Step, Task } from "./types";
import { linksIn, researchLevel } from "../research";
import { isRole, MIN_TEAM_STEPS, ROLES, teamPrompt } from "./agents";

export const MAX_STEPS = 8;

export type PlanResult = { steps: Step[]; notes: string[] } | { question: string } | { error: string };

export function planPrompt(task: Task, tools: Tool[], power: Power, reason?: string): ApiMsg[] {
  const done = task.plan.filter((s) => s.status === "done");
  const system = [
    `You are the planner of DevSpace Cowork, an agent that completes a user's goal by executing steps with tools, observing real results, and delivering files.`,
    todayLine(),
    `Available tools:\n${describeTools(tools)}`,
    `Answer with a plan in exactly this format:
<plan>
<step id="s1" tools="web_search" after="">Find current sources about the topic</step>
<step id="s2" tools="" after="s1">Write report.md summarising the findings with citations</step>
</plan>
Rules: use as few steps as the goal really needs: 1 or 2 for most goals, never more than ${MAX_STEPS}. Every step costs the user time, so never add steps for outlining, reviewing, formatting or summarising; do that inside the step that writes. Lookups that don't need each other have an empty "after", so they run at the same time. Each step is one concrete action with a checkable result. "after" lists the ids of steps it needs. Only use the tools listed above; leave tools empty for thinking and writing steps. Steps that need facts from the world must use a tool; if no tool can get them, plan to state the assumption instead. If the user wants a file, the final step writes it and names it; if they want an answer or explanation, the final step gives it in full, without a file.`,
    task.subagents ? teamPrompt() : "",
    task.mode === "ask"
      ? `CHECK-IN MODE: if the goal is ambiguous in a way that changes the result, ask instead of planning, with at most two short questions: <question>...</question>`
      : `AUTONOMOUS MODE: make reasonable assumptions and plan the whole task.`,
    POWER_PROMPT[power],
  ].filter(Boolean).join("\n\n");

  const context: string[] = [];
  if (done.length) context.push(`Steps already completed (keep their results, do not repeat them):\n${done.map((s) => `- ${s.id}: ${s.description}\n  Result: ${(s.output ?? "").slice(0, 600)}`).join("\n")}`);
  if (reason) context.push(`Re-plan the remaining work because: ${reason}. Use new step ids that do not clash with completed ones.`);
  return [
    { role: "system", content: system },
    ...conversation(task).map((m) => ({ role: m.role, content: m.content + attachmentText(m.attachments) })),
    ...(context.length ? [{ role: "user" as const, content: context.join("\n\n") }] : []),
  ];
}

const WORK = /\b(?:create|write|draft|build|make|design|generate|prepare|produce|develop|implement|fix|edit|update (?:the|my|this)|rewrite|translate|convert|organi[sz]e|plan|schedule|book|buy|order|send|fill|open|click|log ?in|sign ?in|download|upload|save|export|run|test|compare|file|folder|document|doc|report|spreadsheet|sheet|csv|json|html|pdf|markdown|slides?|presentation|website|web ?page|app|script|code|program|essay|article|email|letter|resume|cv|step \d|then)\b/i;

/**
 * A plain question ("partial differentiation", "stock market updates") needs no project plan: it becomes one step
 * without asking a model. Anything that asks for work, files or several parts is planned as before.
 */
export function directStep(task: Task, toolNames: string[]): Step | null {
  const m = task.messages[task.messages.length - 1];
  if (!m || m.role !== "user" || m.attachments?.length || task.mode !== "auto" || task.subagents || task.folder || task.replanReason?.startsWith("step ")) return null;
  const goal = m.content.trim();
  if (!goal || goal.length > 240 || goal.split("\n").length > 3 || WORK.test(goal) || linksIn(goal).length) return null;
  const web = toolNames.includes("web_search");
  const level = researchLevel(goal, false);
  if (level === "deep" || (level === "quick" && !web)) return null;
  const taken = new Set(task.plan.map((s) => s.id));
  let n = 1;
  while (taken.has(`s${n}`)) n++;
  const about = goal.replace(/\s+/g, " ");
  return {
    id: `s${n}`,
    description: level === "quick" ? `Look up and answer: ${about}` : `Answer: ${about}`,
    status: "pending", dependsOn: [], tools: level === "quick" ? ["web_search"] : [], retries: 0, transcript: [],
    input: "Put the complete answer for the user inside <step_result>, clearly explained; do not write a file.",
  };
}

/** The task's conversation for prompts: a summary of the older part (long tasks), then the recent messages. */
export function conversation(task: Task): Task["messages"] {
  const from = task.summary && task.summary.upTo <= task.messages.length ? task.summary.upTo : 0;
  if (!from) return task.messages;
  return [{ role: "user", content: `Summary of the earlier conversation:\n${task.summary!.text}`, at: 0 }, { role: "assistant", content: "Understood.", at: 0 }, ...task.messages.slice(from)];
}

const attachmentText = (attachments: Task["messages"][number]["attachments"]) =>
  (attachments ?? []).filter((a) => a.kind === "text").map((a) => `\n\nAttached file ${a.name}:\n${(a.text ?? "").slice(0, 20_000)}`).join("");

/** Parses and validates a planner reply. Unknown tools are dropped (and noted); bad dependencies are an error. */
export function parsePlan(text: string, toolNames: string[], keep: Step[] = [], mode: Mode = "auto", team = false): PlanResult {
  const question = /<question>([\s\S]*?)<\/question>/i.exec(text)?.[1].trim();
  const block = /<plan>([\s\S]*?)<\/plan>/i.exec(text)?.[1];
  if (!block) {
    if (question && mode === "ask") return { question };
    return { error: "The planner did not return a <plan>." };
  }
  const notes: string[] = [];
  const steps: Step[] = [];
  const taken = new Set(keep.map((s) => s.id));
  for (const m of block.matchAll(/<step\b([^>]*)>([\s\S]*?)<\/step>/gi)) {
    const attr = (n: string) => new RegExp(`${n}=["']([^"']*)["']`, "i").exec(m[1])?.[1] ?? "";
    let id = attr("id").trim() || `s${steps.length + 1}`;
    if (taken.has(id)) id = `${id}-${steps.length + 1}`;
    taken.add(id);
    const wanted = attr("tools").split(/[,\s]+/).filter(Boolean);
    let tools = wanted.filter((t) => toolNames.includes(t));
    for (const t of wanted.filter((t) => !toolNames.includes(t))) notes.push(`Step ${id} asked for "${t}", which is not available; it was removed.`);
    const description = m[2].replace(/\s+/g, " ").trim();
    if (!description) continue;
    // A specialist: only when the task allows them, and only with its role's tools.
    const asked = attr("agent").trim().toLowerCase();
    const agent = team && isRole(asked) ? asked : undefined;
    if (asked && !agent) notes.push(team ? `Step ${id} asked for an unknown specialist "${asked}"; the main agent does it.` : `Specialists are off for this task; the main agent does step ${id}.`);
    if (agent) {
      for (const t of tools.filter((t) => !ROLES[agent].tools.includes(t))) notes.push(`The ${ROLES[agent].label} can't use ${t}; it was removed from step ${id}.`);
      tools = tools.filter((t) => ROLES[agent].tools.includes(t));
    }
    steps.push({ id, description, status: "pending", dependsOn: attr("after").split(/[,\s]+/).filter(Boolean), tools, retries: 0, transcript: [], ...(agent ? { agent } : {}) });
  }
  if (!steps.length) return { error: "The plan had no steps." };
  if (steps.length > MAX_STEPS) {
    notes.push(`The plan had ${steps.length} steps; only the first ${MAX_STEPS} were kept.`);
    steps.length = MAX_STEPS;
  }
  const known = new Set([...keep.map((s) => s.id), ...steps.map((s) => s.id)]);
  for (const s of steps) {
    const missing = s.dependsOn.filter((d) => !known.has(d));
    if (missing.length) {
      s.dependsOn = s.dependsOn.filter((d) => known.has(d));
      notes.push(`Step ${s.id} depended on unknown step(s) ${missing.join(", ")}; dropped.`);
    }
  }
  if (hasCycle(steps)) return { error: "The plan's dependencies form a cycle." };
  // Small plans stay with one agent: specialists only pay off on larger tasks.
  if (keep.length + steps.length < MIN_TEAM_STEPS && steps.some((s) => s.agent)) {
    for (const s of steps) delete s.agent;
    notes.push(`The plan is small (${keep.length + steps.length} steps), so the main agent does it alone.`);
  }
  return { steps, notes };
}

function hasCycle(steps: Step[]): boolean {
  const byId = new Map(steps.map((s) => [s.id, s]));
  const state = new Map<string, 1 | 2>();
  const visit = (id: string): boolean => {
    if (state.get(id) === 2) return false;
    if (state.get(id) === 1) return true;
    state.set(id, 1);
    for (const d of byId.get(id)?.dependsOn ?? []) if (byId.has(d) && visit(d)) return true;
    state.set(id, 2);
    return false;
  };
  return steps.some((s) => visit(s.id));
}

// ---------------------------------------------------------------- task manager: which steps can run

/** Pending steps whose dependencies are all done. */
export function readySteps(plan: Step[]): Step[] {
  const done = new Set(plan.filter((s) => s.status === "done" || s.status === "skipped").map((s) => s.id));
  return plan.filter((s) => s.status === "pending" && s.dependsOn.every((d) => done.has(d)));
}

/** Steps that can never run because something they depend on failed or was cancelled. */
export function blockedSteps(plan: Step[]): Step[] {
  const dead = new Set(plan.filter((s) => s.status === "failed" || s.status === "cancelled").map((s) => s.id));
  let changed = true;
  while (changed) {
    changed = false;
    for (const s of plan) {
      if (!dead.has(s.id) && s.status === "pending" && s.dependsOn.some((d) => dead.has(d))) {
        dead.add(s.id);
        changed = true;
      }
    }
  }
  return plan.filter((s) => s.status === "pending" && dead.has(s.id));
}

/**
 * The next steps to start. Several run together only when every one of them is side-effect free
 * (its tools only read), so parallel runs can't race on the same files.
 */
export function nextBatch(plan: Step[], isReadOnly: (tool: string) => boolean, max: number, resourceOf: (tool: string) => string | undefined = () => undefined): Step[] {
  const ready = readySteps(plan);
  if (!ready.length) return [];
  const safe = (s: Step) => s.tools.every(isReadOnly);
  if (!safe(ready[0]) || max <= 1) return [ready[0]];
  // Steps that need the same shared thing (one browser window, one desktop) never run together.
  const taken = new Set<string>();
  const out: Step[] = [];
  for (const s of ready.filter(safe)) {
    if (out.length >= max) break;
    const needs = s.tools.map(resourceOf).filter((r): r is string => !!r);
    if (needs.some((r) => taken.has(r))) continue;
    needs.forEach((r) => taken.add(r));
    out.push(s);
  }
  return out;
}

export const planFinished = (plan: Step[]) => plan.length > 0 && plan.every((s) => s.status === "done" || s.status === "skipped");
