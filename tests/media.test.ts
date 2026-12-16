// MOCKED tests: every network call here is a fake. Live tests against real services are in the report.
import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import { createMedia, MEDIA_PROVIDERS, MediaError, mediaOptions, pcmToWav, recordOutcome, resetMediaHealth } from "../lib/media";
import { cleanTranscript, transcribe } from "../lib/transcribe";
import { buildCall, cancelVideo, findVideo, jobStatus, resetVideoJobs, sameHost, startVideo, takeVideo } from "../lib/video";
import { encodeWav, heardSomething, micError } from "../lib/voice";

const e = { GEMINI_API_KEY: "AIza-server" };
const fetchOf = (fn: (url: string, init?: RequestInit) => Response | Promise<Response>) => (async (u: RequestInfo | URL, i?: RequestInit) => fn(String(u), i)) as typeof fetch;
const wav = (bytes = 4000) => { const w = new Uint8Array(bytes); w.set([82, 73, 70, 70]); return w; };

describe("media providers", () => {
  beforeEach(resetMediaHealth);

  test("free only, each with capabilities, auth and a fixed https address", () => {
    for (const p of MEDIA_PROVIDERS) {
      assert.ok(["free", "free-tier", "free-daily-allowance"].includes(p.cost), `${p.id} is free`);
      assert.match(p.endpoint, /^https:\/\//);
      assert.ok(p.capabilities.length);
    }
    const caps = new Set(MEDIA_PROVIDERS.flatMap((p) => p.capabilities));
    for (const c of ["image", "text-to-video", "image-to-video", "text-to-speech", "speech-to-text"]) assert.ok(caps.has(c as never), c);
  });

  test("statuses: available, needs setup (naming what), rate-limited with a retry time, back after it passes", () => {
    const at = (id: string, now?: number) => mediaOptions(e, now).find((o) => o.id === id)!;
    assert.equal(at("pollinations").status, "available");
    assert.equal(at("gemini-tts").status, "available");
    assert.equal(at("hf-ltx-video").status, "needs-config");
    assert.match(at("hf-ltx-video").reason!, /HF_TOKEN/);
    assert.match(at("cloudflare-flux").reason!, /CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN/);
    assert.equal(mediaOptions({ ...e, HF_TOKEN: "hf_x" }).find((o) => o.id === "hf-ltx-video")!.status, "available");
    recordOutcome("pollinations", "rate-limited", "Free-tier limit reached", 60_000, 1000);
    assert.equal(at("pollinations", 2000).status, "rate-limited");
    assert.equal(at("pollinations", 2000).retryAt, 61_000);
    assert.equal(at("pollinations", 70_000).status, "available");
    assert.ok(mediaOptions(e).every((o) => o.endpoint === ""), "addresses aren't sent to the browser");
  });
});

describe("images and speech", () => {
  beforeEach(resetMediaHealth);

  test("PCM speech becomes a valid WAV", () => {
    const out = pcmToWav(new Uint8Array([1, 0, 2, 0]), 24_000);
    const v = new DataView(out.buffer);
    assert.equal(String.fromCharCode(...out.slice(0, 4)), "RIFF");
    assert.equal(v.getUint32(24, true), 24_000);
    assert.equal(v.getUint32(40, true), 4);
  });

  test("an image from Pollinations: fixed address, prompt encoded, bytes passed through", async () => {
    let url = "";
    const out = await createMedia({ option: "pollinations", prompt: "a fox & a lamp?" }, { e, fetcher: fetchOf((u) => { url = u; return new Response(new Uint8Array([0xff, 0xd8]), { headers: { "content-type": "image/jpeg" } }); }) });
    assert.match(url, /^https:\/\/image\.pollinations\.ai\/prompt\/a%20fox%20%26%20a%20lamp%3F\?/);
    assert.deepEqual([...out.bytes], [0xff, 0xd8]);
  });

  test("a free limit is a clear 429 and is remembered for the menu", async () => {
    await assert.rejects(createMedia({ option: "pollinations", prompt: "x" }, { e, fetcher: fetchOf(() => new Response("limit", { status: 402 })) }), (err: unknown) => err instanceof MediaError && err.status === 429);
    assert.equal(mediaOptions(e).find((o) => o.id === "pollinations")!.status, "rate-limited");
    await assert.rejects(createMedia({ option: "gemini-tts", prompt: "x" }, { e, fetcher: fetchOf(() => new Response("<html>", { status: 500 })) }), /couldn't create the speech/);
    assert.equal(mediaOptions(e).find((o) => o.id === "gemini-tts")!.status, "unavailable");
  });

  test("speech from Gemini: the server key, the chosen voice, returned as WAV", async () => {
    let voiceName = "";
    const pcm = Buffer.from(new Uint8Array(480)).toString("base64");
    const out = await createMedia({ option: "gemini-tts", prompt: "Hello", voice: "Puck" }, {
      e,
      fetcher: fetchOf((_u, i) => {
        voiceName = JSON.parse(String(i?.body)).generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName;
        return Response.json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/L16;codec=pcm;rate=24000", data: pcm } }] } }] });
      }),
    });
    assert.equal(voiceName, "Puck");
    assert.equal(out.type, "audio/wav");
  });

  test("bad requests never reach a service; video isn't made through this path", async () => {
    const never = fetchOf(() => { throw new Error("must not be called"); });
    await assert.rejects(createMedia({ option: "pollinations", prompt: "   " }, { e, fetcher: never }), /Describe/);
    await assert.rejects(createMedia({ option: "pollinations", prompt: "x".repeat(2001) }, { e, fetcher: never }), /2,000/);
    await assert.rejects(createMedia({ option: "hf-ltx-video", prompt: "a cat" }, { e, fetcher: never }), /Unknown option/);
    await assert.rejects(createMedia({ option: "https://evil.example", prompt: "a cat" }, { e, fetcher: never }), /Unknown option/);
    await assert.rejects(createMedia({ option: "gemini-tts", prompt: "hi" }, { e: {}, fetcher: never }), /needs GEMINI_API_KEY/);
  });
});

describe("speech-to-text", () => {
  beforeEach(resetMediaHealth);

  test("Gemini transcription first; a failing model falls back only to another transcription model", async () => {
    const tried: string[] = [];
    const t = await transcribe(wav(), "audio/wav", {
      e,
      fetcher: fetchOf((u, i) => {
        const model = /models\/([^:]+):/.exec(u)![1];
        tried.push(model);
        assert.equal(JSON.parse(String(i?.body)).contents[0].parts[1].inlineData.mimeType, "audio/wav");
        if (model === "gemini-3.5-transcribe") return new Response("busy", { status: 503 });
        return Response.json({ candidates: [{ content: { parts: [{ text: "Hello there." }] } }] });
      }),
    });
    assert.deepEqual(t, { text: "Hello there.", by: "Gemini" });
    assert.deepEqual(tried, ["gemini-3.5-transcribe", "gemini-transcribe-1"]);
  });

  test("Groq Whisper when Gemini can't; rate limits say so", async () => {
    const t = await transcribe(wav(), "audio/webm;codecs=opus", {
      e: { ...e, GROQ_API_KEY: "gsk" },
      fetcher: fetchOf((u) => (u.includes("groq") ? Response.json({ text: " hola " }) : new Response("quota", { status: 429 }))),
    });
    assert.deepEqual(t, { text: "hola", by: "Whisper (Groq)" });
    await assert.rejects(transcribe(wav(), "audio/wav", { e, fetcher: fetchOf(() => new Response("quota", { status: 429 })) }), (err: unknown) => err instanceof MediaError && err.status === 429);
  });

  test("empty, oversized, non-audio and unconfigured requests are refused before any call", async () => {
    const never = fetchOf(() => { throw new Error("must not be called"); });
    await assert.rejects(transcribe(new Uint8Array(10), "audio/wav", { e, fetcher: never }), /empty/);
    await assert.rejects(transcribe(wav(16 * 1024 * 1024), "audio/wav", { e, fetcher: never }), /too long/);
    await assert.rejects(transcribe(wav(), "text/html", { e, fetcher: never }), /audio format/);
    await assert.rejects(transcribe(wav(), "audio/wav", { e: {}, fetcher: never }), (err: unknown) => err instanceof MediaError && err.status === 409);
  });

  test("'no speech' replies count as empty", () => {
    assert.equal(cleanTranscript("[No speech]"), "");
    assert.equal(cleanTranscript("(silence)"), "");
    assert.equal(cleanTranscript("“Hello.”"), "Hello.");
  });

  test("the browser recorder makes 16 kHz WAV, and knows silence and mic errors", () => {
    const tone = Float32Array.from({ length: 48_000 }, (_, i) => Math.sin(i / 10) * 0.5);
    const out = encodeWav([tone], 48_000);
    const v = new DataView(out.buffer);
    assert.equal(v.getUint32(24, true), 16_000);
    assert.equal(v.getUint32(40, true), 16_000 * 2, "one second at 16 kHz, 16-bit");
    assert.equal(heardSomething(0.001, 3), false);
    assert.equal(heardSomething(0.2, 0.2), false, "too short");
    assert.equal(heardSomething(0.2, 2), true);
    assert.match(micError({ name: "NotAllowedError" }), /blocked/);
    assert.match(micError({ name: "NotFoundError" }), /No microphone/);
  });
});

describe("video jobs (against a fake Gradio Space)", () => {
  beforeEach(() => { resetVideoJobs(); resetMediaHealth(); });
  const ve = { HF_TOKEN: "hf_test" };
  const host = "https://lightricks-ltx-video-distilled.hf.space";
  const sse = (msgs: object[]) => new Response(msgs.map((m) => `data: ${JSON.stringify(m)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  const space = (complete: object, seen: { url: string; auth?: string; body?: string }[] = []) =>
    fetchOf((u, i) => {
      seen.push({ url: u, auth: (i?.headers as Record<string, string> | undefined)?.Authorization, body: typeof i?.body === "string" ? i.body : undefined });
      if (u.endsWith("/config")) return Response.json({ dependencies: [{ api_name: "x" }, { api_name: "text_to_video", id: 7 }, { api_name: "image_to_video", id: 8 }] });
      if (u.endsWith("/gradio_api/upload")) return Response.json(["/tmp/gradio/start.png"]);
      if (u.endsWith("/gradio_api/queue/join")) return Response.json({ event_id: "e1" });
      if (u.includes("/gradio_api/queue/data")) return sse([{ msg: "estimation", rank: 1, rank_eta: 30 }, { msg: "process_starts" }, { msg: "progress", progress_data: [{ index: 3, length: 6, desc: "Denoising" }] }, complete]);
      if (u.startsWith(`${host}/gradio_api/file=`)) return new Response(new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]), { headers: { "content-type": "video/mp4" } });
      return new Response("unexpected", { status: 500 });
    });
  const until = async (id: string, states: string[]) => { for (let i = 0; i < 100; i++) { const s = jobStatus(id); if (s && states.includes(s.state)) return s; await new Promise((r) => setTimeout(r, 5)); } throw new Error("timeout"); };

  test("text-to-video: queue, progress, the clip downloaded from the Space with the token, handed over once", async () => {
    const seen: { url: string; auth?: string; body?: string }[] = [];
    const job = startVideo({ option: "hf-ltx-video", prompt: "a paper boat" }, { e: ve, fetcher: space({ msg: "process_completed", success: true, output: { data: [{ video: { path: "/tmp/gradio/out.mp4", url: `${host}/gradio_api/file=/tmp/gradio/out.mp4` } }, 42] } }, seen) });
    assert.equal(job.state, "queued");
    const done = await until(job.id, ["done", "failed"]);
    assert.equal(done.state, "done", done.error);
    const join = JSON.parse(seen.find((s) => s.url.endsWith("/queue/join"))!.body!);
    assert.equal(join.fn_index, 7);
    assert.equal(join.data[0], "a paper boat");
    assert.equal(join.data[6], "text-to-video");
    assert.ok(seen.every((s) => s.auth === "Bearer hf_test"), "the server's token on every call");
    assert.equal(takeVideo(job.id)?.type, "video/mp4");
    assert.equal(takeVideo(job.id), null, "handed over once");
  });

  test("image-to-video uploads the picture first and sends it as the start frame", async () => {
    const seen: { url: string; body?: string }[] = [];
    const png = "data:image/png;base64," + Buffer.from([137, 80, 78, 71]).toString("base64");
    const job = startVideo({ option: "hf-ltx-video", prompt: "make it move", image: png }, { e: ve, fetcher: space({ msg: "process_completed", success: true, output: { data: [{ video: { url: `${host}/gradio_api/file=/tmp/x.mp4` } }] } }, seen) });
    assert.equal((await until(job.id, ["done", "failed"])).state, "done");
    const join = JSON.parse(seen.find((s) => s.url.endsWith("/queue/join"))!.body!);
    assert.equal(join.fn_index, 8);
    assert.deepEqual(join.data[2].path, "/tmp/gradio/start.png");
  });

  test("a used-up free GPU quota fails clearly and marks the provider rate-limited", async () => {
    const job = startVideo({ option: "hf-ltx-video", prompt: "x" }, { e: ve, fetcher: space({ msg: "process_completed", success: false, output: { error: "You have exceeded your GPU quota (60s requested vs. 0s left)." } }) });
    const s = await until(job.id, ["failed", "done"]);
    assert.equal(s.state, "failed");
    assert.match(s.error!, /quota/);
    assert.equal(mediaOptions(ve).find((o) => o.id === "hf-ltx-video")!.status, "rate-limited");
  });

  test("a clip on another host is never fetched", async () => {
    const job = startVideo({ option: "hf-ltx-video", prompt: "x" }, { e: ve, fetcher: space({ msg: "process_completed", success: true, output: { data: [{ video: { url: "https://evil.example/x.mp4" } }] } }) });
    assert.match((await until(job.id, ["failed", "done"])).error ?? "", /no clip/);
  });

  test("cancel, limits, and requests refused before any call", () => {
    const never = fetchOf(() => new Promise<Response>(() => {}));
    assert.throws(() => startVideo({ option: "hf-ltx-video", prompt: "x" }, { e: {}, fetcher: never }), /HF_TOKEN/);
    assert.throws(() => startVideo({ option: "pollinations", prompt: "x" }, { e: ve, fetcher: never }), /Unknown option/);
    assert.throws(() => startVideo({ option: "hf-ltx-video", prompt: " " }, { e: ve, fetcher: never }), /Describe/);
    const a = startVideo({ option: "hf-ltx-video", prompt: "a" }, { e: ve, fetcher: never });
    startVideo({ option: "hf-cogvideox", prompt: "b" }, { e: ve, fetcher: never });
    assert.throws(() => startVideo({ option: "hf-ltx-video", prompt: "c" }, { e: ve, fetcher: never }), /already being made/);
    assert.equal(cancelVideo(a.id), true);
    assert.equal(jobStatus(a.id)?.state, "cancelled");
  });

  test("helpers: calls per Space, finding the clip, same-host check", () => {
    const ltx = MEDIA_PROVIDERS.find((p) => p.id === "hf-ltx-video")!;
    const cog = MEDIA_PROVIDERS.find((p) => p.id === "hf-cogvideox")!;
    assert.equal(buildCall(ltx, "p", null).api, "text_to_video");
    assert.equal(buildCall(cog, "p", { path: "x" }).data[1] !== null, true);
    assert.equal(findVideo([{ video: { path: "/tmp/a.mp4" } }], host), `${host}/gradio_api/file=/tmp/a.mp4`);
    assert.equal(findVideo([{ image: { url: `${host}/x.png` } }], host), null);
    assert.equal(sameHost(`${host}/gradio_api/file=x`, host), true);
    assert.equal(sameHost("https://lightricks-ltx-video-distilled.hf.space.evil.example/x", host), false);
  });
});

import { createImage as makeImage } from "../lib/media";

describe("image creation keeps working when one free service is limited", () => {
  const env = { CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef", CLOUDFLARE_API_TOKEN: "tok" };
  const jpeg = () => new Response(new Uint8Array([255, 216, 255]), { headers: { "Content-Type": "image/jpeg" } });
  beforeEach(() => resetMediaHealth());

  test("Pollinations' shared limit hands the request to Cloudflare, which is named as the maker", async () => {
    const asked: string[] = [];
    const fetcher = (async (url: string) => {
      asked.push(new URL(String(url)).host);
      if (String(url).includes("pollinations")) return new Response('{"status":402,"error":{"code":"FREE_LIMIT","message":"Free limit reached: 1 image every 45 seconds per network. Retry after 32s"}}', { status: 402, headers: { "Content-Type": "application/json" } });
      return Response.json({ result: { image: Buffer.from([1, 2, 3]).toString("base64") } });
    }) as unknown as typeof fetch;
    const r = await makeImage({ option: "pollinations", prompt: "an apple" }, { fetcher, e: env });
    assert.equal(r.by, "FLUX.1 schnell");
    assert.deepEqual(asked, ["image.pollinations.ai", "api.cloudflare.com"]);
  });

  test("a Cloudflare token refused (IP filter) says what to fix, then Pollinations steps in", async () => {
    const fetcher = (async (url: string) => String(url).includes("cloudflare") ? Response.json({ success: false, errors: [{ code: 10000, message: "Authentication error" }] }, { status: 401 }) : jpeg()) as unknown as typeof fetch;
    const r = await makeImage({ option: "cloudflare-flux", prompt: "an apple" }, { fetcher, e: env });
    assert.equal(r.by, "Sana");
    await assert.rejects(makeImage({ option: "cloudflare-flux", prompt: "an apple" }, { fetcher: (async () => Response.json({ errors: [{ code: 10000, message: "Authentication error" }] }, { status: 401 })) as unknown as typeof fetch, e: env }), /IP address filter/);
  });

  test("with POLLINATIONS_API_KEY the keyed endpoint is used with the key as a bearer token", async () => {
    let seen: { url: string; auth?: string } | null = null;
    const fetcher = (async (url: string, init?: RequestInit) => { seen = { url: String(url), auth: (init?.headers as Record<string, string> | undefined)?.Authorization }; return jpeg(); }) as unknown as typeof fetch;
    await makeImage({ option: "pollinations", prompt: "an apple" }, { fetcher, e: { POLLINATIONS_API_KEY: "sk_test" } });
    assert.match(seen!.url, /^https:\/\/gen\.pollinations\.ai\/image\/an%20apple\?model=flux/);
    assert.equal(seen!.auth, "Bearer sk_test");
  });

  test("a bad prompt is not passed to another service", async () => {
    let calls = 0;
    await assert.rejects(makeImage({ option: "pollinations", prompt: "   " }, { fetcher: (async () => { calls++; return jpeg(); }) as unknown as typeof fetch, e: env }), /Describe/);
    assert.equal(calls, 0);
  });
});
