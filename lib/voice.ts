import { useEffect, useRef, useState, useSyncExternalStore } from "react";

// Dictation: speak, see the transcript in the message box, edit it, send it.
// Main path (any browser with a microphone): record → 16 kHz WAV in the browser → /api/transcribe (Gemini's free
// transcription, on the server). Fallback: the browser's own recognition (Chrome, Edge, Safari) when the server
// can't transcribe (no key configured). Both are speech-to-text; nothing else is ever substituted.

export const MAX_SECONDS = 5 * 60;
const clock = () => Date.now(); // timing for user actions (recording), never during render
const RATE = 16_000;

/** Float samples at `from` Hz → 16-bit mono WAV at 16 kHz. */
export function encodeWav(chunks: Float32Array[], from: number): Uint8Array {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const ratio = from / RATE;
  const n = Math.floor(total / ratio);
  const out = new Uint8Array(44 + n * 2);
  const v = new DataView(out.buffer);
  const text = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  text(0, "RIFF");
  v.setUint32(4, 36 + n * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, RATE, true);
  v.setUint32(28, RATE * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  text(36, "data");
  v.setUint32(40, n * 2, true);
  // Average the samples that fall in each output slot (a simple low-pass while downsampling).
  const flat = new Float32Array(total);
  let off = 0;
  for (const c of chunks) { flat.set(c, off); off += c.length; }
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * ratio);
    const b = Math.max(a + 1, Math.floor((i + 1) * ratio));
    let s = 0;
    for (let j = a; j < b && j < total; j++) s += flat[j];
    const x = Math.max(-1, Math.min(1, s / (b - a)));
    v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
  }
  return out;
}

/** Loud enough to contain speech? (peak short-term energy over a threshold) */
export const heardSomething = (peakRms: number, seconds: number) => seconds >= 0.4 && peakRms >= 0.01;

/** A plain-language message for a microphone error. */
export function micError(e: unknown): string {
  const name = (e as { name?: string })?.name ?? "";
  if (name === "NotAllowedError" || name === "SecurityError") return "Microphone access is blocked. Allow it for this site in the browser's address bar, then try again.";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No microphone was found.";
  if (name === "NotReadableError") return "The microphone is in use by another app.";
  return "The microphone couldn't be started.";
}

type Recognition = { lang: string; interimResults: boolean; continuous: boolean; onresult: (e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean } & ArrayLike<{ transcript: string }>> }) => void; onend: () => void; onerror: (e: { error: string }) => void; start: () => void; stop: () => void; abort: () => void };
const noop = () => () => {};
const hasMic = () => typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof window !== "undefined" && !!(window.AudioContext || (window as unknown as { webkitAudioContext?: unknown }).webkitAudioContext);
const hasRecognition = () => typeof window !== "undefined" && ("SpeechRecognition" in window || "webkitSpeechRecognition" in window);
let serverMissing = false; // the server answered that transcription isn't configured: use the browser's recognition

export type DictationState = "idle" | "recording" | "transcribing";

/**
 * `onText` receives the transcript (it's added to the draft, where it can be edited before sending).
 * Returns the state, elapsed seconds and input level for the UI, plus toggle (start/stop) and cancel.
 */
