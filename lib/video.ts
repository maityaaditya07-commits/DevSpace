// Video generation as background jobs on free Hugging Face ZeroGPU Spaces (Gradio's queue protocol), with the
// server's free HF token. Server-only. Jobs live in this process's memory: start → poll → fetch the clip → gone.
// Not verified live: anonymous jobs were refused in testing (2026-12-15), and no HF token was available.
import { randomUUID } from "node:crypto";
import { configured, MediaError, providerById, recordOutcome, type Env, type MediaProvider } from "./media";

export type JobState = "queued" | "running" | "done" | "failed" | "cancelled";
export type JobView = { id: string; provider: string; state: JobState; position?: number; etaSeconds?: number; progress?: number; message?: string; error?: string; startedAt: number };

type Job = JobView & { ctrl: AbortController; video?: { bytes: Uint8Array; type: string }; doneAt?: number };
const jobs = new Map<string, Job>();
const MAX_RUNNING = 2; // this server's share of a free quota: at most two clips at a time
const KEEP_MS = 15 * 60_000;
const MAX_VIDEO_BYTES = 60 * 1024 * 1024;
const NEGATIVE = "worst quality, blurry, jittery, distorted, inconsistent motion";

/** What each Space's endpoint expects, in order. `image` is the uploaded start frame (or null for text-to-video). */
type Call = { api: string; data: unknown[] };
export function buildCall(p: MediaProvider, prompt: string, image: unknown | null): Call {
  if (p.id === "hf-ltx-video") {
    const mode = image ? "image-to-video" : "text-to-video";
    // prompt, negative, image, video, height, width, mode, seconds, frames for video-to-video, seed, random seed, guidance
    return { api: image ? "image_to_video" : "text_to_video", data: [prompt, NEGATIVE, image, null, 512, 704, mode, 2, 9, 42, true, 1] };
  }
  // CogVideoX: prompt, image, video, video strength, seed (-1 random), upscale, frame interpolation
  return { api: "generate", data: [prompt, image, null, 0.8, -1, false, false] };
}

/** Finds the generated clip in a Gradio answer: { video: { url } }, { url }, or a path. */
export function findVideo(output: unknown, host: string): string | null {
  const seen = new Set<unknown>();
  const walk = (v: unknown): string | null => {
    if (!v || typeof v !== "object" || seen.has(v)) return null;
    seen.add(v);
    const o = v as Record<string, unknown>;
    if ("video" in o) {
      const inner = walk(o.video);
      if (inner) return inner;
    }
    const url = typeof o.url === "string" ? o.url : typeof o.path === "string" ? `${host}/gradio_api/file=${o.path}` : null;
    if (url && /\.(mp4|webm|mov)(\?|$)/i.test(url)) return url;
    for (const x of Array.isArray(v) ? v : Object.values(o)) {
      const r = walk(x);
      if (r) return r;
    }
    return null;
  };
  return walk(output);
}

/** Only files on the Space's own address are fetched (with the token), never a URL from elsewhere. */
export const sameHost = (url: string, host: string) => {
  try {
    return new URL(url).origin === new URL(host).origin;
  } catch {
    return false;
  }
};

const configs = new Map<string, { at: number; deps: { api_name?: string; id?: number }[] }>();
async function fnIndex(f: typeof fetch, host: string, api: string, auth: Record<string, string>, signal: AbortSignal): Promise<number> {
  let c = configs.get(host);
  if (!c || Date.now() - c.at > 3_600_000) {
    const res = await f(`${host}/config`, { headers: auth, signal });
    if (!res.ok) throw new MediaError(`The video service isn't responding (${res.status}). Try again later.`, 503);
    c = { at: Date.now(), deps: ((await res.json()) as { dependencies?: { api_name?: string; id?: number }[] }).dependencies ?? [] };
    configs.set(host, c);
  }
  const i = c.deps.findIndex((d) => d.api_name === api);
  if (i < 0) throw new MediaError("The video service changed its interface. DevSpace needs an update for it.", 502);
  return c.deps[i].id ?? i;
}

