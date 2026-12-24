import { useCallback, useEffect, useRef, useState } from "react";
import { closePython, startProgram, type Program } from "@/lib/code/run-browser";
import { runOnline, serviceFor } from "@/lib/code/run-online";
import { readsInput, runnerFor } from "@/lib/code/run";
import { setUserString, useUserString } from "@/lib/store";

export type Block = { kind: "out" | "error" | "typed" | "note" | "image"; text: string };
export type RunState = {
  path: string;
  name: string; // the language
  status: "setup" | "running" | "input" | "done" | "failed" | "stopped";
  blocks: Block[];
  busyWith: string; // "Loading Python…"
  seconds: number | null;
  setup?: { service: string; ask: boolean; input: boolean }; // what is needed before an online run
};
const MAX_TEXT = 400_000;

/** Runs a file and keeps what it prints, for the Output panel. `files`: the project as it is in the editor. */
export function useRunner() {
  const [run, setRun] = useState<RunState | null>(null);
  const agreed = useUserString("code:online-ok") === "1";
  const program = useRef<Program | null>(null);
  const abort = useRef<AbortController | null>(null);
  const turn = useRef(0);
  const job = useRef<{ path: string; files: Record<string, string>; note?: string } | null>(null);
  useEffect(() => () => { program.current?.stop(); abort.current?.abort(); closePython(); }, []);

  const add = useCallback((id: number, kind: Block["kind"], text: string) => setRun((r) => {
    if (!r || id !== turn.current) return r;
    const last = r.blocks.at(-1);
    if (last && last.kind === kind && kind !== "image") return { ...r, blocks: [...r.blocks.slice(0, -1), { kind, text: (last.text + text).slice(-MAX_TEXT) }] };
    return { ...r, blocks: [...r.blocks, { kind, text }] };
  }), []);

  const stop = useCallback(() => {
    turn.current++;
    program.current?.stop();
    abort.current?.abort();
    program.current = null;
    setRun((r) => (r && r.status !== "done" && r.status !== "failed" ? { ...r, status: "stopped", busyWith: "", setup: undefined } : r));
  }, []);

  const online = useCallback((input: string) => {
    const j = job.current;
    if (!j) return;
    const id = ++turn.current;
    const ctrl = (abort.current = new AbortController());
    const at = Date.now();
    setRun((r) => r && { ...r, status: "running", busyWith: `Running on ${serviceFor(j.path, input) ?? "a free service"}…`, setup: undefined });
    if (input) add(id, "typed", `${input.trimEnd()}\n`);
    runOnline(j.path, j.files[j.path] ?? "", j.files, input && !input.endsWith("\n") ? `${input}\n` : input, ctrl.signal).then((r) => {
      add(id, r.ok ? "out" : "error", r.output || "(it printed nothing)\n");
      setRun((s) => (s && id === turn.current ? { ...s, status: r.ok ? "done" : "failed", busyWith: "", seconds: (Date.now() - at) / 1000 } : s));
    }, (e: Error) => {
      if (ctrl.signal.aborted) return;
      add(id, "error", `${e.message}\n`);
      setRun((s) => (s && id === turn.current ? { ...s, status: "failed", busyWith: "" } : s));
    });
  }, [add]);

  const start = useCallback((path: string, files: Record<string, string>, note?: string) => {
    const runner = runnerFor(path);
    if (!runner) return;
    program.current?.stop();
    abort.current?.abort();
    job.current = { path, files };
    const id = ++turn.current;
    const base: RunState = { path, name: runner.name, status: "running", blocks: note ? [{ kind: "note", text: `${note}\n` }] : [], busyWith: "", seconds: null };
    if (runner.where === "online") {
      const input = readsInput(path, files[path] ?? "");
      if (!agreed || input) return setRun({ ...base, status: "setup", setup: { service: serviceFor(path, input ? "x" : "") ?? "", ask: !agreed, input } });
      setRun(base);
      return online("");
    }
    setRun(base);
    const at = Date.now();
    const set = (patch: Partial<RunState>) => setRun((r) => (r && id === turn.current ? { ...r, ...patch } : r));
    program.current = startProgram(path, files, {
      out: (text, error) => add(id, error ? "error" : "out", text),
      image: (url) => add(id, "image", url),
      status: (text) => set({ busyWith: text }),
      input: () => set({ status: "input" }),
      end: (ok) => set({ status: ok ? "done" : "failed", busyWith: "", seconds: (Date.now() - at) / 1000 }),
    });
  }, [add, agreed, online]);

  const send = useCallback((line: string) => {
    setRun((r) => r && { ...r, status: "running" });
    program.current?.send(line);
  }, []);
  const agree = useCallback((input: string, always: boolean) => {
    if (always) setUserString("code:online-ok", "1");
    online(input);
  }, [online]);
  return { run, start, stop, send, agree, clear: useCallback(() => setRun((r) => (r && r.status !== "running" && r.status !== "input" ? null : r)), []), busy: run?.status === "running" || run?.status === "input" };
}
