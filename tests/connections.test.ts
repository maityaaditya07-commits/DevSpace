import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import { availabilityOf } from "../lib/availability";
import { cleanUrl, endpointId, listedModels, migrateConnections, needsMigration, type Connections } from "../lib/connections";
import { findModel, pickId, type Model } from "../lib/models";
import { chatModels, checkHealth, healthReason, probeModel, redactAccount, resetHealth } from "../lib/nvidia";
import { route, DEFAULT_ROUTING } from "../lib/routing";
import { DEFAULT_TIERS } from "../lib/models";
import { keysOf } from "../lib/secrets";
import { setOutcomeSink, streamChat } from "../lib/stream";

// A finished stream ends with [DONE], as real providers send (one that just stops counts as cut off).
const sse = (lines: string[], status = 200) => new Response(status === 200 ? [...lines, ...(lines.at(-1) === "[DONE]" ? [] : ["[DONE]"])].map((l) => `data: ${l}\n\n`).join("") : lines.join(""), { status });
const withFetch = async (fake: (url: string, init: RequestInit) => Response | Promise<Response>, run: () => Promise<void>) => {
  const saved = globalThis.fetch;
  globalThis.fetch = (async (u: RequestInfo | URL, i?: RequestInit) => fake(String(u), i ?? {})) as typeof fetch;
  try { await run(); } finally { globalThis.fetch = saved; }
};
const drain = async (it: AsyncIterable<string>) => { let s = ""; for await (const c of it) s += c; return s; };

describe("connections: saved settings", () => {
  test("version 1 settings migrate: the personal NVIDIA key is dropped, the custom endpoint kept", () => {
    const old = { nvidiaKey: "nvapi-OLDKEY12345678", nvidiaModels: "a/b", geminiKey: "AIza123", customUrl: "https://my.host/v1", customKey: "sk-mine", customModel: "my-model", localUrl: "http://localhost:11434", serviceUrl: "http://127.0.0.1:4317", serviceToken: "tok" };
    assert.equal(needsMigration(old), true);
    const c = migrateConnections(old);
    assert.deepEqual(c.endpoints, [{ id: "custom", name: "Custom", url: "https://my.host/v1", key: "sk-mine", models: ["my-model"] }]);
    assert.equal(c.geminiKey, "AIza123");
    assert.equal(c.serviceToken, "tok");
    assert.doesNotMatch(JSON.stringify(c), /nvapi-OLDKEY|nvidiaModels/, "the old NVIDIA key is not kept anywhere");
    assert.equal(needsMigration(c), false, "the new format is stable");
    assert.deepEqual(migrateConnections(c), c);
  });

  test("nothing saved, or garbage, gives the defaults; bad endpoints are skipped", () => {
    assert.deepEqual(migrateConnections(null).endpoints, []);
    assert.equal(migrateConnections("x").localUrl, "http://localhost:11434");
    const c = migrateConnections({ endpoints: [{ id: "ok", name: "OK", url: "https://a/v1", key: "", models: ["m1", "m1", "bad name with spaces", 3] }, { id: "ok" }, { id: "NOT VALID" }, null] });
    assert.deepEqual(c.endpoints.map((e) => [e.id, e.models]), [["ok", ["m1"]]]);
  });

  test("endpoint helpers", () => {
    assert.equal(cleanUrl(" https://openrouter.ai/api/v1/ "), "https://openrouter.ai/api/v1");
    assert.equal(cleanUrl("javascript:alert(1)"), "");
    assert.equal(cleanUrl("not a url"), "");
    assert.equal(endpointId("Open Router!", []), "open-router");
    assert.equal(endpointId("OpenRouter", ["openrouter"]), "openrouter-2");
    assert.deepEqual(listedModels({ data: [{ id: "b/model" }, { id: "a-model" }, { id: 5 }, { id: "a-model" }] }), ["a-model", "b/model"]);
    assert.deepEqual(listedModels({ nope: 1 }), []);
  });

  test("every key you add is redacted from messages, including each endpoint's", () => {
    const c: Connections = { ...migrateConnections(null), geminiKey: "AIzaSECRET123456", endpoints: [{ id: "a", name: "A", url: "https://a/v1", key: "sk-endpointSECRET99", models: [] }] };
    assert.deepEqual(keysOf(c), ["AIzaSECRET123456", "sk-endpointSECRET99"]);
  });
});

