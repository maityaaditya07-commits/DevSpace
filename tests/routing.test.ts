import assert from "node:assert/strict";
import { joinChunk } from "../lib/restart";
import { beforeEach, describe, test } from "node:test";
import { budgetFor, fitMessages, totalTokens, UNKNOWN_BUDGET } from "../lib/budget";
import { detectCapabilities } from "../lib/capabilities";
import { browserHost, runCodeTurn } from "../lib/code/engine";
import { codeTools } from "../lib/code/tools";
import { memoryFs } from "../lib/code/fs";
import { Runner } from "../lib/engine/runner";
import { createMemoryStore } from "../lib/engine/store";
import { ToolRegistry } from "../lib/engine/tools";
import type { ModelPort } from "../lib/engine/types";
import { NO_GIT } from "../lib/git";
import { BUILTIN_MODELS, DEFAULT_TIERS, type Model } from "../lib/models";
import { clearResting, makePort } from "../lib/router";
import { DEFAULT_ROUTING, route, type RouteInput } from "../lib/routing";
import { keysOf, redactSecrets, REDACTED } from "../lib/secrets";
import type { Connections } from "../lib/settings";
import { ContextLimitError, ProviderError, RateLimitError, readEvent, setUsageSink, streamChat, type ApiMsg, type Usage } from "../lib/stream";
import { addUsage, usageTotals } from "../lib/usage";
import type { Workspace } from "../lib/workspace";

const [flash, superM, lightning, ultra] = BUILTIN_MODELS;
const conn: Connections = { geminiKey: "AIzaTHISISMYKEY1234567890", endpoints: [{ id: "custom", name: "Custom", url: "http://custom.test/v1", key: "", models: ["my-model"] }], localUrl: "http://localhost:11434", serviceUrl: "", serviceToken: "" };
const input = (over: Partial<RouteInput> = {}): RouteInput => ({ models: BUILTIN_MODELS, available: () => true, routing: DEFAULT_ROUTING, picked: superM.id, power: "medium", defaultTiers: DEFAULT_TIERS, ...over });

beforeEach(() => clearResting()); // which models just failed is remembered for the page: not between tests

