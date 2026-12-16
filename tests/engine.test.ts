import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { validate } from "../lib/engine/deliverables";
import { nextBatch, parsePlan } from "../lib/engine/planner";
import { Runner } from "../lib/engine/runner";
import { createMemoryStore, fromLegacy, type TaskStore } from "../lib/engine/store";
import { ToolRegistry, type Tool } from "../lib/engine/tools";
import { webSearchTool } from "../lib/engine/tools-web";
import type { ModelPort, Task } from "../lib/engine/types";
import type { ApiMsg } from "../lib/stream";
import { ConnectionError } from "../lib/stream";

// ---------------------------------------------------------------- fakes

type Reply = (ctx: { messages: ApiMsg[]; kind: "plan" | "step"; step: string; last: string; calls: number }) => string | Promise<string>;
const text = (m: ApiMsg | undefined) => (typeof m?.content === "string" ? m.content : "");

function fakeModel(reply: Reply) {
  const counts = new Map<string, number>();
  const port: ModelPort & { calls: number } = {
    label: "fake",
    calls: 0,
    async *stream(messages, signal) {
      port.calls++;
      const system = text(messages[0]);
      const kind = system.includes("You are the planner") ? "plan" : "step";
      const step = /Your step: (\S+):/.exec(text(messages[1]))?.[1] ?? "";
      const key = `${kind}:${step}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      const out = await reply({ messages, kind, step, last: text(messages[messages.length - 1]), calls: counts.get(key)! });
      if (signal.aborted) throw signal.reason;
      yield out.slice(0, 10);
      yield out.slice(10);
    },
  };
  return port;
}

function tool(name: string, risk: Tool["risk"], log: string[], result?: (args: Record<string, unknown>) => Promise<void>): Tool {
  return {
    name,
    description: `${name} tool`,
    params: { q: { type: "string", description: "input", required: true } },
    risk,
    unavailable: () => null,
    async run(args) {
      log.push(`${name}:${String(args.q)}`);
      await result?.(args);
      return { ok: true, text: `${name} result for ${String(args.q)} https://example.org/${String(args.q)}`, sources: [{ title: String(args.q), url: `https://example.org/${String(args.q)}` }] };
    },
  };
}

function setup(reply: Reply, opts: { tools?: Tool[]; store?: TaskStore; maxParallelSteps?: number } = {}) {
  const log: string[] = [];
  const registry = new ToolRegistry();
  for (const t of opts.tools ?? [tool("lookup", "read", log)]) registry.register(t);
  const store = opts.store ?? createMemoryStore();
  let id = 0;
  const waits: number[] = [];
  const runner = new Runner({
    store,
    tools: registry,
    makeId: () => `id${++id}`,
    sleep: async (ms) => void waits.push(ms),
    maxParallelSteps: opts.maxParallelSteps,
  });
  const port = fakeModel(reply);
  return { runner, store, port, log, waits };
}

const PLAN2 = `<plan>
<step id="s1" tools="lookup" after="">Look up the topic</step>
<step id="s2" tools="" after="s1">Write report.md</step>
</plan>`;

// A well-behaved agent: calls the tool, then reports; writes a report citing the tool's URL.
const goodAgent: Reply = ({ kind, step, last }) => {
  if (kind === "plan") return PLAN2;
  if (step === "s1") return last.startsWith("Tool results") ? "<step_result>Found it at https://example.org/topic</step_result>" : '<tool_call name="lookup">{"q": "topic"}</tool_call>';
  return '<deliverable name="report.md" type="markdown"># Report\nSee https://example.org/topic</deliverable>\n<step_result>Wrote report.md</step_result>';
};

const start = (r: ReturnType<typeof setup>, mode: Task["mode"] = "auto", tools = ["lookup"]) => r.runner.create({ goal: "Research the topic", mode, tools }, r.port);

// ---------------------------------------------------------------- the cycle

