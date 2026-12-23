import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { specialistMessages, toolsFor } from "../lib/engine/agents";
import { nextBatch, parsePlan } from "../lib/engine/planner";
import { Runner } from "../lib/engine/runner";
import { createMemoryStore } from "../lib/engine/store";
import { ToolRegistry, type Tool } from "../lib/engine/tools";
import type { ModelPort, Step, Task } from "../lib/engine/types";

const TOOLS = ["web_search", "web_read", "create_document", "browser_open", "read_file"];
const step = (id: string, over: Partial<Step> = {}): Step => ({ id, description: id, status: "pending", dependsOn: [], tools: [], retries: 0, transcript: [], ...over });

describe("planning with specialists", () => {
  const three = `<plan><step id="s1" agent="researcher" tools="web_search,create_document">Find facts</step><step id="s2" agent="writer" tools="create_document" after="s1">Write report.md</step><step id="s3" agent="reviewer" after="s2">Review it</step></plan>`;

  test("optional: with specialists off, every step stays with the main agent", () => {
    const r = parsePlan(three, TOOLS, [], "auto", false);
    assert.ok("steps" in r);
    assert.equal(r.steps.some((s) => s.agent), false);
    assert.ok(r.notes.some((n) => /Specialists are off/.test(n)));
  });

  test("on: roles are kept, and each step only gets its role's tools", () => {
    const r = parsePlan(three, TOOLS, [], "auto", true);
    assert.ok("steps" in r);
    assert.deepEqual(r.steps.map((s) => s.agent), ["researcher", "writer", "reviewer"]);
    assert.deepEqual(r.steps[0].tools, ["web_search"], "the researcher doesn't write files");
    assert.ok(r.notes.some((n) => /Researcher can't use create_document/.test(n)));
  });

  test("trivial tasks don't get a team; unknown roles fall back to the main agent", () => {
    const small = parsePlan(`<plan><step id="s1" agent="researcher" tools="web_search">Look it up</step><step id="s2" agent="writer" after="s1">Answer</step></plan>`, TOOLS, [], "auto", true);
    assert.ok("steps" in small);
    assert.equal(small.steps.some((s) => s.agent), false);
    assert.ok(small.notes.some((n) => /small/.test(n)));
    const odd = parsePlan(three.replace('agent="writer"', 'agent="wizard"'), TOOLS, [], "auto", true);
    assert.ok("steps" in odd);
    assert.equal(odd.steps[1].agent, undefined);
  });

  test("steps that need the one browser window never run together", () => {
    const plan = [step("a", { tools: ["browser_open"] }), step("b", { tools: ["browser_open"] }), step("c", { tools: ["web_search"] })];
    const resource = (t: string) => (t.startsWith("browser_") ? "browser" : undefined);
    assert.deepEqual(nextBatch(plan, () => true, 3, resource).map((s) => s.id), ["a", "c"]);
    assert.deepEqual(nextBatch(plan, () => true, 1, resource).map((s) => s.id), ["a"], "a limit of one runs one");
  });
});

describe("a specialist gets limited, relevant context", () => {
  test("the goal, its step and only the results it depends on", () => {
    const task = {
      id: "t", title: "t", mode: "auto", tools: TOOLS, status: "running", planVersion: 1, replans: 0, calls: [], approvals: [], history: [], created: 0, updated: 0,
      messages: [{ role: "user", content: "Write a GPU report", at: 0 }, { role: "assistant", content: "SECRET-INTERNAL-CHATTER", at: 1 }],
      plan: [step("s1", { status: "done", output: "Fact A from https://a.example" }), step("s2", { status: "done", output: "UNRELATED-RESULT" }), step("s3", { agent: "reviewer", dependsOn: ["s1"] })],
      deliverables: [{ name: "report.md", type: "markdown", versions: [{ version: 1, content: "Draft text", stepId: "s1", at: 0 }], complete: true, problems: [], sources: [] }, { name: "other.md", type: "markdown", versions: [{ version: 1, content: "NOT-FOR-REVIEWER", stepId: "s2", at: 0 }], complete: true, problems: [], sources: [] }],
    } as Task;
    const msgs = specialistMessages(task, task.plan[2], [], "medium");
    const all = msgs.map((m) => String(m.content)).join("\n");
    assert.match(all, /You are the Reviewer/);
    assert.match(all, /Write a GPU report/);
    assert.match(all, /Fact A/);
    assert.match(all, /Draft text/);
    for (const hidden of ["UNRELATED-RESULT", "SECRET-INTERNAL-CHATTER", "NOT-FOR-REVIEWER"]) assert.doesNotMatch(all, new RegExp(hidden));
    assert.deepEqual(toolsFor(task, task.plan[2]), ["web_read", "read_file"]);
  });
});

// ---------------------------------------------------------------- the engine, end to end

const fakeTool = (name: string, risk: Tool["risk"] = "read", run: Tool["run"] = async () => ({ ok: true, text: `${name} ok`, sources: [{ title: "A", url: "https://a.example" }] })): Tool =>
  ({ name, description: name, params: { q: { type: "string", description: "q" } }, risk, unavailable: () => null, run });

function runner(tools: Tool[], par = 2) {
  const store = createMemoryStore();
  const reg = new ToolRegistry();
  for (const t of tools) reg.register(t);
  let n = 0;
  return { store, runner: new Runner({ store, tools: reg, makeId: () => `id${++n}`, sleep: async () => {}, maxParallelSteps: () => par }) };
}
const stepOf = (messages: { content: unknown }[]) => /Your step: (s\d+)/.exec(String(messages[1]?.content ?? ""))?.[1];

describe("specialists in a running task", () => {
  test("the reviewer's fail sends the work back once with its feedback; usage is counted per agent", async () => {
    const { store, runner: r } = runner([fakeTool("web_search"), fakeTool("create_document", "write")]);
    let reviews = 0;
    const port: ModelPort = {
      label: "f",
      async *stream(messages, _signal, meta) {
        const sys = String(messages[0].content);
        const last = String(messages[messages.length - 1].content);
        if (sys.includes("You are the planner")) {
          yield '<plan><step id="s1" agent="researcher" tools="web_search">Find facts</step><step id="s2" agent="writer" after="s1">Write report.md</step><step id="s3" agent="reviewer" after="s2">Review report.md</step></plan>';
          return;
        }
        meta?.onUsage?.({ input: 100, output: 20 });
        const s = stepOf(messages);
        if (s === "s1") {
          if (/may not use/.test(last)) yield '<tool_call name="web_search">{"q": "gpu"}</tool_call>';
          else if (/web_search ok/.test(last)) yield "<step_result>Fact A (https://a.example)</step_result>";
          else yield '<tool_call name="create_document">{"q": "x"}</tool_call>'; // not the researcher's tool
          return;
        }
        if (s === "s2") {
          const fixed = String(messages[1].content).includes("reviewer found problems");
          yield `<deliverable name="report.md" type="markdown">${fixed ? "Fixed report citing https://a.example" : "Report without a citation"}</deliverable><step_result>Wrote report.md</step_result>`;
          return;
        }
        reviews++;
        yield reviews === 1
          ? '<deliverable name="notes.md" type="markdown">sneaky</deliverable><review verdict="fail">Cite the source.</review><step_result>Missing citation</step_result>'
          : /Not saved/.test(last) && reviews === 2 ? '<review verdict="fail">Cite the source.</review><step_result>Missing citation</step_result>'
            : '<review verdict="pass">Cited now.</review><step_result>Looks good</step_result>';
      },
    };
    const id = r.create({ goal: "GPU report", mode: "auto", tools: ["web_search", "create_document"], subagents: true }, port);
    await r.settled();
    const t = store.get(id)!;
    assert.equal(t.status, "completed", JSON.stringify(t.error ?? t.history.slice(-3)));
    assert.equal(t.reworks, 1);
    assert.equal(t.deliverables.find((d) => d.name === "report.md")?.versions.at(-1)?.content, "Fixed report citing https://a.example");
    assert.equal(t.deliverables.some((d) => d.name === "notes.md"), false, "the reviewer may not write files");
    assert.ok(t.calls.every((c) => c.tool !== "create_document"), "the researcher could not use a tool outside its role");
    assert.deepEqual(Object.keys(t.usage ?? {}).sort(), ["main", "researcher", "reviewer", "writer"]);
    assert.equal(t.usage!.main.reported, 0, "the planner's calls had no counts and are not estimated");
    assert.ok(t.usage!.reviewer.input >= 300 && t.usage!.reviewer.reported === t.usage!.reviewer.calls);
  });

  test("one specialist can be stopped; the task re-plans the rest without it", async () => {
    const { store, runner: r } = runner([fakeTool("web_search")]);
    let plans = 0;
    const port: ModelPort = {
      label: "f",
      async *stream(messages, signal) {
        if (String(messages[0].content).includes("You are the planner")) {
          plans++;
          yield plans === 1
            ? '<plan><step id="s1" agent="researcher" tools="web_search">Slow research</step><step id="s2">Think</step><step id="s3" after="s2">Write</step></plan>'
            : '<plan><step id="s4">Finish without it</step></plan>';
          return;
        }
        if (stepOf(messages) === "s1") {
          await new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
        }
        yield "<step_result>done</step_result>";
      },
    };
    const id = r.create({ goal: "Write x", mode: "auto", tools: ["web_search"], subagents: true }, port);
    for (let i = 0; i < 50 && store.get(id)?.plan.find((s) => s.id === "s1")?.status !== "running"; i++) await new Promise((res) => setTimeout(res, 5));
    r.stopStep(id, "s1");
    await r.settled();
    const t = store.get(id)!;
    assert.match(t.history.map((h) => h.text).join("\n"), /Stopped by you/);
    assert.equal(plans, 2, "re-planned once");
    assert.equal(t.status, "completed");
  });

  test("a file another running step is writing can't be overwritten", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((res) => { release = res; });
    const slow = fakeTool("web_search", "read", async () => { await gate; return { ok: true, text: "ok" }; });
    const { store, runner: r } = runner([slow, fakeTool("web_read")], 2);
    const port: ModelPort = {
      label: "f",
      async *stream(messages) {
        if (String(messages[0].content).includes("You are the planner")) {
          yield '<plan><step id="s1" tools="web_search">A</step><step id="s2" tools="web_read">B</step><step id="s3" after="s1,s2">C</step></plan>';
          return;
        }
        const s = stepOf(messages);
        const last = String(messages[messages.length - 1].content);
        if (s === "s1") {
          yield /Tool results/.test(last) ? "<step_result>A done</step_result>" : '<deliverable name="out.md" type="markdown">from s1</deliverable><tool_call name="web_search">{"q": "a"}</tool_call>';
          return;
        }
        if (s === "s2") {
          if (/Tool results/.test(last)) { yield '<deliverable name="out.md" type="markdown">from s2</deliverable><step_result>B done</step_result>'; return; }
          if (/Not saved/.test(last)) { release(); yield "<step_result>B done, left out.md to s1</step_result>"; return; }
          yield '<tool_call name="web_read">{"q": "b"}</tool_call>';
          return;
        }
        yield "<step_result>C done</step_result>";
      },
    };
    const id = r.create({ goal: "Write x", mode: "auto", tools: ["web_search", "web_read"] }, port);
    await r.settled();
    const t = store.get(id)!;
    assert.match(t.history.map((h) => h.text).join("\n"), /out\.md is being written by step s1/);
    assert.deepEqual(t.deliverables.find((d) => d.name === "out.md")?.versions.map((v) => v.content), ["from s1"]);
  });
});