describe("choosing a model", () => {
  const nv: Model = { id: "qwen/qwen4-35b-a3b", label: "q", provider: "nvidia", note: "" };
  const or: Model = { id: "qwen/qwen4-35b-a3b", label: "q", provider: "custom", note: "", endpoint: "openrouter" };
  test("the same model name from NVIDIA and your connection are told apart", () => {
    assert.equal(pickId(nv), "qwen/qwen4-35b-a3b");
    assert.equal(pickId(or), "custom:openrouter:qwen/qwen4-35b-a3b");
    assert.equal(findModel([nv, or], pickId(or)), or);
    assert.equal(findModel([nv, or], pickId(nv)), nv);
    assert.equal(findModel([or], "qwen/qwen4-35b-a3b"), or, "a plain id saved before still finds its model");
    assert.equal(findModel([nv], null), null);
  });
});

describe("availability", () => {
  const m = (provider: Model["provider"], id = "x/y", endpoint?: string): Model => ({ id, label: id, provider, note: "", endpoint });
  test("server models follow the server's check; no server key means NVIDIA is down", () => {
    assert.equal(availabilityOf(m("nvidia"), { server: { "x/y": { state: "ok" } } }).state, "ok");
    assert.equal(availabilityOf(m("nvidia"), { server: {} }).state, "unknown");
    assert.deepEqual(availabilityOf(m("nvidia"), { server: { "x/y": { state: "ok" } }, serverHasNvidia: false }), { state: "down", reason: "NVIDIA isn't set up on this DevSpace server" });
  });
  test("a real request outranks the check", () => {
    assert.equal(availabilityOf(m("nvidia"), { server: { "x/y": { state: "ok" } }, runtime: { state: "down", reason: "Paused" } }).state, "down");
  });
  test("Gemini with your own key isn't judged by the shared key's check", () => {
    assert.equal(availabilityOf(m("gemini", "g"), { server: { g: { state: "down" } }, hasOwnGeminiKey: true }).state, "unknown");
    assert.equal(availabilityOf(m("gemini", "g"), { server: {}, serverHasGemini: false }).state, "down");
  });
  test("your endpoints: reachable and listing the model means ready", () => {
    assert.equal(availabilityOf(m("custom", "a"), { server: {}, endpoint: { state: "ok", models: ["a", "b"] } }).state, "ok");
    assert.equal(availabilityOf(m("custom", "c"), { server: {}, endpoint: { state: "ok", models: ["a"] } }).state, "down");
    assert.equal(availabilityOf(m("custom", "c"), { server: {}, endpoint: { state: "ok", models: [] } }).state, "ok", "an empty list proves nothing against it");
    assert.equal(availabilityOf(m("custom", "a"), { server: {}, endpoint: { state: "down", reason: "offline" } }).reason, "offline");
    assert.equal(availabilityOf(m("custom", "a"), { server: {} }).state, "unknown");
  });
});

