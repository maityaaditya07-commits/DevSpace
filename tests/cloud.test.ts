import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { POST } from "../app/api/chat/route";
import { CLOUD, cloudBase, cloudById, cloudCatalog, cloudChatModels, configuredClouds, openRouterTwin, resetCloudCache } from "../lib/cloud";
import { DEFAULT_TIERS, type Model } from "../lib/models";
import { resetNvidiaCache } from "../lib/nvidia";
import { DEFAULT_ROUTING, route, tierOf } from "../lib/routing";
import { tasksOf } from "../lib/tasks";

const OR_IDS = ["nvidia/nemotron-3-ultra-550b-a55b", "nvidia/nemotron-3-ultra-550b-a55b:free", "nvidia/nemotron-3.5-lightning", "nvidia/nemotron-3.5-lightning:free", "meta/llama-4:free", "openai/gpt-x"];

describe("cloud providers", () => {
  test("every provider has a fixed https address and its own key variable", () => {
    for (const p of CLOUD) {
      assert.match(p.base, /^https:\/\/[a-z0-9.-]+\//);
      assert.match(p.env, /^[A-Z_]+$/);
    }
    assert.deepEqual(configuredClouds({ GROQ_API_KEY: "gsk", MISTRAL_API_KEY: " " }).map((p) => p.id), ["groq"], "blank keys don't count");
  });

  test("Hugging Face's billed chat models aren't offered; Groq's speech models aren't chat models", () => {
    assert.equal(cloudById("huggingface"), null);
    assert.deepEqual(cloudChatModels(cloudById("groq")!, { data: [{ id: "openai/gpt-oss-120b" }, { id: "canopylabs/orpheus-v1-english" }, { id: "playai-tts" }, { id: "whisper-large-v3" }] }).map((m) => m.id), ["openai/gpt-oss-120b"]);
  });

  test("Z.ai: an account with no free allowance offers nothing (checked once, then cached)", async () => {
    resetCloudCache();
    const zai = cloudById("zai")!;
    let probes = 0;
    const fetcher = (async (url: RequestInfo | URL) => {
      if (String(url).endsWith("/models")) return Response.json({ data: [{ id: "glm-5.3-flash" }] });
      probes++;
      return new Response('{"error":{"code":"1113","message":"Insufficient balance or no resource package. Please recharge."}}', { status: 429 });
    }) as typeof fetch;
    assert.deepEqual(await cloudCatalog(zai, "k", { fetcher, now: () => 0 }), []);
    assert.deepEqual(await cloudCatalog(zai, "k", { fetcher, now: () => 1000 }), []);
    assert.equal(probes, 1, "cached for an hour");
    resetCloudCache();
    const ok = (async (url: RequestInfo | URL) => (String(url).endsWith("/models") ? Response.json({ data: [{ id: "glm-5.3-flash" }] }) : new Response('{"error":{"message":"overloaded"}}', { status: 429 }))) as typeof fetch;
    assert.deepEqual((await cloudCatalog(zai, "k", { fetcher: ok, now: () => 0 })).map((m) => m.id), ["glm-5.3-flash"], "only the no-allowance answer hides it");
  });

  test("free only: no paid-only host is offered, and OpenRouter offers only its free models", () => {
    for (const paid of ["together", "fireworks", "deepinfra", "deepseek"]) assert.equal(cloudById(paid), null, `${paid} is paid-only`);
    const or = cloudById("openrouter")!;
    assert.deepEqual(cloudChatModels(or, { data: OR_IDS.map((id) => ({ id, context_length: 262144 })) }).map((m) => m.id), ["meta/llama-4:free", "nvidia/nemotron-3-ultra-550b-a55b:free", "nvidia/nemotron-3.5-lightning:free"]);
    assert.deepEqual(cloudChatModels(cloudById("zai")!, { data: [{ id: "glm-4.7-flash" }, { id: "glm-5.3-flashx" }, { id: "glm-5" }] }).map((m) => m.id), ["glm-4.7-flash"], "Z.ai: its free Flash models, not the paid FlashX");
    assert.deepEqual(cloudChatModels(cloudById("cohere")!, { data: [{ id: "command-a" }, { id: "cohere-transcribe-2.0" }] }).map((m) => m.id), ["command-a"], "speech models are not chat models");
    assert.deepEqual(cloudChatModels(or, { data: [{ id: "x/toolcall-fast:free" }, { id: "x/chat:free" }] }).map((m) => m.id), ["x/chat:free"], "tool-call-only models can't chat");
    assert.deepEqual(cloudChatModels(cloudById("groq")!, [{ id: "a/chat", type: "chat" }, { id: "a/embed-x", type: "embedding" }, { id: "b/img", type: "image" }, { id: "bad id!" }]).map((m) => m.id), ["a/chat"], "bare arrays and model types");
    assert.equal(cloudChatModels(cloudById("groq")!, { data: [{ id: "llama-3.3-70b-versatile", context_window: 131072 }, { id: "whisper-large-v3" }] })[0].contextTokens, 131072);
  });

  test("the OpenRouter twin of an NVIDIA model is its free variant", () => {
    assert.equal(openRouterTwin("nvidia/nemotron-3-ultra-550b-a55b", OR_IDS), "nvidia/nemotron-3-ultra-550b-a55b:free");
    assert.equal(openRouterTwin("nvidia/nemotron-3.5-lightning-30b-a3b", OR_IDS), "nvidia/nemotron-3.5-lightning:free", "OpenRouter's shorter name");
    assert.equal(openRouterTwin("nvidia/nemotron-3.5-bolt-e4b", OR_IDS), null);
    assert.equal(openRouterTwin("nvidia/nemotron-3-ultra-550b-a55b", ["nvidia/nemotron-3-ultra-550b-a55b"]), null, "never a paid one");
  });

  test("Cloudflare's address needs a valid account id from the server's settings", () => {
    const cf = cloudById("cloudflare")!;
    assert.equal(cloudBase(cf, { CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef" }), "https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/ai/v1");
    assert.equal(cloudBase(cf, { CLOUDFLARE_ACCOUNT_ID: "../../evil" }), null);
    assert.deepEqual(configuredClouds({ CLOUDFLARE_API_TOKEN: "t" }).map((p) => p.id), [], "a token without an account isn't enough");
  });
});

describe("what models are for", () => {
  test("tags from names and context size", () => {
    assert.ok(tasksOf("nvidia/nemotron-3-ultra-550b-a55b").includes("reasoning"));
    assert.ok(tasksOf("qwen/qwen3-coder-480b").includes("coding"));
    assert.ok(tasksOf("nvidia/nemotron-3.5-super-vl-120b-a12b").includes("vision"));
    assert.ok(tasksOf("gemini-3.5-flash-lite").includes("fast"));
    assert.ok(tasksOf("x/model", 1_000_000).includes("long"));
    assert.deepEqual(tasksOf("x/plain"), []);
  });

  test("Auto picks a model built for the job, within the tier it wants", () => {
    const m = (id: string, tasks: Model["tasks"]): Model => ({ id, label: id, provider: "cloud", endpoint: "groq", note: "", tasks });
    const general = m("general-70b", ["reasoning"]);
    const coder = m("coder-480b", ["coding", "reasoning"]);
    const quick = m("quick-8b", ["fast"]);
    const input = { models: [general, coder, quick], available: () => true, routing: { ...DEFAULT_ROUTING, chat: "auto", code: "auto" }, picked: null, power: "medium" as const, defaultTiers: DEFAULT_TIERS };
    assert.equal(tierOf(quick, input), "light");
    assert.equal(tierOf(general, input), "strong");
    assert.equal(route("plan", "code", input).primary, general, "planning: the first strong reasoning model");
    assert.equal(route("execute", "code", input).primary?.tasks?.includes("coding") || route("execute", "code", input).primary === quick, true);
    assert.equal(route("light", "chat", input).primary, quick);
    const strongCoder = route("answer", "code", { ...input, power: "high" as const }).primary;
    assert.equal(strongCoder, coder, "careful work in Code: the strong coding model");
  });
});

describe("the chat route with cloud providers", () => {
  const realFetch = globalThis.fetch;
  let sent: { url: string; auth: string; model: string }[] = [];
  let nvidiaStatus = 200;
  beforeEach(() => {
    resetCloudCache();
    resetNvidiaCache();
    sent = [];
    nvidiaStatus = 200;
    process.env.NVIDIA_API_KEY = "nvapi-server";
    process.env.OPENROUTER_API_KEY = "sk-or-server";
    process.env.GROQ_API_KEY = "gsk-server";
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const u = String(url);
      const auth = String((init?.headers as Record<string, string>)?.Authorization ?? "");
      if (u === "https://openrouter.ai/api/v1/models") return new Response(JSON.stringify({ data: OR_IDS.map((id) => ({ id })) }));
      if (u === "https://api.groq.com/openai/v1/models") return new Response(JSON.stringify({ data: [{ id: "llama-3.3-70b-versatile" }] }));
      if (u.endsWith("/models")) return new Response(JSON.stringify({ data: [{ id: "nvidia/nemotron-3-ultra-550b-a55b" }] }));
      sent.push({ url: u, auth, model: JSON.parse(String(init?.body)).model });
      if (u.includes("nvidia") && nvidiaStatus !== 200) return new Response(`{"message":"queue max_wait_ms limit reached","type":"Overloaded"}`, { status: nvidiaStatus });
      return new Response("data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
    }) as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    for (const k of ["NVIDIA_API_KEY", "OPENROUTER_API_KEY", "GROQ_API_KEY"]) delete process.env[k];
  });
  const call = (body: Record<string, unknown>) => POST(new Request("http://x/api/chat", { method: "POST", body: JSON.stringify({ messages: [{ role: "user", content: "hi" }], ...body }) }));

  test("a cloud model goes to that provider's fixed address with the server's key", async () => {
    const res = await call({ provider: "cloud", cloud: "groq", model: "llama-3.3-70b-versatile" });
    assert.equal(res.status, 200);
    assert.deepEqual(sent, [{ url: "https://api.groq.com/openai/v1/chat/completions", auth: "Bearer gsk-server", model: "llama-3.3-70b-versatile" }]);
  });

  test("unknown providers, unlisted models and unconfigured providers are refused", async () => {
    assert.equal((await call({ provider: "cloud", cloud: "evil.example", model: "x" })).status, 400);
    assert.equal((await call({ provider: "cloud", cloud: "groq", model: "not-listed" })).status, 400);
    assert.equal((await call({ provider: "cloud", cloud: "cerebras", model: "llama" })).status, 401);
    assert.equal(sent.length, 0, "nothing was sent anywhere");
  });

  test("NVIDIA overloaded: after its retries, the same model is served through OpenRouter", async () => {
    nvidiaStatus = 503;
    const res = await call({ provider: "nvidia", model: "nvidia/nemotron-3-ultra-550b-a55b" });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("X-DevSpace-Via"), "openrouter");
    assert.ok(sent.filter((s) => s.url.includes("nvidia")).length >= 2, "NVIDIA was retried first");
    assert.deepEqual(sent.at(-1), { url: "https://openrouter.ai/api/v1/chat/completions", auth: "Bearer sk-or-server", model: "nvidia/nemotron-3-ultra-550b-a55b:free" });
  });

  test("no failover when NVIDIA answers, or without an OpenRouter key", async () => {
    assert.equal((await call({ provider: "nvidia", model: "nvidia/nemotron-3-ultra-550b-a55b" })).headers.get("X-DevSpace-Via"), null);
    delete process.env.OPENROUTER_API_KEY;
    nvidiaStatus = 503;
    const res = await call({ provider: "nvidia", model: "nvidia/nemotron-3-ultra-550b-a55b" });
    assert.equal(res.status, 503);
    assert.ok(sent.every((s) => !s.url.includes("openrouter")));
  });
});
