// Tool permission manager: decides, per call, whether a tool may run, needs the user's approval, or is refused.
import type { Approval, Mode, Risk } from "./types";

export type Decision = "allow" | "ask" | "deny";

/**
 * Policy:
 * - read (search, open, list): runs in both modes.
 * - write (create or edit inside approved places): runs in autonomous mode, asks in check-in mode.
 * - destructive (delete, overwrite, move away) and external (submit, publish, send, purchase): always ask.
 * A user's "allow for this task" covers later calls of the same tool, except destructive and external ones.
 */
export function decide(risk: Risk, mode: Mode, tool: string, approvals: Approval[]): Decision {
  if (risk === "read") return "allow";
  if (risk === "write") {
    if (mode === "auto") return "allow";
    return approvals.some((a) => a.tool === tool && a.status === "approved" && a.always) ? "allow" : "ask";
  }
  return "ask";
}

export const RISK_LABEL: Record<Risk, string> = {
  read: "Reads only",
  write: "Creates or changes files",
  destructive: "Deletes or overwrites",
  external: "Acts outside this computer",
};
