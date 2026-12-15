// User-defined IDE commands, saved per account. Each runs a shell command in the terminal.
import { useMemo } from "react";
import { readUser, useUserJson, writeUser } from "../store";

export type UserCommand = {
  id: string;
  category: string;
  label: string;
  shell: string;
};

const KEY = "ide-user-commands";
const NONE: unknown[] = [];

export function cleanUserCommands(raw: unknown): UserCommand[] {
  if (!Array.isArray(raw)) return [];
  const out: UserCommand[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const id = typeof r.id === "string" && r.id.trim() ? r.id.trim() : "";
    const label = typeof r.label === "string" && r.label.trim() ? r.label.trim() : "";
    const shell = typeof r.shell === "string" && r.shell.trim() ? r.shell.trim() : "";
    const category = typeof r.category === "string" && r.category.trim() ? r.category.trim() : "Custom";
    if (id && label && shell) out.push({ id, category, label, shell });
  }
  return out;
}

export function useUserCommands(): UserCommand[] {
  const raw = useUserJson<unknown[]>(KEY, NONE);
  return useMemo(() => cleanUserCommands(raw), [raw]);
}

export function readUserCommands(): UserCommand[] {
  return cleanUserCommands(readUser<unknown[]>(KEY, []));
}

export function saveUserCommands(cmds: UserCommand[]) {
  writeUser(KEY, cleanUserCommands(cmds));
}