describe("routing", () => {
  test("each mode uses its own model; light jobs go to a light model; planning can differ", () => {
    assert.equal(route("answer", "chat", input()).primary?.id, superM.id);
    assert.equal(route("answer", "code", input({ routing: { ...DEFAULT_ROUTING, code: ultra.id } })).primary?.id, ultra.id);
    assert.equal(route("light", "code", input()).primary?.id, flash.id, "the lightest connected model");
    assert.equal(route("plan", "cowork", input({ routing: { ...DEFAULT_ROUTING, plan: ultra.id } })).primary?.id, ultra.id);
    assert.equal(route("plan", "cowork", input()).primary?.id, superM.id, "no planning model: the mode's model");
  });

  test("auto: light for quick jobs, strongest for planning and careful reasoning", () => {
    const auto = input({ routing: { ...DEFAULT_ROUTING, chat: "auto" } });
    assert.equal(route("answer", "chat", auto).primary?.id, superM.id, "standard for normal answers");
    assert.equal(route("answer", "chat", { ...auto, power: "max" }).primary?.id, ultra.id, "strong for Max power");
    assert.equal(route("plan", "chat", auto).primary?.id, ultra.id);
    assert.equal(route("light", "chat", auto).primary?.id, flash.id);
    assert.equal(route("answer", "chat", { ...auto, routing: { ...auto.routing, tiers: { [lightning.id]: "strong" } }, power: "high" }).primary?.id, lightning.id, "your tiers win");
  });

  test("an unconnected model is replaced, saying why; fallbacks are other connected models", () => {
    const r = route("answer", "chat", input({ picked: ultra.id, available: (m) => m.provider === "gemini" }));
    assert.equal(r.primary?.id, flash.id);
    assert.match(r.why, /isn't available/);
    assert.deepEqual(route("answer", "chat", input()).fallbacks.length, 2);
    assert.deepEqual(route("answer", "chat", input({ routing: { ...DEFAULT_ROUTING, fallback: false } })).fallbacks, []);
    assert.equal(route("answer", "chat", input({ available: () => false })).primary, null);
  });
});

describe("context budgets", () => {
  test("known limits are used; unknown stays conservative and is labelled unknown", () => {
    assert.deepEqual(budgetFor({ contextTokens: 128_000, outputTokens: 8192, source: "provider" }), { tokens: 89_600, known: true });
    assert.deepEqual(budgetFor({ contextTokens: null, outputTokens: null, source: null }), { tokens: UNKNOWN_BUDGET, known: false });
  });

  test("fitting keeps the system prompt and newest messages, notes what was left out, shortens a huge last message", () => {
    const msgs: ApiMsg[] = [{ role: "system", content: "sys" }, ...Array.from({ length: 40 }, (_, i): ApiMsg => ({ role: i % 2 ? "assistant" : "user", content: `message ${i} ${"x".repeat(400)}` }))];
    const fit = fitMessages(msgs, 1500);
    assert.ok(totalTokens(fit.messages) <= 1600);
    assert.equal(fit.messages[0].content, "sys");
    assert.match(String(fit.messages[1].content), /earlier messages omitted/);
    assert.match(String(fit.messages[fit.messages.length - 1].content), /^message 39/);
    const huge = fitMessages([{ role: "system", content: "s" }, { role: "user", content: "y".repeat(100_000) }], 2000);
    assert.equal(huge.shortened, true);
    assert.match(String(huge.messages[1].content), /characters omitted/);
    assert.equal(fitMessages(msgs, 1_000_000).omitted, 0, "nothing dropped when it fits");
  });
});

describe("streams: usage, errors and secrets", () => {
  test("usage only when the provider reports it", () => {
    assert.deepEqual(readEvent('data: {"choices":[{"delta":{"content":"hi"}}]}'), { text: "hi" });
    assert.deepEqual(readEvent('data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":34,"total_tokens":46}}'), { usage: { input: 12, output: 34, total: 46 } });
    assert.deepEqual(readEvent('data: {"choices":[{"delta":{},"finish_reason":"length"}]}'), { finish: "length" });
    assert.equal(readEvent('data: {"choices":[{"delta":{}}],"usage":null}'), null, "no counts: nothing invented");
    assert.throws(() => readEvent('data: {"error":{"message":"This model\'s maximum context length is 8192 tokens"}}'), ContextLimitError);
    assert.throws(() => readEvent('data: {"error":{"code":429,"message":"Resource exhausted"}}'), RateLimitError);
    assert.throws(() => readEvent('data: {"error":{"code":503,"message":"overloaded"}}'), ProviderError);
  });

  const sse = (lines: string[], status = 200, headers: Record<string, string> = {}) =>
    new Response(status === 200 ? [...lines, ...(lines.at(-1) === "[DONE]" ? [] : ["[DONE]"])].map((l) => `data: ${l}\n\n`).join("") : lines.join(""), { status, headers });
  const withFetch = async (fake: (url: string, init: RequestInit) => Response | Promise<Response>, run: () => Promise<void>) => {
    const saved = globalThis.fetch;
    globalThis.fetch = (async (u: RequestInfo | URL, i?: RequestInit) => fake(String(u), i ?? {})) as typeof fetch;
    try { await run(); } finally { globalThis.fetch = saved; }
  };
  const drain = async (it: AsyncIterable<string>) => { let s = ""; for await (const c of it) s += c; return s; };

  test("rate limits, context limits and outages become typed errors", async () => {
    await withFetch(() => sse(['{"error":{"message":"slow down"}}'], 429, { "retry-after": "7" }), async () => {
      await assert.rejects(drain(streamChat({ model: flash, messages: [], conn })), (e: unknown) => e instanceof RateLimitError && e.retryAfterMs === 7000);
    });
    await withFetch(() => sse(['{"error":{"message":"Input is too long for requested model."}}'], 400), async () => {
      await assert.rejects(drain(streamChat({ model: flash, messages: [], conn })), ContextLimitError);
    });
    await withFetch(() => sse(["upstream down"], 503), async () => {
      await assert.rejects(drain(streamChat({ model: flash, messages: [], conn })), ProviderError);
    });
  });

  test("usage reaches the caller and the app's counter; keys never leave in the request", async () => {
    const seen: (Usage | null)[] = [];
    setUsageSink((_m, u) => seen.push(u));
    let body = "";
    await withFetch((_u, init) => { body = String(init.body); return sse(['{"choices":[{"delta":{"content":"ok"}}]}', '{"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":1,"total_tokens":6}}', "[DONE]"]); }, async () => {
      let usage: Usage | null = null;
      const text = await drain(streamChat({ model: superM, messages: [{ role: "user", content: `my key is ${conn.geminiKey} and ghp_abcdefghijklmnopqrstuvwxyz123456` }], conn, onUsage: (u) => { usage = u; } }));
      assert.equal(text, "ok");
      assert.deepEqual(usage, { input: 5, output: 1, total: 6 });
    });
    const sent = JSON.parse(body) as { messages: { content: string }[]; apiKey: string };
    assert.doesNotMatch(sent.messages[0].content, /AIzaTHISISMYKEY|ghp_/);
    assert.match(sent.messages[0].content, /\[redacted secret\]/);
    assert.equal(sent.apiKey, undefined, "NVIDIA runs on the server's key: no key of yours is sent with it");
    await withFetch(() => sse(['{"choices":[{"delta":{"content":"no counts"}}]}']), async () => { await drain(streamChat({ model: superM, messages: [], conn })); });
    assert.deepEqual(seen, [{ input: 5, output: 1, total: 6 }, null], "requests without counts are counted as not reported");
    setUsageSink(() => {});
  });

  test("custom endpoints that reject the usage option are asked again without it", async () => {
    const custom: Model = { id: "my-model", label: "Mine", provider: "custom", note: "", endpoint: "custom" };
    const bodies: string[] = [];
    await withFetch((_u, init) => {
      bodies.push(String(init.body));
      return bodies.length === 1 ? new Response('{"error":{"message":"Unknown field: stream_options"}}', { status: 400 }) : sse(['{"choices":[{"delta":{"content":"fine"}}]}']);
    }, async () => {
      assert.equal(await drain(streamChat({ model: custom, messages: [], conn })), "fine");
    });
    assert.match(bodies[0], /stream_options/);
    assert.doesNotMatch(bodies[1], /stream_options/);
  });
});

describe("fallback", () => {
  const r = (primary: Model, fallbacks: Model[]) => ({ primary, fallbacks, why: "" });
  const caps = () => ({ contextTokens: null, outputTokens: null, source: null });
  const drain = async (it: AsyncIterable<string>) => { let s = ""; for await (const c of it) s += c; return s; };

  test("a rate-limited model hands over to the next before any text; never mid-reply; never on bad keys", async () => {
    const saved = globalThis.fetch;
    const calls: string[] = [];
    let mode = "ratelimit";
    globalThis.fetch = (async (_u: RequestInfo | URL, init?: RequestInit) => {
      const model = (JSON.parse(String(init?.body)) as { model: string }).model;
      calls.push(model);
      if (model === superM.id && mode === "ratelimit") return new Response("busy", { status: 429 });
      if (model === superM.id && mode === "auth") return new Response("bad key", { status: 401 });
      if (model === superM.id && mode === "midway") return new Response('data: {"choices":[{"delta":{"content":"half"}}]}\n\ndata: {"error":{"code":503,"message":"The model is overloaded"}}\n\n');
      return new Response(`data: {"choices":[{"delta":{"content":"from ${model}"}}]}\n\ndata: [DONE]\n\n`);
    }) as typeof fetch;
    try {
      const switched: string[] = [];
      const port = makePort(r(superM, [ultra]), conn, caps, { onFallback: (a, b) => switched.push(`${a.id}->${b.id}`) })!;
      assert.equal(await drain(port.stream([{ role: "user", content: "hi" }], new AbortController().signal)), `from ${ultra.id}`);
      assert.deepEqual(switched, [`${superM.id}->${ultra.id}`]);
      calls.length = 0;
      await drain(port.stream([{ role: "user", content: "again" }], new AbortController().signal));
      assert.deepEqual(calls, [ultra.id], "the busy model is not waited for again on the next call");
      clearResting();
      mode = "auth";
      await assert.rejects(drain(port.stream([{ role: "user", content: "hi" }], new AbortController().signal)), /rejected/);
      mode = "midway";
      calls.length = 0;
      let text = "";
      for await (const c of port.stream([{ role: "user", content: "hi" }], new AbortController().signal)) text = joinChunk(text, c);
      assert.equal(text, `from ${ultra.id}`, "an overload after text has arrived: the next model answers again from the start, replacing it");
      assert.deepEqual(calls, [superM.id, ultra.id]);
    } finally {
      globalThis.fetch = saved;
    }
  });
});

describe("a reply one model cannot finish", () => {
  const r = (primary: Model, fallbacks: Model[]) => ({ primary, fallbacks, why: "" });
  const caps = () => ({ contextTokens: null, outputTokens: null, source: null });
  test("is answered again by the next model from the start, replacing the unfinished text", async () => {
    const saved = globalThis.fetch;
    const asked: { model: string; n: number }[] = [];
    globalThis.fetch = (async (_u: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { model: string; messages: unknown[] };
      asked.push({ model: body.model, n: body.messages.length });
      if (body.model === superM.id) return new Response('data: {"choices":[{"delta":{"content":"class Tree:\\n    pass\\n"},"finish_reason":"content_filter: RECITATION"}]}\n\ndata: [DONE]\n\n');
      return new Response('data: {"choices":[{"delta":{"content":"class Tree:\\n    def __init__(self):\\n        self.root = None\\n"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    }) as typeof fetch;
    try {
      const switched: string[] = [];
      const port = makePort(r(superM, [ultra]), conn, caps, { onFallback: (a, b) => switched.push(`${a.id}->${b.id}`) })!;
      let text = "";
      for await (const c of port.stream([{ role: "user", content: "code" }], new AbortController().signal)) text = joinChunk(text, c);
      assert.equal(text, "class Tree:\n    def __init__(self):\n        self.root = None\n");
      assert.deepEqual(switched, [`${superM.id}->${ultra.id}`]);
      assert.deepEqual(asked.map((a) => a.n), [1, 1], "the next model gets the original request, not a half answer");
    } finally {
      globalThis.fetch = saved;
    }
  });
});

describe("long prompts and unknown context sizes", () => {
  const r = (primary: Model, fallbacks: Model[]) => ({ primary, fallbacks, why: "" });
  const drain = async (it: AsyncIterable<string>) => { let s = ""; for await (const c of it) s += c; return s; };
  const caps = () => ({ contextTokens: null, outputTokens: null, source: null });
  test("the whole prompt is tried first; only the provider's 'too long' shortens it, and that is reported", async () => {
    const saved = globalThis.fetch;
    const sizes: number[] = [];
    let tooLong = false;
    globalThis.fetch = (async (_u: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { messages: { content: string }[] };
      const size = body.messages.reduce((n, m) => n + m.content.length, 0);
      sizes.push(size);
      if (tooLong && size > 200_000) return new Response(JSON.stringify({ error: { message: "This model's maximum context length is 32768 tokens" } }), { status: 400 });
      return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    }) as typeof fetch;
    try {
      const big = "word ".repeat(80_000); // ~100k tokens by DevSpace's estimate, more than the conservative default
      const trimmed: string[] = [];
      const port = makePort(r(superM, []), conn, caps, { onTrimmed: (_m, t) => trimmed.push(`${t.shortened}`) })!;
      assert.equal(await drain(port.stream([{ role: "user", content: big }], new AbortController().signal)), "ok");
      assert.ok(sizes[0] >= big.length, "sent whole when the provider accepts it");
      assert.deepEqual(trimmed, []);
      tooLong = true;
      sizes.length = 0;
      assert.equal(await drain(port.stream([{ role: "user", content: big + big + big }], new AbortController().signal)), "ok");
      assert.equal(sizes.length, 2);
      assert.ok(sizes[1] < sizes[0], "shortened only after the provider said it was too long");
      assert.deepEqual(trimmed, ["true"], "and the reader is told");
    } finally {
      globalThis.fetch = saved;
    }
  });
});

describe("secrets in history and tool output", () => {
  test("known keys and common key formats are removed; ordinary words are not", () => {
    const keys = keysOf(conn);
    assert.deepEqual(keys, [conn.geminiKey]);
    const r = redactSecrets(`key ${conn.geminiKey} and sk-abcdefghijklmnopqrstuv and AKIAABCDEFGHIJKLMNOP`, keys);
    assert.equal(r.count, 3);
    assert.doesNotMatch(r.text, /AIzaTHIS|sk-abc|AKIA/);
    assert.equal(redactSecrets("password = hunter2 in the docs", keys).count, 0, "only high-confidence formats");
    assert.equal(redactSecrets("-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----", []).text, REDACTED);
  });

  test("the agent can't write a placeholder over a real secret", async () => {
    const tools = codeTools({ fs: memoryFs(() => ({ "config.js": `const key = "${REDACTED}";` })) });
    const w = await tools.get("write_file")!.run({ path: "config.js", content: `const key = "${REDACTED}";\nmore` }, { signal: new AbortController().signal, taskId: "t" });
    assert.equal(w.ok, false);
    assert.match(w.text, /placeholder for a secret/);
    const e = await tools.get("edit_file")!.run({ path: "config.js", old: "const key", new: `const k2 = "${REDACTED}"` }, { signal: new AbortController().signal, taskId: "t" });
    assert.equal(e.ok, false);
  });

  test("tool output is scrubbed before the model sees it or it is stored", async () => {
    let w: Workspace = { id: "w", title: "t", files: { "a.txt": `token ${conn.geminiKey}` }, msgs: [{ role: "user", content: "read it" }], decisions: {}, checkpoints: {}, git: NO_GIT, updated: 0 };
    const host = browserHost({ get: () => w, update: (fn) => { w = fn(w); }, checkSyntax: async () => null });
    let n = 0;
    const port: ModelPort = { label: "f", async *stream() { yield n++ === 0 ? '<tool_call name="read_file">{"path": "a.txt"}</tool_call>' : "Done."; } };
    await runCodeTurn({ host, port, mode: "auto", system: () => "s", signal: new AbortController().signal, knownKeys: keysOf(conn) });
    const stored = JSON.stringify(w.msgs);
    assert.doesNotMatch(stored, /AIzaTHISISMYKEY/);
    assert.match(stored, /redacted secret/);
  });
});

describe("compression for long tasks", () => {
  test("Code: an over-budget session is summarized by the light model; the model then sees summary + recent", async () => {
    const msgs = Array.from({ length: 30 }, (_, i) => ({ role: (i % 2 ? "assistant" : "user") as "user" | "assistant", content: `turn ${i} ${"z".repeat(800)}` }));
    let w: Workspace = { id: "w", title: "t", files: {}, msgs: [...msgs, { role: "user", content: "next" }], decisions: {}, checkpoints: {}, git: NO_GIT, updated: 0 };
    const host = browserHost({ get: () => w, update: (fn) => { w = fn(w); }, checkSyntax: async () => null });
    const seen: ApiMsg[][] = [];
    const light: ModelPort = { label: "light", async *stream() { yield "SUMMARY: earlier turns did X and Y."; } };
    const port: ModelPort = { label: "main", budget: 3000, light, async *stream(m) { seen.push(m); yield "Answer."; } };
    const r = await runCodeTurn({ host, port, mode: "auto", system: () => "sys", signal: new AbortController().signal });
    assert.equal(r.status, "done");
    assert.ok(w.summary && w.summary.upTo > 0);
    assert.equal(w.msgs.length, 32, "the stored conversation is kept whole");
    assert.match(String(seen[0][1].content), /SUMMARY: earlier turns did X and Y/);
    assert.ok(totalTokens(seen[0]) <= 3000);
  });

  test("Code: when the provider still says it's too long, summarize harder and retry once", async () => {
    let w: Workspace = { id: "w", title: "t", files: {}, msgs: Array.from({ length: 12 }, (_, i) => ({ role: (i % 2 ? "assistant" : "user") as "user" | "assistant", content: `m${i}` })), decisions: {}, checkpoints: {}, git: NO_GIT, updated: 0 };
    w.msgs.push({ role: "user", content: "go" });
    const host = browserHost({ get: () => w, update: (fn) => { w = fn(w); }, checkSyntax: async () => null });
    let calls = 0;
    const port: ModelPort = { label: "main", light: { label: "l", async *stream() { yield "short summary"; } }, async *stream() { if (calls++ === 0) throw new ContextLimitError("maximum context length exceeded"); yield "ok"; } };
    const r = await runCodeTurn({ host, port, mode: "auto", system: () => "s", signal: new AbortController().signal, sleep: async () => {} });
    assert.equal(r.status, "done");
    assert.equal(calls, 2);
    assert.ok(w.summary);
  });

  test("Cowork: long conversations are summarized; planning uses the planning model", async () => {
    const store = createMemoryStore();
    const runner = new Runner({ store, tools: new ToolRegistry(), makeId: (() => { let i = 0; return () => `id${++i}`; })(), sleep: async () => {} });
    const planned: string[] = [];
    const plan: ModelPort = { label: "planner", async *stream() { planned.push("plan"); yield '<plan><step id="s1" tools="">Answer</step></plan>'; } };
    const light: ModelPort = { label: "light", async *stream() { yield "Earlier: the user wants a report on X."; } };
    const port: ModelPort = { label: "exec", budget: 2000, plan, light, async *stream() { yield "<step_result>done</step_result>"; } };
    const id = runner.create({ goal: "g ".repeat(3000), mode: "auto", tools: [] }, port);
    await runner.settled();
    runner.send(id, "Now also add a section about Y. " + "y ".repeat(2000), port);
    await runner.settled();
    const t = store.get(id)!;
    assert.equal(t.status, "completed");
    assert.ok(planned.length >= 2, "plans came from the planning model");
    assert.ok(t.summary, "the long conversation was summarized");
    assert.ok(t.history.some((e) => /Summarized the earlier conversation/.test(e.text)));
  });
});

describe("usage and capabilities are never invented", () => {
  test("usage totals count what was reported, and requests without counts separately", () => {
    let log = addUsage({}, "2026-12-01", "m", { input: 10, output: 5, total: 15 });
    log = addUsage(log, "2026-12-02", "m", null);
    log = addUsage(log, "2026-12-02", "m", { input: null, output: null, total: 9 });
    assert.deepEqual(usageTotals(log).m, { requests: 3, reported: 2, input: 10, output: 5 });
  });

  test("context limits come from the provider or stay unknown", async () => {
    const fake = (json: unknown) => (async () => new Response(JSON.stringify(json))) as unknown as typeof fetch;
    const ollama: Model = { id: "qwen3:4b", label: "q", provider: "ollama", note: "" };
    assert.deepEqual((await detectCapabilities(ollama, conn, fake({ parameters: "num_ctx 8192\nstop x", model_info: {} }))).contextTokens, 8192);
    const noCtx = await detectCapabilities(ollama, conn, fake({ parameters: "", model_info: { "qwen3.context_length": 40960 } }));
    assert.equal(noCtx.contextTokens, null, "the trained length is not the runtime window");
    assert.match(noCtx.note ?? "", /num_ctx/);
    const custom: Model = { id: "my-model", label: "m", provider: "custom", note: "", endpoint: "custom" };
    assert.equal((await detectCapabilities(custom, conn, fake({ data: [{ id: "my-model", context_length: 32768 }] }))).contextTokens, 32768);
    assert.equal((await detectCapabilities(custom, conn, fake({ data: [{ id: "other" }] }))).contextTokens, null);
    const gem = await detectCapabilities(flash, conn, fake({ contextTokens: 1048576, outputTokens: 65536 }));
    assert.deepEqual([gem.contextTokens, gem.outputTokens, gem.source], [1048576, 65536, "provider"]);
    const failing = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
    assert.equal((await detectCapabilities(flash, conn, failing)).contextTokens, null);
  });
});