export function useDictation(onText: (text: string) => void) {
  const supported = useSyncExternalStore(noop, () => hasMic() || hasRecognition(), () => false);
  const [state, setState] = useState<DictationState>("idle");
  const [seconds, setSeconds] = useState(0);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const textRef = useRef(onText);
  useEffect(() => {
    textRef.current = onText; // always the latest draft, so typing while dictating isn't lost
  });
  const stopRef = useRef<((keep: boolean) => void) | null>(null);
  const reqRef = useRef<AbortController | null>(null);

  useEffect(() => () => { stopRef.current?.(false); reqRef.current?.abort(); }, []);

  async function startRecording() {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (e) {
      setError(micError(e));
      return;
    }
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx();
    const source = ctx.createMediaStreamSource(stream);
    // ScriptProcessor: deprecated but available in every current browser, and needs no separate worklet file.
    const node = ctx.createScriptProcessor(4096, 1, 1);
    const chunks: Float32Array[] = [];
    let peak = 0;
    node.onaudioprocess = (ev) => {
      const d = ev.inputBuffer.getChannelData(0);
      chunks.push(new Float32Array(d));
      let s = 0;
      for (let i = 0; i < d.length; i++) s += d[i] * d[i];
      const rms = Math.sqrt(s / d.length);
      peak = Math.max(peak, rms);
      setLevel(Math.min(1, rms * 8));
    };
    source.connect(node);
    node.connect(ctx.destination); // silent: the output buffer is never written
    const started = clock();
    const timer = setInterval(() => {
      const s = Math.floor((clock() - started) / 1000);
      setSeconds(s);
      if (s >= MAX_SECONDS) stopRef.current?.(true);
    }, 250);
    setSeconds(0);
    setState("recording");
    stopRef.current = (keep) => {
      stopRef.current = null;
      clearInterval(timer);
      node.disconnect();
      source.disconnect();
      stream.getTracks().forEach((t) => t.stop());
      const rate = ctx.sampleRate;
      void ctx.close();
      setLevel(0);
      if (!keep) return setState("idle");
      const secs = chunks.reduce((n, c) => n + c.length, 0) / rate;
      if (!heardSomething(peak, secs)) {
        setState("idle");
        setError("I didn't hear anything. Check the microphone and try again.");
        return;
      }
      void send(encodeWav(chunks, rate));
    };
  }

  async function send(wav: Uint8Array) {
    setState("transcribing");
    const ctrl = (reqRef.current = new AbortController());
    try {
      const lang = navigator.language || "";
      const res = await fetch(`/api/transcribe${lang ? `?lang=${encodeURIComponent(lang)}` : ""}`, { method: "POST", headers: { "Content-Type": "audio/wav" }, body: wav as BodyInit, signal: ctrl.signal });
      if (res.status === 409 && hasRecognition()) {
        serverMissing = true;
        setError("Server transcription isn't set up; using your browser's speech recognition instead. Tap the mic again.");
        return;
      }
      if (!res.ok) throw new Error((await res.text().catch(() => "")) || `Transcription failed (${res.status}).`);
      const { text } = (await res.json()) as { text: string };
      if (text.trim()) textRef.current(text.trim());
      else setError("No words were recognised. Try speaking a little closer to the microphone.");
    } catch (e) {
      if (!ctrl.signal.aborted) setError((e as Error).message);
    } finally {
      setState("idle");
    }
  }

  function startRecognition() {
    const W = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
    const r = new (W.SpeechRecognition ?? W.webkitSpeechRecognition!)();
    r.lang = navigator.language || "en-US";
    r.interimResults = false;
    r.continuous = true;
    const parts: string[] = [];
    r.onresult = (e) => {
      for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) parts.push(e.results[i][0].transcript.trim());
    };
    r.onerror = (e) => setError(e.error === "not-allowed" ? micError({ name: "NotAllowedError" }) : e.error === "no-speech" ? "I didn't hear anything." : e.error === "network" ? "This browser's speech recognition needs a connection to its provider, which failed." : `Speech recognition stopped (${e.error}).`);
    r.onend = () => {
      stopRef.current = null;
      setState("idle");
      const text = parts.join(" ").trim();
      if (text) textRef.current(text);
    };
    const started = clock();
    const timer = setInterval(() => setSeconds(Math.floor((clock() - started) / 1000)), 250);
    stopRef.current = (keep) => { clearInterval(timer); if (keep) r.stop(); else { parts.length = 0; r.abort(); } };
    setSeconds(0);
    setState("recording");
    r.start();
  }

  function toggle() {
    setError(null);
    if (state === "recording") return stopRef.current?.(true);
    if (state === "transcribing") return;
    if (hasMic() && !serverMissing) void startRecording();
    else if (hasRecognition()) startRecognition();
    else setError("This browser can't record audio.");
  }

  /** Stops without transcribing (recording), or abandons a transcription in progress. */
  function cancel() {
    if (state === "recording") stopRef.current?.(false);
    if (state === "transcribing") reqRef.current?.abort();
    setState("idle");
  }

  return { supported, state, listening: state === "recording", seconds, level, error, clearError: () => setError(null), toggle, cancel };
}
