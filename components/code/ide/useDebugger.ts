import { useCallback, useEffect, useRef, useState } from "react";
import { CAN_DEBUG } from "@/lib/code/breakpoints";
import { splitKey } from "@/lib/code/folders";
import type { DebugSnapshot, LocalClient } from "@/lib/local/client";
import type { Breakpoints, LaunchOptions } from "@/local/debug";

export type DebugOp = "resume" | "stepOver" | "stepInto" | "stepOut";
export type { Breakpoints };
export type Debugger = {
  state: DebugSnapshot | null;
  on: boolean; // a program is being debugged
  start: (path: string | null, points: Breakpoints, options?: LaunchOptions) => Promise<void>;
  step: (op: DebugOp) => Promise<void>;
  stop: () => Promise<void>;
  evaluate: (expression: string) => Promise<{ value: string; failed: boolean }>;
};

/** One Node.js debugging session for the folder. Breakpoints changed in the editor reach the running program. */
export function useDebugger(client: LocalClient | null, root: string | null, breakpoints: Breakpoints, notify: (text: string) => void): Debugger {
  const [state, setState] = useState<DebugSnapshot | null>(null);
  const id = state?.id ?? null;
  const on = !!state && state.status !== "stopped";
  const run = useCallback(async (action: () => Promise<DebugSnapshot>) => {
    try {
      setState(await action());
    } catch (e) {
      notify((e as Error).message);
    }
  }, [notify]);

  useEffect(() => {
    if (!client || !root || !id || !on) return;
    const t = setInterval(() => void client.debugState(root, id).then(setState, () => setState(null)), 400);
    return () => { clearInterval(t); };
  }, [client, root, id, on]);

  // Files whose breakpoints changed since they were last sent.
  const sent = useRef<Breakpoints>({});
  useEffect(() => {
    if (!client || !root || !id || !on) return;
    for (const path of new Set([...Object.keys(breakpoints), ...Object.keys(sent.current)])) {
      const points = breakpoints[path] ?? [];
      if (JSON.stringify(points) !== JSON.stringify(sent.current[path] ?? [])) void client.debugBreakpoints(root, id, path, points).catch(() => {});
    }
    sent.current = breakpoints;
  }, [client, root, id, on, breakpoints]);

  return {
    state,
    on,
    start: async (path, points, options) => {
      if (!client || !root) return notify("The debugger needs a real folder (Sessions › Open Folder).");
      if (!path || !CAN_DEBUG.test(path) || splitKey(path)) return notify("Open a JavaScript or TypeScript file from the main folder to debug it.");
      sent.current = points;
      await run(() => client.debugStart(root, path, points, options));
    },
    step: async (op) => { if (client && root && id) await run(() => client.debugAction(root, id, op)); },
    stop: async () => {
      if (client && root && id) await client.debugStop(root, id).catch(() => {});
      setState(null);
    },
    evaluate: async (expression) => (client && root && id ? client.debugEvaluate(root, id, expression) : { value: "Nothing is being debugged.", failed: true }),
  };
}