describe("engine cycle", () => {
  test("plans, executes with real tool results, verifies and delivers", async () => {
    const r = setup(goodAgent);
    const id = start(r);
    await r.runner.settled();
    const t = r.store.get(id)!;
    assert.equal(t.status, "completed", t.error?.message);
    assert.deepEqual(t.plan.map((s) => s.status), ["done", "done"]);
    assert.deepEqual(r.log, ["lookup:topic"]);
    assert.equal(t.calls[0].status, "ok");
    const [d] = t.deliverables;
    assert.equal(d.name, "report.md");
    assert.deepEqual(d.problems, []);
    assert.equal(d.sources[0].url, "https://example.org/topic");
    assert.equal(d.versions[0].stepId, "s2", "records which step produced it");
    assert.match(t.messages[t.messages.length - 1].content, /Completed 2 steps using lookup ×1/);
    for (const type of ["plan", "step_start", "tool_call", "tool_result", "deliverable", "verify"]) assert.ok(t.history.some((e) => e.type === type), type);
  });

  test("a model saying 'done' does not complete a step that needs a tool", async () => {
    const r = setup(({ kind, step, last, calls }) => {
      if (kind === "plan") return PLAN2;
      if (step === "s1") {
        if (calls === 1) return "<step_result>All done, I looked it up.</step_result>"; // a false claim
        return last.startsWith("Tool results") ? "<step_result>ok</step_result>" : '<tool_call name="lookup">{"q": "x"}</tool_call>';
      }
      return "<step_result>Summary written.</step_result>";
    });
    const id = start(r);
    await r.runner.settled();
    const t = r.store.get(id)!;
    assert.equal(t.status, "completed");
    assert.deepEqual(r.log, ["lookup:x"], "the tool really ran before the step completed");
    assert.ok(t.history.some((e) => e.type === "note" && /needs real results from lookup/.test(e.text)));
  });

  test("a step that never produces results fails, is retried, re-planned, then the task fails honestly", async () => {
    const r = setup(({ kind }) => (kind === "plan" ? '<plan><step id="s1" tools="lookup" after="">Look up</step></plan>' : "<step_result>Trust me.</step_result>"));
    const id = start(r);
    await r.runner.settled();
    const t = r.store.get(id)!;
    assert.equal(t.status, "failed");
    assert.equal(t.replans, 2);
    assert.ok(t.history.some((e) => e.type === "retry"));
    assert.ok(t.history.some((e) => e.type === "replan"));
    assert.equal(t.messages.some((m) => m.role === "assistant" && /Completed/.test(m.content)), false);
  });

  test("invented citations fail verification and are sent back for a fixed version", async () => {
    const r = setup(({ kind, step, last, messages }) => {
      if (kind === "plan") return PLAN2;
      if (step === "s1") return last.startsWith("Tool results") ? "<step_result>ok</step_result>" : '<tool_call name="lookup">{"q": "topic"}</tool_call>';
      const fixing = text(messages[1]).includes("Fix these problems");
      return `<deliverable name="report.md" type="markdown">See ${fixing ? "https://example.org/topic" : "https://made-up.example.com/paper"}</deliverable><step_result>done</step_result>`;
    });
    const id = start(r);
    await r.runner.settled();
    const t = r.store.get(id)!;
    assert.equal(t.status, "completed");
    const d = t.deliverables[0];
    assert.equal(d.versions.length, 2, "kept both versions");
    assert.deepEqual(d.problems, []);
    assert.ok(t.history.some((e) => e.type === "verify" && /made-up/.test(e.text)));
  });
});