async function upload(f: typeof fetch, host: string, dataUrl: string, auth: Record<string, string>, signal: AbortSignal) {
  const m = /^data:(image\/(png|jpeg|webp));base64,(.+)$/.exec(dataUrl);
  if (!m) throw new MediaError("The start image must be a PNG, JPEG or WebP picture.", 400);
  const bytes = Buffer.from(m[3], "base64");
  if (bytes.length > 8 * 1024 * 1024) throw new MediaError("The start image is too large (over 8 MB).", 413);
  const form = new FormData();
  form.append("files", new Blob([bytes], { type: m[1] }), `start.${m[2] === "jpeg" ? "jpg" : m[2]}`);
  const res = await f(`${host}/gradio_api/upload`, { method: "POST", headers: auth, body: form, signal });
  const paths = (await res.json().catch(() => null)) as string[] | null;
  if (!res.ok || !paths?.[0]) throw new MediaError(`The video service didn't accept the image (${res.status}).`, 502);
  return { path: paths[0], orig_name: "start", mime_type: m[1], meta: { _type: "gradio.FileData" } };
}

const quotaError = (s: string) => /quota|exceeded|ZeroGPU|log ?in|sign ?in|PRO/i.test(s);

async function run(job: Job, p: MediaProvider, prompt: string, image: string | null, f: typeof fetch, e: Env) {
  const host = p.endpoint;
  const auth = { Authorization: `Bearer ${e.HF_TOKEN!.trim()}` };
  const signal = AbortSignal.any([job.ctrl.signal, AbortSignal.timeout(10 * 60_000)]);
  const fileData = image ? await upload(f, host, image, auth, signal) : null;
  const call = buildCall(p, prompt, fileData);
  const fn = await fnIndex(f, host, call.api, auth, signal);
  const session = randomUUID().replace(/-/g, "").slice(0, 12);
  const join = await f(`${host}/gradio_api/queue/join`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ data: call.data, fn_index: fn, session_hash: session, event_data: null, trigger_id: null }), signal });
  if (join.status === 429) throw Object.assign(new MediaError("The video service's queue is full. Try again in a few minutes.", 429), { limited: true });
  if (!join.ok) throw new MediaError(`The video service refused the job (${join.status}).`, 502);
  const stream = await f(`${host}/gradio_api/queue/data?session_hash=${session}`, { headers: { ...auth, Accept: "text/event-stream" }, signal });
  if (!stream.ok || !stream.body) throw new MediaError(`The video service didn't answer (${stream.status}).`, 502);
  const reader = stream.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      let m: { msg?: string; rank?: number; rank_eta?: number; progress_data?: { index?: number; length?: number; desc?: string }[]; success?: boolean; output?: { data?: unknown; error?: string | null }; message?: string; title?: string };
      try {
        m = JSON.parse(line.slice(5));
      } catch {
        continue;
      }
      if (m.msg === "estimation") Object.assign(job, { state: "queued", position: m.rank, etaSeconds: m.rank_eta ? Math.round(m.rank_eta) : undefined, message: m.rank ? `In the queue, position ${m.rank + 1}` : "Starting soon" });
      else if (m.msg === "process_starts") Object.assign(job, { state: "running", position: undefined, message: "Generating" });
      else if (m.msg === "progress") {
        const pd = m.progress_data?.[0];
        if (pd?.length) Object.assign(job, { progress: Math.min(1, (pd.index ?? 0) / pd.length), message: pd.desc || "Generating" });
      } else if (m.msg === "unexpected_error") throw new MediaError(m.message || "The video service failed.", 502);
      else if (m.msg === "process_completed") {
        if (!m.success) {
          const why = m.output?.error ?? m.title ?? "";
          if (why && quotaError(why)) throw Object.assign(new MediaError(`Your free Hugging Face GPU quota is used up for today: ${why.slice(0, 160)}`, 429), { limited: true });
          throw new MediaError(why ? `The video service failed: ${why.slice(0, 200)}` : "The video service failed without saying why (often a used-up free GPU quota). Try again later.", 502);
        }
        const url = findVideo(m.output?.data, host);
        if (!url || !sameHost(url, host)) throw new MediaError("The video service finished but returned no clip.", 502);
        const res = await f(url, { headers: auth, signal });
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (!res.ok || !bytes.length || bytes.length > MAX_VIDEO_BYTES) throw new MediaError(`Couldn't download the clip (${res.status}).`, 502);
        job.video = { bytes, type: res.headers.get("content-type")?.startsWith("video/") ? res.headers.get("content-type")! : "video/mp4" };
        Object.assign(job, { state: "done", progress: 1, message: "Done", doneAt: Date.now() });
        return;
      }
    }
  }
  throw new MediaError("The video service closed the connection before finishing.", 502);
}

