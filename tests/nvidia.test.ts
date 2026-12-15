import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { POST } from "../app/api/chat/route";
import { chatModels, NVIDIA_DEFAULT_URL, nvidiaBase, nvidiaCatalog, resetNvidiaCache } from "../lib/nvidia";

const CATALOG = { data: [{ id: "nvidia/nemotron-3-super-120b-a12b" }, { id: "meta/llama-4-maverick-17b-128e-instruct" }, { id: "nvidia/nv-embedqa-e5-v5" }, { id: "nvidia/llama-3.1-nemoguard-8b-content-safety" }, { id: "deepseek-ai/deepseek-r1" }, { id: "bad id" }, { id: 7 }] };

describe("NVIDIA catalog", () => {
  beforeEach(resetNvidiaCache);

  test("keeps chat models only, NVIDIA's own first", () => {
    assert.deepEqual(chatModels(CATALOG.data.map((m) => m.id)), ["nvidia/nemotron-3-super-120b-a12b", "deepseek-ai/deepseek-r1", "meta/llama-4-maverick-17b-128e-instruct"]);
  });

  test("the endpoint comes from the server's configuration only, and must be a URL", () => {
    assert.equal(nvidiaBase({}), NVIDIA_DEFAULT_URL);
    assert.equal(nvidiaBase({ NVIDIA_BASE_URL: "http://localhost:8000/v1/" }), "http://localhost:8000/v1");
    assert.equal(nvidiaBase({ NVIDIA_BASE_URL: "file:///etc/passwd" }), NVIDIA_DEFAULT_URL);
  });

  test("asks NVIDIA once an hour with the server key; a failure never invents models", async () => {
    let calls = 0;
    let auth = "";
    const fetcher = (async (_url: string, init?: RequestInit) => { calls++; auth = String((init?.headers as Record<string, string>).Authorization); return new Response(JSON.stringify(CATALOG)); }) as typeof fetch;
    assert.equal((await nvidiaCatalog("nvapi-server", { fetcher, now: () => 0 })).length, 3);
    assert.equal(auth, "Bearer nvapi-server");
    await nvidiaCatalog("nvapi-server", { fetcher, now: () => 1000 });
    assert.equal(calls, 1, "cached");
    resetNvidiaCache();
    const down = (async () => new Response("no", { status: 503 })) as unknown as typeof fetch;
    assert.deepEqual(await nvidiaCatalog("k", { fetcher: down }), []);
  });
});

describe("the chat route with a server NVIDIA key", () => {
  const realFetch = globalThis.fetch;
  let sent: { url: string; auth: string; model?: string }[] = [];
  beforeEach(() => {
    resetNvidiaCache();
    sent = [];
    process.env.NVIDIA_API_KEY = "nvapi-server-key-123";
    delete process.env.NVIDIA_BASE_URL;
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const auth = String((init?.headers as Record<string, string>)?.Authorization ?? "");
      if (String(url).endsWith("/models")) return new Response(JSON.stringify(CATALOG));
      sent.push({ url: String(url), auth, model: JSON.parse(String(init?.body)).model });
      return new Response("data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
    }) as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    delete process.env.NVIDIA_API_KEY;
    delete process.env.NVIDIA_BASE_URL;
  });
  const call = (body: Record<string, unknown>) => POST(new Request("http://x/api/chat", { method: "POST", body: JSON.stringify({ provider: "nvidia", messages: [{ role: "user", content: "hi" }], ...body }) }));

  test("errors under the server's key reach the browser without the server's account identifiers", async () => {
    globalThis.fetch = (async (url: string) => {
      if (String(url).endsWith("/models")) return new Response(JSON.stringify(CATALOG));
      return new Response(`{"status":404,"title":"Not Found","detail":"Function 'ee47df99-c92b-4dc9-b3a7-f3fb0f087b73': Not found for account 'hSEItc52VzjI4VT54Jar_9G'"}`, { status: 404, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;
    const res = await call({ model: "deepseek-ai/deepseek-r1" });
    assert.equal(res.status, 404);
    const body = await res.text();
    assert.doesNotMatch(body, /hSEItc52|ee47df99/);
    assert.match(body, /Not found for account/);
  });

  test("catalog models work without a key in the browser; the key used is the server's", async () => {
    assert.equal((await call({ model: "deepseek-ai/deepseek-r1" })).status, 200);
    assert.deepEqual(sent, [{ url: `${NVIDIA_DEFAULT_URL}/chat/completions`, auth: "Bearer nvapi-server-key-123", model: "deepseek-ai/deepseek-r1" }]);
  });

  test("the server key can't be spent on models outside the catalog; your own key can", async () => {
    assert.equal((await call({ model: "someone/private-model" })).status, 400);
    assert.equal((await call({ model: "nvidia/nv-embedqa-e5-v5" })).status, 400, "not a chat model");
    assert.equal((await call({ model: "someone/private-model", apiKey: "nvapi-mine-456" })).status, 200);
    assert.equal(sent.at(-1)?.auth, "Bearer nvapi-mine-456");
  });

  test("no key anywhere: refused; a self-hosted endpoint from the server config is used", async () => {
    delete process.env.NVIDIA_API_KEY;
    assert.equal((await call({ model: "nvidia/nemotron-3-super-120b-a12b" })).status, 401);
    process.env.NVIDIA_API_KEY = "k-123456789";
    process.env.NVIDIA_BASE_URL = "http://localhost:8000/v1";
    await call({ model: "nvidia/nemotron-3-super-120b-a12b" });
    assert.equal(sent.at(-1)?.url, "http://localhost:8000/v1/chat/completions");
  });
});