describe("check-in mode and approvals", () => {
  test("waits for plan approval, then runs", async () => {
    const r = setup(goodAgent);
    const id = start(r, "ask");
    await r.runner.settled();
    assert.equal(r.store.get(id)!.status, "awaiting_plan_approval");
    assert.equal(r.log.length, 0, "nothing executed before approval");
    r.runner.approvePlan(id, r.port);
    await r.runner.settled();
    assert.equal(r.store.get(id)!.status, "completed");
  });

  test("asks a question instead of guessing, then plans with the answer", async () => {
    const r = setup((ctx) => {
      if (ctx.kind === "plan" && !ctx.messages.some((m) => text(m).includes("For my class"))) return "<question>Who is the audience?</question>";
      return goodAgent(ctx);
    });
    const id = start(r, "ask");
    await r.runner.settled();
    assert.equal(r.store.get(id)!.status, "awaiting_input");
    r.runner.send(id, "For my class", r.port);
    await r.runner.settled();
    assert.equal(r.store.get(id)!.status, "awaiting_plan_approval");
  });

  test("write tools need approval in check-in mode; approval runs it exactly once", async () => {
    const log: string[] = [];
    const r = setup(({ kind, last }) => {
      if (kind === "plan") return '<plan><step id="s1" tools="save_note" after="">Save a note</step></plan>';
      return last.startsWith("Tool results") ? "<step_result>Saved.</step_result>" : '<tool_call name="save_note">{"q": "n1"}</tool_call>';
    }, { tools: [tool("save_note", "write", log)] });
    const id = r.runner.create({ goal: "save", mode: "ask", tools: ["save_note"] }, r.port);
    await r.runner.settled();
    r.runner.approvePlan(id, r.port);
    await r.runner.settled();
    let t = r.store.get(id)!;
    assert.equal(t.status, "waiting_approval");
    assert.equal(log.length, 0);
    r.runner.decideApproval(id, t.approvals[0].id, true, false, r.port);
    await r.runner.settled();
    t = r.store.get(id)!;
    assert.equal(t.status, "completed");
    assert.deepEqual(log, ["save_note:n1"]);
  });

  test("destructive tools always ask, even in autonomous mode; a denial is reported to the model", async () => {
    const log: string[] = [];
    const r = setup(({ kind, last }) => {
      if (kind === "plan") return '<plan><step id="s1" tools="" after="">Clean up</step></plan>';
      if (last.includes("denied")) return "<step_result>The user declined the deletion, so nothing was removed.</step_result>";
      return '<tool_call name="delete_note">{"q": "n1"}</tool_call>';
    }, { tools: [tool("delete_note", "destructive", log)] });
    const id = r.runner.create({ goal: "clean", mode: "auto", tools: ["delete_note"] }, r.port);
    await r.runner.settled();
    const t = r.store.get(id)!;
    assert.equal(t.status, "waiting_approval");
    r.runner.decideApproval(id, t.approvals[0].id, false, false, r.port);
    await r.runner.settled();
    assert.equal(r.store.get(id)!.status, "completed");
    assert.equal(log.length, 0, "never ran");
  });
});

describe("errors, recovery and controls", () => {
  test("retries recoverable model errors with backoff", async () => {
    let fails = 2;
    const r = setup(async (ctx) => {
      if (fails-- > 0) throw new Error("Rate limit reached. Wait a moment.");
      return goodAgent(ctx);
    });
    const id = start(r);
    await r.runner.settled();
    assert.equal(r.store.get(id)!.status, "completed");
    assert.deepEqual(r.waits, [2000, 4000]);
  });

  test("a connection problem fails the task with a clear error; resume continues after it is fixed", async () => {
    let broken = true;
    const r = setup(async (ctx) => {
      if (broken && ctx.kind === "step" && ctx.step === "s2") throw new ConnectionError("The connection was rejected. Check your key in Settings.");
      return goodAgent(ctx);
    });
    const id = start(r);
    await r.runner.settled();
    let t = r.store.get(id)!;
    assert.equal(t.status, "failed");
    assert.equal(t.error?.code, "connection");
    assert.equal(t.plan[0].status, "done");
    broken = false;
    r.runner.resume(id, r.port);
    await r.runner.settled();
    t = r.store.get(id)!;
    assert.equal(t.status, "completed");
    assert.deepEqual(r.log, ["lookup:topic"], "step 1 was not repeated");
  });

  test("pause stops between actions; resume continues; cancel ends the task", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((res) => (release = res));
    const r = setup(async (ctx) => {
      if (ctx.kind === "step" && ctx.step === "s2") await gate;
      return goodAgent(ctx);
    });
    const id = start(r);
    while (r.store.get(id)!.plan[1]?.status !== "running") await new Promise((res) => setTimeout(res, 1));
    r.runner.pause(id);
    release();
    await r.runner.settled();
    let t = r.store.get(id)!;
    assert.equal(t.status, "paused");
    assert.equal(t.plan[1].status, "pending");
    r.runner.resume(id, r.port);
    await r.runner.settled();
    assert.equal(r.store.get(id)!.status, "completed");

    const id2 = start(r, "ask");
    await r.runner.settled();
    r.runner.cancel(id2);
    t = r.store.get(id2)!;
    assert.equal(t.status, "cancelled");
    assert.ok(t.plan.every((s) => s.status === "cancelled"));
  });

  test("tasks wait in a queue and run one at a time", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((res) => (release = res));
    const r = setup(async (ctx) => {
      await gate;
      return goodAgent(ctx);
    });
    const a = start(r);
    const b = start(r);
    assert.equal(r.runner.isQueued(a), false);
    assert.equal(r.runner.isQueued(b), true);
    release();
    await r.runner.settled();
    assert.equal(r.store.get(a)!.status, "completed");
    assert.equal(r.store.get(b)!.status, "completed");
  });

  test("duplicate copies the goal and plan, waiting for approval", async () => {
    const r = setup(goodAgent);
    const id = start(r);
    await r.runner.settled();
    const copy = r.store.get(r.runner.duplicate(id)!)!;
    assert.equal(copy.status, "awaiting_plan_approval");
    assert.deepEqual(copy.plan.map((s) => s.status), ["pending", "pending"]);
    assert.equal(copy.calls.length + copy.deliverables.length, 0);
  });
});

