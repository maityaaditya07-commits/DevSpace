import { test } from "node:test";
import assert from "node:assert/strict";
import { DROPPED, resilientStream } from "../lib/sse";
import { dropOverlap, NetworkError, ProviderError, RESUME_LIMIT, RESUME_PROMPT, streamChat } from "../lib/stream";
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

test("client: a reply cut off partway is continued from where it stopped, as one reply", async () => {
  const bodies: { role: string; content: unknown }[][] = [];
  const saved = globalThis.fetch;
  globalThis.fetch = (async (_u: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)).messages);
    if (bodies.length === 1) {
      let n = 0;
      return new Response(new ReadableStream<Uint8Array>({ pull(c) { if (n++ === 0) c.enqueue(chunk('data: {"choices":[{"delta":{"content":"First part of a long answer, "}}]}\n\n')); else c.error(new TypeError("network error")); } }));
    }
    // the model repeats the last words before continuing; the repeat is trimmed
    return new Response('data: {"choices":[{"delta":{"content":"of a long answer, and the rest."}}]}\n\ndata: [DONE]\n\n');
  }) as unknown as typeof fetch;
  try {
    assert.equal(await drain(streamChat({ model: nv, messages: [{ role: "user", content: "q" }], conn: DEFAULT_CONNECTIONS })), "First part of a long answer, and the rest.");
  } finally { globalThis.fetch = saved; }
  assert.equal(bodies.length, 2);
  assert.deepEqual(bodies[1].slice(-2).map((m) => m.role), ["assistant", "user"]);
  assert.equal(bodies[1].at(-2)!.content, "First part of a long answer, ");
  assert.equal(bodies[1].at(-1)!.content, RESUME_PROMPT);
});

test("client: resuming stops after its limit with a clear message, keeping what arrived", async () => {
  let calls = 0;
  await withFetch(() => {
    calls++;
    let n = 0;
    return new Response(new ReadableStream<Uint8Array>({ pull(c) { if (n++ === 0) c.enqueue(chunk(`data: {"choices":[{"delta":{"content":"part ${calls} of the answer that keeps getting cut. "}}]}\n\n`)); else c.error(new TypeError("network error")); } }));
  }, async () => {
    const got: string[] = [];
    await assert.rejects((async () => { for await (const t of streamChat({ model: nv, messages: [], conn: DEFAULT_CONNECTIONS })) got.push(t); })(), /dropped during the reply/);
    assert.match(got.join(""), /^part 1 of the answer/);
  });
  assert.equal(calls, RESUME_LIMIT + 1);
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
