// What keeps tasks fast: direct questions skip planning, routine calls skip hidden thinking, lookups run together,
// and a model that stalls or thinks too long does not hold everything up.
import assert from "node:assert/strict";
import { describe, mock, test } from "node:test";
import { directStep } from "../lib/engine/planner";
import { Runner } from "../lib/engine/runner";
import { createMemoryStore } from "../lib/engine/store";
import { ToolRegistry, type Tool } from "../lib/engine/tools";
import { webSearchTool } from "../lib/engine/tools-web";
import type { ModelPort, Task } from "../lib/engine/types";
import { DEFAULT_CONNECTIONS } from "../lib/connections";
import { BUILTIN_MODELS, type Power } from "../lib/models";
import { ProviderError, STALL_MS, streamChat, THINK_LIMIT_MS } from "../lib/stream";

const ask = (content: string, over: Partial<Task> = {}) => ({ mode: "auto", plan: [], messages: [{ role: "user", content, at: 0 }], ...over }) as unknown as Task;

function setup(reply: (kind: "plan" | "step", last: string) => string, power: Power = "medium") {
  const store = createMemoryStore();
  const tools = new ToolRegistry();
  const seen = { now: 0, most: 0, ran: 0 };
  tools.register({
    name: "web_search", description: "search", params: { query: { type: "string", description: "q" } }, risk: "read", unavailable: () => null,
    run: async () => {
      seen.ran++; seen.most = Math.max(seen.most, ++seen.now);
      await new Promise((r) => setTimeout(r, 5));
      seen.now--;
      return { ok: true, text: "result" };
    },
  } satisfies Tool);
  const calls: { kind: string; quick: boolean }[] = [];
  const port: ModelPort = {
    label: "m",
    async *stream(messages, _signal, meta) {
      const kind = String(messages[0].content).includes("You are the planner") ? "plan" : "step";
      calls.push({ kind, quick: !!meta?.quick });
      yield reply(kind, String(messages[messages.length - 1].content));
    },
  };
  let n = 0;
  const runner = new Runner({ store, tools, power: () => power, makeId: () => `id${++n}`, sleep: async () => {} });
  const run = async (goal: string) => { const id = runner.create({ goal, mode: "auto", tools: ["web_search"] }, port); await runner.settled(); return store.get(id)!; };
  return { run, calls, seen };
}

describe("direct questions", () => {
  test("become one step; work, files, links and several parts are still planned", () => {
    for (const q of ["partial differentiation", "explain partial differentiation with examples", "What is the capital of France?"]) assert.deepEqual(directStep(ask(q), ["web_search"])?.tools, [], q);
    for (const q of ["stock market updates today", "stock market updates", "Give me updates on the election", "nifty today"]) assert.deepEqual(directStep(ask(q), ["web_search"])?.tools, ["web_search"], q);
    for (const q of ["what is a stock market", "how do software updates work"]) assert.ok(directStep(ask(q), ["web_search"]), q);
    assert.equal(directStep(ask("stock market updates today"), []), null, "needs the web, which this task may not use");
    for (const q of ["Write a report about GPUs", "Research solid-state batteries", "make a csv of planets", "summarise https://a.example/x", "a\nb\nc\nd"]) assert.equal(directStep(ask(q), ["web_search"]), null, q);
    assert.equal(directStep(ask("partial differentiation", { mode: "ask" }), []), null, "check-in mode still shows its plan");
    assert.equal(directStep(ask("partial differentiation", { subagents: true }), []), null);
  });

  test("an explanation takes one model call and delivers the answer", async () => {
    const r = setup(() => "<step_result>Hold the other variables constant.</step_result>");
    const t = await r.run("partial differentiation");
    assert.equal(t.status, "completed", t.error?.message);
    assert.deepEqual(r.calls, [{ kind: "step", quick: false }]);
    assert.match(t.messages.at(-1)!.content, /Hold the other variables constant/);
  });

  test("a question about today really searches; an answer from memory is refused", async () => {
    const r = setup((_k, last) => (last.startsWith("Tool results") ? "<step_result>Up 1%.</step_result>" : last.includes("needs real results") ? '<tool_call name="web_search">{"query":"a"}</tool_call><tool_call name="web_search">{"query":"b"}</tool_call>' : "<step_result>From memory.</step_result>"));
    const t = await r.run("latest stock market news");
    assert.equal(t.status, "completed", t.error?.message);
    assert.equal(r.seen.ran, 2);
    assert.equal(r.seen.most, 2, "both searches ran at the same time");
    assert.ok(r.calls.every((c) => c.quick));
  });
});