describe("persistence and resuming", () => {
  test("a reload marks running tasks interrupted, and resuming never repeats a finished side effect", async () => {
    const log: string[] = [];
    const save = tool("save_note", "write", log);
    const reply: Reply = ({ kind, last }) => {
      if (kind === "plan") return '<plan><step id="s1" tools="save_note" after="">Save two notes</step></plan>';
      return last.startsWith("Tool results") ? "<step_result>Both saved.</step_result>" : '<tool_call name="save_note">{"q": "a"}</tool_call><tool_call name="save_note">{"q": "b"}</tool_call>';
    };
    // First session: note "a" is saved, then DevSpace closes while "b" is running.
    let crash: () => void = () => {};
    const crashed = new Promise<void>((res) => (crash = res));
    const first = setup(reply, { tools: [tool("save_note", "write", log, async (args) => { if (args.q === "b") { crash(); await new Promise(() => {}); } })] });
    const id = first.runner.create({ goal: "notes", mode: "auto", tools: ["save_note"] }, first.port);
    await crashed;
    const snapshot = structuredClone(first.store.get(id)!);

    // Second session: a new runner over the stored state.
    const store = createMemoryStore([snapshot]);
    const second = setup(reply, { tools: [save], store });
    second.runner.recover();
    let t = store.get(id)!;
    assert.equal(t.status, "interrupted");
    assert.equal(t.calls.find((c) => c.args.q === "b")?.status, "unknown");
    second.runner.resume(id, second.port);
    await second.runner.settled();
    t = store.get(id)!;
    assert.equal(t.status, "waiting_approval", "an action that may already have happened asks first");
    assert.match(t.approvals[0].note ?? "", /may already have run/);
    second.runner.decideApproval(id, t.approvals[0].id, true, false, second.port);
    await second.runner.settled();
    assert.equal(store.get(id)!.status, "completed");
    assert.deepEqual(log, ["save_note:a", "save_note:b", "save_note:b"], "'a' was not repeated; 'b' ran again only after approval");
  });

  test("old single-reply tasks migrate and stay readable", () => {
    const t = fromLegacy({
      id: "old",
      title: "Old",
      approval: "ask",
      updated: 5,
      messages: [
        { role: "user", content: "Plan my week" },
        { role: "assistant", content: '<cowork_step status="done">Think</cowork_step><deliverable name="plan.md" type="markdown"># Week</deliverable>' },
      ],
    });
    assert.equal(t.mode, "ask");
    assert.equal(t.legacy?.length, 2);
    assert.equal(t.plan[0].description, "Think");
    assert.equal(t.deliverables[0].versions[0].content, "# Week");
  });
});

