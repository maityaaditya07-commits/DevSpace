import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { nemotronThinkingOff, POST, reasoningEffort } from "../app/api/chat/route";
import { resetCloudCache } from "../lib/cloud";
import { resetGuard } from "../lib/guard";
import { POWER, POWER_PROMPT } from "../lib/models";

type Sent = { url: string; body: Record<string, unknown> };

function chat(model: string, power?: string) {
  return POST(new Request("http://t/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ provider: "cloud", cloud: "groq", model, messages: [{ role: "user", content: "hi" }], ...(power ? { power } : {}) }) }));
}

describe("power level", () => {
  let sent: Sent[] = [];
  let reject = false;
  const saved = { fetch: globalThis.fetch, key: process.env.GROQ_API_KEY };
  beforeEach(() => {
    resetCloudCache();
    resetGuard();
    sent = [];
    reject = false;
    process.env.GROQ_API_KEY = "gsk-test-key-1234567";
    globalThis.fetch = (async (u: RequestInfo | URL, init?: RequestInit) => {
      const url = String(u);
      if (url.endsWith("/models")) return Response.json({ data: [{ id: "openai/gpt-oss-120b" }, { id: "qwen/qwen3.8-27b" }] });
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      sent.push({ url, body });
      if (reject && "reasoning_effort" in body) return Response.json({ error: { message: "unknown parameter: reasoning_effort" } }, { status: 400 });
      return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', { headers: { "Content-Type": "text/event-stream" } });
    }) as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = saved.fetch;
    if (saved.key === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = saved.key;
  });

  test("every level changes what the model is told, except the default", () => {
    assert.deepEqual(POWER.map((p) => p.id), ["low", "medium", "high", "max"]);
    assert.equal(POWER_PROMPT.medium, "");
    for (const p of ["low", "high", "max"] as const) assert.ok(POWER_PROMPT[p].length > 10);
  });

  test("Nemotron on NVIDIA thinks except at Low, or when a retry asks for no thinking", async () => {
    assert.equal(nemotronThinkingOff("nvidia", "nvidia/nemotron-3.5-super-vl-120b-a12b", "medium"), false);
    assert.equal(nemotronThinkingOff("nvidia", "nvidia/nemotron-3.5-super-vl-120b-a12b", "max", true), true);
    assert.equal(nemotronThinkingOff("nvidia", "nvidia/nemotron-3.5-super-vl-120b-a12b", "low"), true);
    assert.equal(nemotronThinkingOff("nvidia", "nvidia/nemotron-3.5-super-vl-120b-a12b", "high"), false);
    assert.equal(nemotronThinkingOff("nvidia", "nvidia/nemotron-3.5-super-vl-120b-a12b", "max"), false);
    assert.equal(nemotronThinkingOff("nvidia", "qwen/qwen4-35b-a3b", "low"), false);
    assert.equal(nemotronThinkingOff("cloud", "nvidia/nemotron-3.5-super-vl:free", "low"), false);
    const saved = process.env.NVIDIA_API_KEY;
    process.env.NVIDIA_API_KEY = "nvapi-test-key-12345678";
    try {
      const nv = (power: string) => POST(new Request("http://t/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ provider: "nvidia", model: "nvidia/nemotron-3.5-super-vl-120b-a12b", messages: [{ role: "user", content: "hi" }], power }) }));
      await nv("low");
      assert.deepEqual(sent.at(-1)!.body.chat_template_kwargs, { enable_thinking: false });
      await nv("medium");
      assert.ok(!("chat_template_kwargs" in sent.at(-1)!.body));
      await nv("max");
      assert.ok(!("chat_template_kwargs" in sent.at(-1)!.body));
    } finally {
      if (saved === undefined) delete process.env.NVIDIA_API_KEY;
      else process.env.NVIDIA_API_KEY = saved;
    }
  });

  test("gpt-oss gets its own reasoning effort; other models don't", () => {
    assert.equal(reasoningEffort("openai/gpt-oss-120b", "low"), "low");
    assert.equal(reasoningEffort("@cf/openai/gpt-oss-20b", "medium"), "medium");
    assert.equal(reasoningEffort("openai/gpt-oss-120b", "high"), "high");
    assert.equal(reasoningEffort("openai/gpt-oss-120b", "max"), "high");
    assert.equal(reasoningEffort("openai/gpt-oss-120b", "turbo"), null, "unknown levels are ignored");
    assert.equal(reasoningEffort("qwen/qwen3.8-27b", "max"), null);
  });

  test("the chat route sends it to the provider", async () => {
    assert.equal((await chat("openai/gpt-oss-120b", "max")).status, 200);
    assert.equal(sent[0].body.reasoning_effort, "high");
    await chat("qwen/qwen3.8-27b", "max");
    assert.ok(!("reasoning_effort" in sent[1].body), "not for models without a known effort setting");
    await chat("openai/gpt-oss-120b");
    assert.ok(!("reasoning_effort" in sent[2].body), "nothing when no level is sent");
  });

  test("a host that rejects the setting gets the request again without it", async () => {
    reject = true;
    const res = await chat("openai/gpt-oss-120b", "low");
    assert.equal(res.status, 200);
    assert.equal(sent.length, 2);
    assert.equal(sent[0].body.reasoning_effort, "low");
    assert.ok(!("reasoning_effort" in sent[1].body));
  });
});
