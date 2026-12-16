import { test } from "node:test";
import assert from "node:assert/strict";
import { DROPPED, resilientStream } from "../lib/sse";
import { dropOverlap, incompleteReason, joinContinuation, NetworkError, ProviderError, RESTART, streamChat } from "../lib/stream";
import { joinChunk } from "../lib/restart";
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

test("client: a reply cut off partway is answered again from the start, replacing the unfinished text", async () => {
  const bodies: { role: string; content: unknown }[][] = [];
  const saved = globalThis.fetch;
  globalThis.fetch = (async (_u: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)).messages);
    if (bodies.length === 1) {
      let n = 0;
      return new Response(new ReadableStream<Uint8Array>({ pull(c) { if (n++ === 0) c.enqueue(chunk('data: {"choices":[{"delta":{"content":"First part of a long answer, "}}]}\n\n')); else c.error(new TypeError("network error")); } }));
    }
    return new Response('data: {"choices":[{"delta":{"content":"The whole answer, from the start."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  }) as unknown as typeof fetch;
  const seen: string[] = [];
  try {
    let text = "";
    for await (const c of streamChat({ model: nv, messages: [{ role: "user", content: "q" }], conn: DEFAULT_CONNECTIONS })) { seen.push(c); text = joinChunk(text, c); }
    assert.equal(text, "The whole answer, from the start.");
  } finally { globalThis.fetch = saved; }
  assert.ok(seen.includes(RESTART), "the reader is told to drop the unfinished text");
  assert.equal(bodies.length, 2);
  assert.deepEqual(bodies[1], bodies[0], "asked again exactly as before");
});

test("client: after its restarts a dropped reply stops with a clear message, keeping the last text", async () => {
  let calls = 0;
  await withFetch(() => {
    calls++;
    let n = 0;
    return new Response(new ReadableStream<Uint8Array>({ pull(c) { if (n++ === 0) c.enqueue(chunk(`data: {"choices":[{"delta":{"content":"part ${calls} of the answer that keeps getting cut. "}}]}\n\n`)); else c.error(new TypeError("network error")); } }));
  }, async () => {
    let text = "";
    await assert.rejects((async () => { for await (const t of streamChat({ model: nv, messages: [], conn: DEFAULT_CONNECTIONS })) text = joinChunk(text, t); })(), /dropped during the reply/);
    assert.equal(text, "part 3 of the answer that keeps getting cut. ");
  });
  assert.equal(calls, 3);
});

test("continuations join cleanly: re-opened fences and repeats are dropped, a restart is recognised", () => {
  const before = "```python\nimport os\n\ndef main():\n    x = 1\n";
  assert.deepEqual(joinContinuation(before, "```python\n    y = 2\n    return x + y\n```"), { restart: false, text: "    y = 2\n    return x + y\n```" });
  assert.equal(joinContinuation(before, "```python\nimport os\n\ndef main():\n    x = 1\n    y = 2\n").restart, true);
  assert.equal(joinContinuation("Some prose that ends here and", " then continues.").text, " then continues.");
});

test("overlap between a reply and its continuation is removed; unrelated text is kept", () => {
  assert.equal(dropOverlap("The quick brown fox jumps", "brown fox jumps over the dog"), " over the dog");
  assert.equal(dropOverlap("The quick brown fox", " jumps over"), " jumps over");
  assert.equal(dropOverlap("ends with a", "a new line"), "a new line"); // too short to be a repeat
});

test("client: the server's dropped-provider event becomes a provider error (falls back to another model)", async () => {
  await withFetch(() => new Response(`data: ${JSON.stringify({ error: { message: DROPPED, code: 502 } })}\n\n`), async () => {
    await assert.rejects(drain(streamChat({ model: nv, messages: [], conn: DEFAULT_CONNECTIONS })), (e) => e instanceof ProviderError && shouldFallBack(e));
  });
});

test("unfinished endings are recognised: output limit, recitation, a mid-stream error; finished ones are not", () => {
  assert.equal(incompleteReason("stop", true, "", true), null);
  assert.equal(incompleteReason(null, true, "", true), null);
  assert.equal(incompleteReason("length", true, "", true)?.resumable, true);
  assert.equal(incompleteReason("content_filter: RECITATION", true, "", true)?.resumable, true);
  assert.equal(incompleteReason("content_filter", true, "", true)?.resumable, false);
  assert.match(incompleteReason(null, false, '[{"error": {"code": 503,"message": "This model is currently experiencing high demand."}}]', true)!.message, /high demand/);
  assert.equal(incompleteReason(null, false, "", true)?.resumable, true);
  assert.equal(incompleteReason(null, false, "", false), null);
});

test("a reply cut at the output limit is continued until it finishes", async () => {
  let calls = 0;
  await withFetch(() => {
    calls++;
    return calls === 1
      ? new Response('data: {"choices":[{"delta":{"content":"def a():\\n    return 1\\n\\n"},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n')
      : new Response('data: {"choices":[{"delta":{"content":"def b():\\n    return 2\\n"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  }, async () => {
    assert.equal(await drain(streamChat({ model: nv, messages: [], conn: DEFAULT_CONNECTIONS })), "def a():\n    return 1\n\ndef b():\n    return 2\n");
  });
  assert.equal(calls, 2);
});

test("a safety block is shown as such and not continued", async () => {
  let calls = 0;
  await withFetch(() => { calls++; return new Response('data: {"choices":[{"delta":{"content":"Some text "},"finish_reason":"content_filter"}]}\n\ndata: [DONE]\n\n'); }, async () => {
    await assert.rejects(drain(streamChat({ model: nv, messages: [], conn: DEFAULT_CONNECTIONS })), /content filter/);
  });
  assert.equal(calls, 1);
});

import { politeFetch } from "../lib/engine/tools-web";

test("research tools wait out DevSpace's short per-minute limit once, and give up on long waits", async () => {
  let calls = 0;
  const fetcher = (async () => (++calls === 1 ? new Response("limit", { status: 429, headers: { "Retry-After": "0.01" } }) : new Response("ok"))) as unknown as typeof fetch;
  const res = await politeFetch(fetcher, "/api/search?q=x", { signal: new AbortController().signal });
  assert.equal(await res.text(), "ok");
  assert.equal(calls, 2);
  let n = 0;
  const slow = (async () => { n++; return new Response("limit", { status: 429, headers: { "Retry-After": "3600" } }); }) as unknown as typeof fetch;
  assert.equal((await politeFetch(slow, "/api/search?q=x", { signal: new AbortController().signal })).status, 429);
  assert.equal(n, 1, "an hour-long wait is reported, not waited");
});