describe("planner, parallelism and validation", () => {
  test("drops unknown tools and dependencies, rejects cycles", () => {
    const ok = parsePlan('<plan><step id="a" tools="lookup read_file" after="zz">A</step></plan>', ["lookup"]);
    assert.ok("steps" in ok);
    if ("steps" in ok) {
      assert.deepEqual(ok.steps[0].tools, ["lookup"]);
      assert.deepEqual(ok.steps[0].dependsOn, []);
      assert.equal(ok.notes.length, 2);
    }
    assert.ok("error" in parsePlan('<plan><step id="a" after="b">A</step><step id="b" after="a">B</step></plan>', []));
    assert.ok("error" in parsePlan("I think we should...", []));
  });

  test("only side-effect-free steps run in parallel", async () => {
    const plan = parsePlan('<plan><step id="a" tools="lookup">A</step><step id="b" tools="lookup">B</step><step id="c" tools="save">C</step></plan>', ["lookup", "save"]);
    assert.ok("steps" in plan);
    if (!("steps" in plan)) return;
    const readOnly = (t: string) => t === "lookup";
    assert.deepEqual(nextBatch(plan.steps, readOnly, 2).map((s) => s.id), ["a", "b"]);
    assert.deepEqual(nextBatch(plan.steps.slice(2), readOnly, 2).map((s) => s.id), ["c"]);

    let running = 0;
    let peak = 0;
    const log: string[] = [];
    const slow = tool("lookup", "read", log, async () => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((res) => setTimeout(res, 5));
      running--;
    });
    const r = setup(({ kind, step, last }) => {
      if (kind === "plan") return '<plan><step id="a" tools="lookup">A</step><step id="b" tools="lookup">B</step></plan>';
      return last.startsWith("Tool results") ? "<step_result>ok</step_result>" : `<tool_call name="lookup">{"q": "${step}"}</tool_call>`;
    }, { tools: [slow] });
    const id = start(r);
    await r.runner.settled();
    assert.equal(r.store.get(id)!.status, "completed");
    assert.equal(peak, 2);
  });

  test("validates deliverable formats", () => {
    const none = new Map();
    assert.deepEqual(validate({ name: "a.json", type: "json" }, '{"a":1}', none), []);
    assert.match(validate({ name: "a.json", type: "json" }, "{a:1}", none)[0], /Invalid JSON/);
    assert.deepEqual(validate({ name: "a.csv", type: "csv" }, 'name,note\nA,"x, y"\nB,z', none), []);
    assert.match(validate({ name: "a.csv", type: "csv" }, "a,b\n1,2,3", none)[0], /row 2 has 3 columns/);
    assert.match(validate({ name: "a.html", type: "html" }, "<html><body>hi", none)[0], /not closed/);
    assert.match(validate({ name: "../x.md", type: "markdown" }, "hi", none)[0], /unsafe/);
  });
});

describe("web_search tool", () => {
  test("returns structured results with sources from the search route", async () => {
    const fake = (async () => new Response(JSON.stringify({ results: [{ title: "T", url: "https://w.org/a", snippet: "S" }] }))) as typeof fetch;
    const res = await webSearchTool(fake).run({ query: "x" }, { signal: new AbortController().signal, taskId: "t" });
    assert.equal(res.ok, true);
    assert.deepEqual(res.sources, [{ title: "T", url: "https://w.org/a" }]);
    assert.match(res.text, /pages were not opened/);
  });

  test("reports failure instead of pretending there were no results", async () => {
    const down = (async () => { throw new TypeError("fetch failed"); }) as typeof fetch;
    const res = await webSearchTool(down).run({ query: "x" }, { signal: new AbortController().signal, taskId: "t" });
    assert.equal(res.ok, false);
    assert.equal(res.error?.recoverable, true);
  });
});

import { wrapUp } from "../lib/engine/runner";
import { MAX_TOOL_ROUNDS } from "../lib/engine/observe";

test("a step is told to wrap up near its round limit, not cut off", () => {
  assert.equal(wrapUp(0), "");
  assert.match(wrapUp(MAX_TOOL_ROUNDS - 2), /One round is left/);
  assert.match(wrapUp(MAX_TOOL_ROUNDS - 1), /last round[^]*do not call any tool[^]*step_result/);
});

import { parseStepReply } from "../lib/engine/observe";

test("a document written as a bare <create_document> tag is taken as the deliverable, not shown as text", () => {
  const r = parseStepReply('Here it is.\n<create_document name="report.md" type="markdown"># Title\n\nBody</create_document>\n<step_result>Wrote the report.</step_result>');
  assert.equal(r.deliverables.length, 1);
  assert.equal(r.deliverables[0].name, "report.md");
  assert.equal(r.deliverables[0].content, "# Title\n\nBody");
  assert.equal(r.deliverables[0].complete, true);
  assert.doesNotMatch(r.prose, /create_document/);
});
