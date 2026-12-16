import { test } from "node:test";
import assert from "node:assert/strict";
import { DROPPED, resilientStream } from "../lib/sse";
import { NetworkError, ProviderError, streamChat } from "../lib/stream";
import { DEFAULT_CONNECTIONS } from "../lib/connections";
import { shouldFallBack } from "../lib/router";

const nv = { id: "nvidia/a", label: "", provider: "nvidia" as const, note: "" };
const drain = async (it: AsyncIterable<string>) => { let s = ""; for await (const c of it) s += c; return s; };
const read = async (s: ReadableStream<Uint8Array>) => new Response(s).text();
const chunk = (t: string) => new TextEncoder().encode(t);
const withFetch = async (fake: () => Response | Promise<Response>, run: () => Promise<void>) => {
  const saved = globalThis.fetch;
  globalThis.fetch = (async () => fake()) as unknown as typeof fetch;
  try { await run(); } finally { globalThis.fetch = saved; }
};

test("server: a provider that stops mid-reply ends with a readable error event, not a cut connection", async () => {
  let n = 0;
  const upstream = new ReadableStream<Uint8Array>({ pull(c) { if (n++ === 0) c.enqueue(chunk('data: {"choices":[{"delta":{"content":"Hel')); else c.error(new Error("socket hang up")); } });
  const out = await read(resilientStream(upstream));
  assert.match(out, /^data: \{"choices"/);
  assert.match(out, new RegExp(`\\ndata: \\{"error":\\{"message":"${DROPPED}","code":502\\}\\}\\n\\n$`));
});

test("server: quiet stretches get keep-alive comments; normal streams pass through unchanged", async () => {
  const upstream = new ReadableStream<Uint8Array>({ async start(c) { await new Promise((r) => setTimeout(r, 60)); c.enqueue(chunk("data: [DONE]\n\n")); c.close(); } });
  const out = await read(resilientStream(upstream, { heartbeatMs: 20 }));
  assert.match(out, /^(: keepalive\n\n)+data: \[DONE\]\n\n$/);
  const plain = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(chunk("data: a\n\n")); c.close(); } });
  assert.equal(await read(resilientStream(plain)), "data: a\n\n");
});

test("client: a failed connection is retried and the reply arrives", async () => {
  let calls = 0;
  await withFetch(() => {
    if (calls++ < 2) throw new TypeError("Failed to fetch");
    return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n');
  }, async () => {
    assert.equal(await drain(streamChat({ model: nv, messages: [], conn: DEFAULT_CONNECTIONS })), "ok");
  });
  assert.equal(calls, 3);
});

test("client: after the retries a clear network error, which the router may route to another model", async () => {
  let calls = 0;
  await withFetch(() => { calls++; throw new TypeError("Failed to fetch"); }, async () => {
    await assert.rejects(drain(streamChat({ model: nv, messages: [], conn: DEFAULT_CONNECTIONS })), (e) => e instanceof NetworkError && /couldn't be reached/.test(e.message) && shouldFallBack(e));
  });
  assert.equal(calls, 3);
});

test("client: a drop after text arrived is not retried (it would repeat the reply) and says what happened", async () => {
  let calls = 0;
  await withFetch(() => {
    calls++;
    let n = 0;
    return new Response(new ReadableStream<Uint8Array>({ pull(c) { if (n++ === 0) c.enqueue(chunk('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n')); else c.error(new TypeError("network error")); } }));
  }, async () => {
    const got: string[] = [];
    await assert.rejects((async () => { for await (const t of streamChat({ model: nv, messages: [], conn: DEFAULT_CONNECTIONS })) got.push(t); })(), /dropped during the reply/);
    assert.deepEqual(got, ["partial"]);
  });
  assert.equal(calls, 1);
});

test("client: the server's dropped-provider event becomes a provider error (falls back to another model)", async () => {
  await withFetch(() => new Response(`data: ${JSON.stringify({ error: { message: DROPPED, code: 502 } })}\n\n`), async () => {
    await assert.rejects(drain(streamChat({ model: nv, messages: [], conn: DEFAULT_CONNECTIONS })), (e) => e instanceof ProviderError && shouldFallBack(e));
  });
});