test("planning and lookups skip hidden thinking, except at High and Max", async () => {
  const reply = (k: string, last: string) => (k === "plan" ? '<plan><step id="s1" tools="web_search">Find</step><step id="s2" after="s1">Write</step></plan>' : last.includes("Your step: s1") ? '<tool_call name="web_search">{"query":"a"}</tool_call>' : "<step_result>ok</step_result>");
  const medium = setup(reply);
  await medium.run("Write a report about GPUs");
  assert.deepEqual(medium.calls, [{ kind: "plan", quick: true }, { kind: "step", quick: true }, { kind: "step", quick: true }, { kind: "step", quick: false }]);
  const high = setup(reply, "high");
  await high.run("Write a report about GPUs");
  assert.ok(high.calls.every((c) => !c.quick));
});

test("Cowork's search shows excerpts of the pages and stores only the short results", async () => {
  const fake = (async () => Response.json({ results: [{ title: "T", url: "https://w.org/a", snippet: "S", content: "The index rose 1.2%. ".repeat(200) }] })) as unknown as typeof fetch;
  const ctx = { signal: new AbortController().signal, taskId: "t" };
  const r = await webSearchTool(fake).run({ query: "x" }, ctx);
  assert.match(r.text, /The index rose 1\.2%/);
  assert.ok(r.text.length < 1500 && JSON.stringify(r.data).length < 200);
});

describe("a model that holds things up", () => {
  const nemotron = BUILTIN_MODELS.find((m) => m.id.includes("super"))!;
  const event = (delta: object, finish?: string) => new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta, ...(finish ? { finish_reason: finish } : {}) }] })}\n\n`);
  /** Fake time, moved on a second at a time so pending work runs in between. */
  const withTime = async (fake: (body: { thinking?: boolean }) => Response, power: Power, seconds: number) => {
    const saved = globalThis.fetch;
    const bodies: { thinking?: boolean }[] = [];
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    globalThis.fetch = (async (_u: unknown, init?: RequestInit) => { const b = JSON.parse(String(init?.body)); bodies.push(b); return fake(b); }) as unknown as typeof fetch;
    try {
      let out = "", error: unknown = null, done = false;
      const ctl = new AbortController();
      const run = (async () => { try { for await (const c of streamChat({ model: nemotron, messages: [], conn: DEFAULT_CONNECTIONS, power, signal: ctl.signal })) out += c; } catch (e) { error = e; } done = true; })();
      let took = 0;
      for (; took < seconds && !done; took++) { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); mock.timers.tick(1000); }
      for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
      if (done) await run;
      return { out, error, done, took, bodies };
    } finally {
      globalThis.fetch = saved;
      mock.timers.reset();
    }
  };
  const forever = () => new Response(new ReadableStream<Uint8Array>({ start(c) { const beat = () => { try { c.enqueue(event({ reasoning_content: "hmm " })); setTimeout(beat, 5000); } catch { /* cancelled */ } }; beat(); } }));

  test("Medium: thinking past the limit is dropped and the model answers directly", async () => {
    const r = await withTime((b) => (b.thinking === false ? new Response(new ReadableStream<Uint8Array>({ start(c) { c.enqueue(event({ content: "42" }, "stop")); c.close(); } })) : forever()), "medium", 100);
    assert.equal(r.out, "42");
    assert.ok(r.took * 1000 <= THINK_LIMIT_MS + 3000, `took ${r.took} s`);
    assert.deepEqual(r.bodies.map((b) => b.thinking), [undefined, false]);
  });
  test("High: thinking is left alone", async () => {
    const r = await withTime(forever, "high", 120);
    assert.equal(r.done, false);
    assert.equal(r.bodies.length, 1);
  });
  test("a silent provider is given up on, so the next model can take over; keep-alives don't hide it", async () => {
    const silent = () => new Response(new ReadableStream<Uint8Array>({ start(c) { const beat = () => { try { c.enqueue(new TextEncoder().encode(": keepalive\n\n")); setTimeout(beat, 15_000); } catch { /* cancelled */ } }; beat(); } }));
    const r = await withTime(silent, "medium", 200);
    assert.ok(r.error instanceof ProviderError);
    assert.ok(r.took * 1000 <= STALL_MS + 3000, `took ${r.took} s`);
    assert.equal(r.bodies.length, 1);
  });
});