describe("server health checks", () => {
  beforeEach(resetHealth);
  test("reasons, as NVIDIA answered them in testing", () => {
    assert.equal(healthReason(400, `{"detail":"Function id 'x': DEGRADED function cannot be invoked"}`).reason, "Paused by the provider (degraded)");
    assert.equal(healthReason(404, "Not found for account").state, "down");
    assert.equal(healthReason(503, "Overloaded").reason, "Overloaded right now");
    assert.equal(healthReason(429, "").state, "unknown", "a rate limit says nothing about the model");
    assert.equal(healthReason(400, "max_tokens too small").state, "unknown", "a 400 for the tiny probe itself says nothing either");
    assert.equal(healthReason(500, "").state, "unknown");
  });

  test("a probe asks for one token with the server's key, and a timeout counts as down", async () => {
    let body: { max_tokens?: number; model?: string } = {};
    let auth = "";
    const ok = await probeModel("https://nv/v1/chat/completions", "nvapi-server", "a/b", { now: () => 1, fetcher: (async (_u: RequestInfo | URL, i?: RequestInit) => { body = JSON.parse(String(i?.body)); auth = String((i?.headers as Record<string, string>).Authorization); return new Response("{}"); }) as typeof fetch });
    assert.deepEqual(ok, { state: "ok", checkedAt: 1 });
    assert.equal(body.max_tokens, 1);
    assert.equal(body.model, "a/b");
    assert.equal(auth, "Bearer nvapi-server");
    const slow = await probeModel("u", "k", "a/b", { timeoutMs: 20, fetcher: ((_u: RequestInfo | URL, i?: RequestInit) => new Promise((_r, rej) => i?.signal?.addEventListener("abort", () => rej(i.signal!.reason)))) as typeof fetch });
    assert.equal(slow.state, "down");
    assert.match(slow.reason ?? "", /No answer within/);
  });

  test("caching: definite answers 30 minutes, unclear ones 3; simultaneous callers share probes", async () => {
    let calls = 0;
    let max = 0;
    let running = 0;
    const fetcher = (async (_u: RequestInfo | URL, i?: RequestInit) => {
      calls++; running++; max = Math.max(max, running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      const model = JSON.parse(String(i?.body)).model as string;
      return model === "odd/one" ? new Response("bad", { status: 500 }) : model === "bad/one" ? new Response("DEGRADED", { status: 400 }) : new Response("{}");
    }) as typeof fetch;
    const jobs = ["a/1", "a/2", "a/3", "a/4", "odd/one", "bad/one"].map((id) => ({ id, url: "u", key: "k" }));
    const [first, second] = await Promise.all([checkHealth(jobs, { fetcher, now: () => 0 }), checkHealth(jobs, { fetcher, now: () => 0 })]);
    assert.equal(calls, 6, "two callers at once share one probe per model");
    assert.ok(max <= 3, "at most three probes at a time");
    assert.equal(first["a/1"].state, "ok");
    assert.equal(first["bad/one"].state, "down");
    assert.equal(second["odd/one"].state, "unknown");
    await checkHealth(jobs, { fetcher, now: () => 60_000 });
    assert.equal(calls, 6, "nothing is asked again within a minute, not even the unclear one");
    await checkHealth(jobs, { fetcher, now: () => 4 * 60_000 });
    assert.equal(calls, 7, "after 3 minutes only the unclear one is asked again");
    await checkHealth(jobs, { fetcher, now: () => 31 * 60_000 });
    assert.equal(calls, 13, "after 30 minutes all are asked again");
  });

  test("a rate limit stops the round, so checks never eat the quota real chats need", async () => {
    let calls = 0;
    const fetcher = (async () => { calls++; return new Response("slow down", { status: 429 }); }) as typeof fetch;
    const jobs = Array.from({ length: 10 }, (_, i) => ({ id: `m/${i}`, url: "u", key: "k" }));
    const out = await checkHealth(jobs, { fetcher, now: () => 0, concurrency: 1 });
    assert.equal(calls, 1);
    assert.equal(Object.keys(out).length, 10, "every model still gets an answer");
    assert.ok(Object.values(out).every((h) => h.state === "unknown"));
  });

  test("a round never sends more than 40 probes", async () => {
    let calls = 0;
    const fetcher = (async () => { calls++; return new Response("{}"); }) as typeof fetch;
    const out = await checkHealth(Array.from({ length: 60 }, (_, i) => ({ id: `m/${i}`, url: "u", key: "k" })), { fetcher, now: () => 0 });
    assert.equal(calls, 40);
    assert.equal(out["m/59"].state, "unknown");
  });

  test("an overloaded model is asked once more; if it stays busy it's down for 5 minutes, not 30", async () => {
    let calls = 0;
    const recovers = (async () => (++calls === 1 ? new Response("Overloaded", { status: 503 }) : new Response("{}"))) as typeof fetch;
    assert.equal((await probeModel("u", "k", "a/b", { fetcher: recovers, retryDelayMs: 1 })).state, "ok");
    assert.equal(calls, 2);
    const busy = await probeModel("u", "k", "a/b", { fetcher: (async () => new Response("Overloaded", { status: 503 })) as typeof fetch, retryDelayMs: 1 });
    assert.equal(busy.state, "down");
    assert.equal(busy.retryAfterMs, 5 * 60_000);
  });

  test("a timeout is down but only for 5 minutes", async () => {
    const h = await probeModel("u", "k", "a/b", { timeoutMs: 10, now: () => 0, fetcher: ((_u: RequestInfo | URL, i?: RequestInit) => new Promise((_r, rej) => i?.signal?.addEventListener("abort", () => rej(i.signal!.reason)))) as typeof fetch });
    assert.equal(h.state, "down");
    assert.equal(h.retryAfterMs, 5 * 60_000);
  });

  test("server account identifiers never reach the browser in errors", () => {
    const real = `{"status":404,"detail":"Function 'ee47df99-c92b-4dc9-b3a7-f3fb0f087b73': Not found for account 'hSEItc52VzjI4VT54Jar_9G-bqZabEApQBc0z9eCtsA'"}`;
    const out = redactAccount(real);
    assert.doesNotMatch(out, /hSEItc52|ee47df99/);
    assert.match(redactAccount(`Function id '9fd8dea3-511e-4771-bafb-e6f207d11cc8': DEGRADED function cannot be invoked`), /DEGRADED function cannot be invoked/, "the reason stays");
  });

  test("models found not to chat in testing are left out of the catalog", () => {
    assert.deepEqual(chatModels(["nvidia/ising-calibration-1.5-31b", "bigcode/starcoder2-15b", "perplexity-ai/pplx-decider-v1.3", "nvidia/nemotron-3-ultra-550b-a55b"]), ["nvidia/nemotron-3-ultra-550b-a55b"]);
  });
});

describe("streaming to your own connections", () => {
  const conn: Connections = { ...migrateConnections(null), endpoints: [{ id: "groq", name: "Groq", url: "https://api.groq.test/openai/v1", key: "gsk-mykey1234567", models: ["llama-x"] }] };
  const model: Model = { id: "llama-x", label: "llama-x", provider: "custom", note: "", endpoint: "groq" };

  test("goes straight to that endpoint with its key; NVIDIA goes to the server with no key", async () => {
    const seen: { url: string; auth?: string; body: Record<string, unknown> }[] = [];
    await withFetch((url, init) => { seen.push({ url, auth: (init.headers as Record<string, string>).Authorization, body: JSON.parse(String(init.body)) }); return sse(['{"choices":[{"delta":{"content":"hi"}}]}', "[DONE]"]); }, async () => {
      assert.equal(await drain(streamChat({ model, messages: [{ role: "user", content: "x" }], conn })), "hi");
      await drain(streamChat({ model: { id: "nvidia/a", label: "", provider: "nvidia", note: "" }, messages: [], conn }));
    });
    assert.equal(seen[0].url, "https://api.groq.test/openai/v1/chat/completions");
    assert.equal(seen[0].auth, "Bearer gsk-mykey1234567");
    assert.equal(seen[1].url, "/api/chat");
    assert.equal(seen[1].auth, undefined);
    assert.equal(seen[1].body.apiKey, undefined);
  });

  test("a removed connection is a clear error, not a request somewhere else", async () => {
    await withFetch(() => { throw new Error("must not be called"); }, async () => {
      await assert.rejects(drain(streamChat({ model: { ...model, endpoint: "gone" }, messages: [], conn })), /connection was removed/);
    });
  });

  test("outcomes are reported: ready after the first words, down when paused or unreachable, nothing for rate limits", async () => {
    const outcomes: [string, boolean, string?][] = [];
    setOutcomeSink((m, ok, reason) => outcomes.push([m.id, ok, reason]));
    const nv = (id: string): Model => ({ id, label: "", provider: "nvidia", note: "" });
    await withFetch(() => sse(['{"choices":[{"delta":{"content":"a"}}]}', '{"choices":[{"delta":{"content":"b"}}]}']), async () => { await drain(streamChat({ model: nv("ok/1"), messages: [], conn })); });
    await withFetch(() => sse([`{"detail":"Function id 'x': DEGRADED function cannot be invoked"}`], 400), async () => { await assert.rejects(drain(streamChat({ model: nv("bad/1"), messages: [], conn })), /DEGRADED function cannot be invoked/, "NVIDIA's reason reaches the user"); });
    await withFetch(() => sse(["slow"], 429), async () => { await assert.rejects(drain(streamChat({ model: nv("busy/1"), messages: [], conn }))); });
    await withFetch(() => { throw new TypeError("Failed to fetch"); }, async () => { await assert.rejects(drain(streamChat({ model, messages: [], conn })), /Can't reach Groq/); });
    setOutcomeSink(() => {});
    assert.deepEqual(outcomes, [["ok/1", true, undefined], ["bad/1", false, "Paused by the provider (degraded)"], ["llama-x", false, "Can't reach it from the browser"]]);
  });
});

describe("routing around unavailable models", () => {
  const a: Model = { id: "a/1", label: "A", provider: "nvidia", note: "" };
  const b: Model = { id: "b/1", label: "B", provider: "nvidia", note: "" };
  const input = (available: (m: Model) => boolean) => ({ models: [a, b], available, routing: { ...DEFAULT_ROUTING, fallback: false }, picked: "a/1", power: "medium" as const, defaultTiers: DEFAULT_TIERS });
  test("a down model is swapped for one that works", () => {
    const r = route("answer", "chat", input((m) => m !== a));
    assert.equal(r.primary, b);
  });
  test("when nothing else can take over, the wanted model is still tried", () => {
    const r = route("answer", "chat", { ...input(() => false), connected: () => true });
    assert.equal(r.primary, a, "never null because a check said so");
    assert.match(r.why, /trying it anyway/);
    assert.equal(route("answer", "chat", { ...input(() => false), connected: () => false }).primary, null, "not connected at all: nothing is sent, the draft is kept");
  });
});
