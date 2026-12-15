// Permission profiles and risk assessment for the agent. Decided here, in the local service, for every command
// and every file change the agent makes. The browser can make a turn stricter (plan mode) but never looser.
// Full autonomy is still scoped: approved folders only, no administrator rights, no credentials, and anything
// that reaches outside the folder (publishing, deploying, system settings) always asks.
import { CLASS_LABEL, classify, type CommandClass } from "./commands.ts";

export type Profile = "ask" | "balanced" | "autonomous" | "sandboxed";
export const PROFILES: { id: Profile; label: string; hint: string }[] = [
  { id: "ask", label: "Ask", hint: "Asks before every file change and every command except reading" },
  { id: "balanced", label: "Balanced", hint: "Edits files and runs builds and tests; asks before deleting, installing, network use and anything outside the folder" },
  { id: "autonomous", label: "Autonomous", hint: "Works on its own inside the folder, checkpoints first; still asks before anything outside it" },
  { id: "sandboxed", label: "Sandboxed", hint: "Works freely in a disposable copy of the folder; you apply or discard the result" },
];
export const isProfile = (v: unknown): v is Profile => PROFILES.some((p) => p.id === v);

export type Decision = "allow" | "ask" | "deny";
export type Risk = "low" | "medium" | "high" | "critical";
export type Assessment = { decision: Decision; risk: Risk; label: string; reason: string; checkpoint: boolean };

const RISK: Record<CommandClass, Risk> = { read: "low", dev: "medium", network: "medium", install: "medium", destructive: "high", system: "high", publish: "critical", secrets: "critical", admin: "critical" };

/** Arguments that point outside the folder: absolute paths, home paths, parent directories. */
export function reachesOutside(command: string): boolean {
  const words = [...command.matchAll(/"((?:\\.|[^"])*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
  return words.slice(1).some((w) => {
    const v = w.replace(/^-[-\w]*=/, "");
    return (v.startsWith("/") && !/^\/dev\/(null|stdout|stderr)$/.test(v) && !/^\/tmp\//.test(v)) || v.startsWith("~") || v.startsWith("$HOME") || /(^|\/)\.\.(\/|$)/.test(v);
  });
}

/** What the agent may run. mode "plan" makes any profile read-only for that turn. */
export function assessCommand(command: string, profile: Profile, mode?: string): Assessment & { cls: CommandClass } {
  const { cls, reason } = classify(command);
  const outside = reachesOutside(command);
  let risk = RISK[cls];
  if (outside && risk === "medium") risk = "high";
  const label = outside && cls !== "read" ? `${CLASS_LABEL[cls]}, outside the folder` : CLASS_LABEL[cls];
  const decide = (): Decision => {
    if (cls === "admin" || cls === "secrets") return "deny"; // in every profile
    if (mode === "plan") return cls === "read" ? "allow" : "deny";
    if (cls === "read") return "allow";
    if (cls === "publish" || cls === "system") return "ask"; // leaves the folder: always ask
    if (outside) return "ask";
    switch (profile) {
      case "ask": return "ask";
      case "balanced": return cls === "dev" ? "allow" : "ask";
      case "autonomous":
      case "sandboxed": return "allow"; // dev, network, install, destructive inside the folder
    }
  };
  const decision = decide();
  // Checkpoint first when an allowed command may change or remove files.
  const checkpoint = decision !== "deny" && (cls === "destructive" || cls === "install" || (cls === "dev" && profile !== "ask" && /\b(git\s+(checkout|reset|restore|clean|merge|rebase|pull|stash)|mv|cp|sed\s+-i)\b/.test(command)));
  return { decision, risk, label, reason, checkpoint, cls };
}

export type FileOp = "write" | "create" | "delete" | "rename" | "mkdir";

/** What the agent may do to files in the folder (credential files are refused separately, always). */
export function assessFile(op: FileOp, profile: Profile, mode?: string): Assessment {
  const risk: Risk = op === "delete" ? "high" : op === "rename" ? "medium" : "low";
  const label = { write: "Changes a file", create: "Creates a file", delete: "Deletes a file (to the DevSpace trash)", rename: "Renames or moves a file", mkdir: "Creates a folder" }[op];
  let decision: Decision;
  if (mode === "plan") decision = "deny";
  else if (profile === "ask") decision = "ask";
  else if (profile === "balanced") decision = op === "delete" ? "ask" : "allow";
  else decision = "allow";
  return { decision, risk, label, reason: op, checkpoint: op === "delete" && decision === "allow" };
}
