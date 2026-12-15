// The last tool executions in every mode, for Settings › Tools. Inputs are shortened and secrets removed before storing.
import { readUser, useUserJson, writeUser } from "../store";
import type { ExecutionRecord, ToolMode } from "./types";

const KEY = "tool-log";
const KEEP = 300;
const NONE: ExecutionRecord[] = [];

export function logExecution(r: ExecutionRecord) {
  try {
    writeUser(KEY, [r, ...readUser<ExecutionRecord[]>(KEY, [])].slice(0, KEEP));
  } catch {
    /* logging must never break a tool */
  }
}
export const useToolLog = () => useUserJson<ExecutionRecord[]>(KEY, NONE);

/** Your tool choices per mode (null: the mode's defaults). */
export const useToolGrants = () => useUserJson<Partial<Record<ToolMode, string[]>>>("tool-grants", {});
export const readToolGrants = () => readUser<Partial<Record<ToolMode, string[]>>>("tool-grants", {});
export const setToolGrants = (mode: ToolMode, names: string[]) => writeUser("tool-grants", { ...readToolGrants(), [mode]: names });
