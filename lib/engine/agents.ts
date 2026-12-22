// Optional specialists (subagents) for Cowork tasks. The main agent stays responsible: it plans, owns the task, and its
// verification decides when the task is complete. A specialist only works one step of the plan, with:
// - limited context: the goal, its step and the results of the steps it depends on (not the whole conversation);
// - explicit tools: its role's list, intersected with what the task may use;
// - a clear owner: the step records which specialist did it; the reviewer's verdict is checked, not trusted blindly.
import { todayLine } from "../today";
import { POWER_PROMPT, type Power } from "../models";
import type { ApiMsg } from "../stream";
import { latestContent } from "./deliverables";
import { MAX_CALLS_PER_REPLY } from "./executor";
import { describeTools, type Tool } from "./tools";
import type { Step, Task } from "./types";

export type Role = "researcher" | "coder" | "reviewer" | "tester" | "writer";

/** Plans shorter than this are done by the main agent alone: a team costs more than it helps on small tasks. */
export const MIN_TEAM_STEPS = 3;

const READ = ["list_files", "read_file", "search"];
export const ROLES: Record<Role, { label: string; brief: string; tools: string[]; writes: boolean }> = {
  researcher: { label: "Researcher", writes: false, tools: ["web_search", "web_read", "browser_open", "browser_read", "browser_screenshot", ...READ], brief: "You are the Researcher. Find facts with your tools and report them with their source URLs. Do not write deliverable files." },
  coder: { label: "Coder", writes: true, tools: ["create_document", ...READ], brief: "You are the Coder. Write complete, working code as deliverable files. Follow the formats and constraints in the goal." },
  reviewer: { label: "Reviewer", writes: false, tools: ["web_read", ...READ], brief: "You are the Reviewer. Check the work you are given against the goal: correctness, completeness, sources and format. You do not fix it yourself." },
  tester: { label: "Tester", writes: false, tools: ["browser_open", "browser_read", "browser_click", "browser_type", "browser_screenshot", ...READ], brief: "You are the Tester. Check behaviour by actually using it with your tools and report what passed and what failed, with evidence. Do not write deliverable files." },
  writer: { label: "Writer", writes: true, tools: ["create_document", ...READ], brief: "You are the Documentation writer. Write clear, accurate documents as deliverable files, using only facts from the results you are given." },
};

export const isRole = (v: string): v is Role => v in ROLES;

/** The tools a step may use: the task's, and for a specialist only those its role allows. */
export const toolsFor = (task: Task, step: Step) => (step.agent ? task.tools.filter((t) => ROLES[step.agent!].tools.includes(t)) : task.tools);

export function teamPrompt(): string {
  return `SPECIALISTS are available for this task (optional). You may hand a step to one with agent="researcher|coder|reviewer|tester|writer":
- researcher: finds facts (web, pages, files); coder: writes code files; writer: writes documents;
- reviewer: checks earlier steps' results and files and answers pass or fail; tester: checks behaviour in a browser.
A specialist sees only the goal, its step and the results of the steps listed in its "after", so list everything it needs there. Only use specialists when the plan has ${MIN_TEAM_STEPS} or more steps and the step clearly fits a role; leave agent out for steps you do yourself. Example: <step id="s3" agent="reviewer" tools="" after="s2">Review report.md against the goal</step>`;
}

/** The goal as a specialist sees it: the first request and the latest instruction, without the rest of the conversation. */
function goalOf(task: Task): string {
  const users = task.messages.filter((m) => m.role === "user");
  const first = users[0];
  const last = users.length > 1 ? users[users.length - 1] : null;
  const attached = (first?.attachments ?? []).filter((a) => a.kind === "text").map((a) => `\n[Attached ${a.name}]\n${(a.text ?? "").slice(0, 8000)}`).join("");
  return `${(first?.content ?? task.title).slice(0, 4000)}${attached}${last ? `\n\nLatest instruction from the user: ${last.content.slice(0, 2000)}` : ""}`;
}

/** What a specialist's model sees for its step: its role, its tools, and only the context it was given. */
export function specialistMessages(task: Task, step: Step, tools: Tool[], power: Power): ApiMsg[] {
  const role = ROLES[step.agent!];
  const deps = task.plan.filter((s) => step.dependsOn.includes(s.id) && s.status === "done");
  const results = deps.map((s) => `${s.id}${s.agent ? ` (${ROLES[s.agent].label})` : ""}: ${s.description}\nResult: ${(s.output ?? "").slice(0, 6000)}`).join("\n\n");
  // Files written by the steps it depends on (the reviewer needs to see them; others can build on them).
  const files = task.deliverables.filter((d) => d.versions.some((v) => step.dependsOn.includes(v.stepId)));
  const fileText = files.map((d) => `<file name="${d.name}" type="${d.type}">\n${latestContent(d).slice(0, 12_000)}\n</file>`).join("\n");
  const system = [
    `${role.brief} You are one specialist working ONE step of a plan run by DevSpace Cowork; the main agent owns the task.`,
    todayLine(),
    tools.length ? `Tools you may call:\n${describeTools(tools)}\nCall a tool with a JSON object of arguments (at most ${MAX_CALLS_PER_REPLY} calls per reply), then stop and wait for the results:\n<tool_call name="${tools[0].name}">{"${Object.keys(tools[0].params)[0] ?? "arg"}": "..."}</tool_call>` : "You have no tools for this step: work from what you are given.",
    step.agent === "reviewer"
      ? `When done, reply with your verdict and the reasons, then the result:\n<review verdict="pass">why it is good enough</review> or <review verdict="fail">what exactly must be fixed</review>\n<step_result>One paragraph summary of the review.</step_result>`
      : `When the step is complete, reply with:\n<step_result>What you did and found, citing source URLs from tool results.</step_result>${role.writes ? `\nWrite files in full: <deliverable name="report.md" type="markdown">...</deliverable> (types: markdown, html, csv, json, code, text).` : ""}`,
    `Honesty rules: facts must come from tool results shown to you or from the material you are given; label anything else as an assumption. Never claim to have searched, opened, read or run anything unless its result is in this conversation. Only cite URLs that appear in tool results.`,
    POWER_PROMPT[power],
  ].filter(Boolean).join("\n\n");
  const brief = [
    `Goal:\n${goalOf(task)}`,
    results && `Results you were given (from the steps this one depends on):\n${results}`,
    fileText && `Files from those steps:\n${fileText}`,
    `Your step: ${step.id}: ${step.description}${step.input ? `\nImportant: ${step.input}` : ""}`,
  ].filter(Boolean).join("\n\n");
  return [{ role: "system", content: system }, { role: "user", content: brief }, ...step.transcript];
}

/** The reviewer's verdict in a reply, or null when it gave none. */
export function reviewVerdict(reply: string): { pass: boolean; feedback: string } | null {
  const m = /<review\s+verdict=["'](pass|fail)["']\s*>([\s\S]*?)<\/review>/i.exec(reply);
  return m ? { pass: m[1].toLowerCase() === "pass", feedback: m[2].trim().slice(0, 2000) } : null;
}

/** Per agent: model calls, how many of them the provider reported token counts for, and those counts (never estimated). */
export type UsageTotals = { calls: number; reported: number; input: number; output: number };
export const addUsage = (u: UsageTotals | undefined, got: { input: number | null; output: number | null } | null): UsageTotals => ({
  calls: (u?.calls ?? 0) + 1,
  reported: (u?.reported ?? 0) + (got ? 1 : 0),
  input: (u?.input ?? 0) + (got?.input ?? 0),
  output: (u?.output ?? 0) + (got?.output ?? 0),
});
