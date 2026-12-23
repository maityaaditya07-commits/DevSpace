import { conversation } from "./planner";
// Step executor protocol: what the model sees for one step, and how tool results are reported back to it.
import { POWER_PROMPT, type Power } from "../models";
import type { ApiMsg } from "../stream";
import { todayLine } from "../today";
import { describeTools, type ParsedCall, type Tool } from "./tools";
import type { Step, Task, ToolResult } from "./types";

export const MAX_CALLS_PER_REPLY = 3;
const OBSERVATION_LIMIT = 8000;

export function stepMessages(task: Task, step: Step, tools: Tool[], power: Power): ApiMsg[] {
  const plan = task.plan.map((s) => `- ${s.id} [${s.status}] ${s.description}`).join("\n");
  const earlier = task.plan
    .filter((s) => s.status === "done" && s.id !== step.id)
    .map((s) => `${s.id}: ${s.description}\nResult: ${(s.output ?? "").slice(0, step.dependsOn.includes(s.id) ? 6000 : 800)}`)
    .join("\n\n");
  const files = task.deliverables.map((d) => `${d.name} (${d.type}, v${d.versions.length}${d.problems.length ? `, problems: ${d.problems.join(" ")}` : ""})`).join(", ");
  const system = [
    `You are DevSpace Cowork, executing ONE step of a plan. Work only on this step.`,
    todayLine(),
    `Tools you may call:\n${describeTools(tools)}`,
    tools.length
      ? `Call a tool with a JSON object of arguments (at most ${MAX_CALLS_PER_REPLY} calls per reply), then stop and wait; the results come in the next message:
<tool_call name="${tools[0].name}">{"${Object.keys(tools[0].params)[0] ?? "arg"}": "..."}</tool_call>`
      : "",
    `When the step is complete, reply with:
<step_result>What you did and what you found, citing source URLs from tool results.</step_result>
Write deliverable files in full (no code fences inside):
<deliverable name="report.md" type="markdown">...</deliverable>
Types: markdown, html, csv, json, code, text. Writing a file with the same name again creates a new version.`,
    `Honesty rules: facts must come from tool results shown to you or from the user's materials; label anything else as an assumption. Never say you searched, opened a page, read a file or ran anything unless its result is in this conversation. Only cite URLs that appear in tool results or the user's messages.`,
    `Writing: reason through hard problems step by step and check results before concluding; use short paragraphs and lists, and write math in LaTeX ($...$ inline, $$...$$ for display).`,
    POWER_PROMPT[power],
  ].filter(Boolean).join("\n\n");

  const brief = [
    `Goal and conversation so far:\n${conversation(task).map((m) => `${m.role === "user" ? "User" : "Cowork"}: ${m.content}${(m.attachments ?? []).filter((a) => a.kind === "text").map((a) => `\n[Attached ${a.name}]\n${(a.text ?? "").slice(0, 20_000)}`).join("")}`).join("\n\n")}`,
    `Plan:\n${plan}`,
    earlier && `Results of completed steps:\n${earlier}`,
    files && `Deliverables so far: ${files}`,
    `Your step: ${step.id}: ${step.description}${step.tools.length ? `\nThis step needs: ${step.tools.join(", ")}` : ""}${step.input ? `\nImportant: ${step.input}` : ""}\nDo only this step: the other steps of the plan do the rest, so don't do their work. Each round takes time: put the tool calls you need into one reply (they run together), and finish as soon as you have enough. Most steps need one round of tool calls.`,
  ].filter(Boolean).join("\n\n");

  return [{ role: "system", content: system }, { role: "user", content: brief }, ...step.transcript];
}

export function observation(call: ParsedCall, result: ToolResult | string): string {
  const head = `${call.tool} ${JSON.stringify(call.args)}`;
  if (typeof result === "string") return `${head}\n${result}`;
  const body = result.text.length > OBSERVATION_LIMIT ? `${result.text.slice(0, OBSERVATION_LIMIT)}\n(truncated)` : result.text;
  return `${head}\n${result.ok ? "OK" : `ERROR${result.error ? ` (${result.error.code}${result.error.recoverable ? ", may work if retried" : ""})` : ""}`}\n${body}`;
}