function sweep(now = Date.now()) {
  for (const [id, j] of jobs) if (now - (j.doneAt ?? j.startedAt) > KEEP_MS) { j.ctrl.abort(); jobs.delete(id); }
}

/** Starts a video job. `image` (a data URL) makes it image-to-video. */
export function startVideo(req: { option: string; prompt: string; image?: string | null }, o: { fetcher?: typeof fetch; e?: Env } = {}): JobView {
  sweep();
  const e = o.e ?? process.env;
  const prompt = req.prompt.trim();
  if (!prompt) throw new MediaError("Describe the video to create.", 400);
  if (prompt.length > 1000) throw new MediaError("Keep the description under 1,000 characters.", 413);
  const p = providerById(req.option);
  if (!p || !p.capabilities.includes(req.image ? "image-to-video" : "text-to-video")) throw new MediaError("Unknown option.", 400);
  if (!configured(p, e)) throw new MediaError(`${p.name} needs HF_TOKEN on the server (a free Hugging Face account).`, 409);
  if ([...jobs.values()].filter((j) => j.state === "queued" || j.state === "running").length >= MAX_RUNNING) throw new MediaError("Two videos are already being made. Wait for one to finish.", 429);
  const job: Job = { id: randomUUID(), provider: p.id, state: "queued", message: "Starting", startedAt: Date.now(), ctrl: new AbortController() };
  jobs.set(job.id, job);
  run(job, p, prompt, req.image ?? null, o.fetcher ?? fetch, e).then(
    () => recordOutcome(p.id, "ok"),
    (err: unknown) => {
      if (job.state === "cancelled") return;
      const limited = (err as { limited?: boolean }).limited || (err as MediaError).status === 429;
      Object.assign(job, { state: "failed", error: err instanceof MediaError ? err.message : `The video service couldn't be reached (${(err as Error).name}).`, doneAt: Date.now() });
      recordOutcome(p.id, limited ? "rate-limited" : "unavailable", limited ? "Free GPU quota used up" : "Temporarily unavailable", limited ? 60 * 60_000 : undefined);
    },
  );
  return view(job);
}

const view = (j: Job): JobView => ({ id: j.id, provider: j.provider, state: j.state, position: j.position, etaSeconds: j.etaSeconds, progress: j.progress, message: j.message, error: j.error, startedAt: j.startedAt });
export const jobStatus = (id: string) => (jobs.has(id) ? view(jobs.get(id)!) : null);

/** The finished clip, handed over once (then forgotten). */
export function takeVideo(id: string) {
  const j = jobs.get(id);
  if (!j?.video) return null;
  jobs.delete(id);
  return j.video;
}

export function cancelVideo(id: string): boolean {
  const j = jobs.get(id);
  if (!j || j.state === "done" || j.state === "failed") return false;
  j.state = "cancelled";
  j.doneAt = Date.now();
  j.ctrl.abort();
  return true;
}

export const resetVideoJobs = () => { for (const j of jobs.values()) j.ctrl.abort(); jobs.clear(); configs.clear(); };
