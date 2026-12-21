import { useMemo, useState } from "react";
import {
  checkPrivacy, DEFAULT_BUDGET, findDuplicate, isExpired, jaccard, MAX_TEXT, migrateMemories, TEMPORARY_MS, toFile, tokens,
  type Memory, type MemoryFile, type MemoryKind, type Proposal,
} from "./memory-core";
import { readUser, setUserString, useUserJson, useUserString, userKey, writeUser } from "./store";
import { uid } from "./ui";

export type { Memory, MemoryKind } from "./memory-core";

/**
 * Storage port for memories. Today: the signed-in user's localStorage key (via lib/store.ts).
 * A SQLite adapter only has to read and write the same file shape; all rules live in lib/memory-core.ts.
 */
export type MemoryAdapter = { read(): unknown; write(file: MemoryFile): void };

const KEY = "memories"; // same key as version 1, which was a bare array; migrateMemories reads both
const localAdapter: MemoryAdapter = { read: () => readUser<unknown>(KEY, null), write: (file) => writeUser(KEY, file) };
let adapter = localAdapter;
/** Swap the storage (tests, or a future SQLite adapter). Pass null to restore localStorage. */
export const setMemoryAdapter = (next: MemoryAdapter | null) => {
  adapter = next ?? localAdapter;
};

const NO_RAW: unknown = null;

/** Live memories (expired temporary ones are hidden). Reactive to changes in any tab. */
export function useMemories(): Memory[] {
  const raw = useUserJson<unknown>(KEY, NO_RAW);
  const [now] = useState(() => Date.now()); // expiry is judged once per mount, keeping render pure
  return useMemo(() => migrateMemories(raw, now).filter((m) => !isExpired(m, now)), [raw, now]);
}

const readAll = (now = Date.now()) => migrateMemories(adapter.read(), now);
export const readMemories = (now = Date.now()) => readAll(now).filter((m) => !isExpired(m, now));

/** Writes the list in the current format, dropping expired temporary memories. */
function save(list: Memory[], now = Date.now()) {
  adapter.write(toFile(list.filter((m) => !isExpired(m, now))));
}

export type MemoryResult = { ok: true; memory: Memory } | { ok: false; reason: string; existing?: Memory; personal?: string[] };

type AddOptions = {
  projectId?: string;
  pinned?: boolean;
  source?: Memory["source"];
  /** Id of a memory this one supersedes (resolving a contradiction). */
  replaces?: string;
  /** The user saw the "personal information" warning and chose to save anyway. */
  allowPersonal?: boolean;
  now?: number;
};

function validate(text: string, list: Memory[], scope: Pick<Memory, "projectId">, allowPersonal: boolean): MemoryResult | null {
  if (!text) return { ok: false, reason: "Write something to remember." };
  if (text.length > MAX_TEXT) return { ok: false, reason: `Keep memories under ${MAX_TEXT} characters.` };
  const privacy = checkPrivacy(text);
  if (privacy.level === "secret") return { ok: false, reason: `Not saved: it looks like it contains ${privacy.reasons.join(" and ")}. Memories are sent to models, so secrets are never stored.` };
  if (privacy.level === "personal" && !allowPersonal) return { ok: false, reason: `This looks like ${privacy.reasons.join(" and ")}. Save it anyway?`, personal: privacy.reasons };
  const existing = findDuplicate(text, list, scope);
  if (existing) return { ok: false, reason: "Already remembered.", existing };
  return null;
}

export function addMemory(kind: MemoryKind, rawText: string, options: AddOptions = {}): MemoryResult {
  const now = options.now ?? Date.now();
  const text = rawText.replace(/\s+/g, " ").trim();
  const list = readMemories(now).filter((m) => m.id !== options.replaces);
  const scope = { projectId: options.projectId || undefined };
  const problem = validate(text, list, scope, options.allowPersonal ?? false);
  if (problem) return problem;
  const memory: Memory = {
    id: uid(),
    kind,
    text,
    pinned: options.pinned ?? false,
    projectId: scope.projectId,
    expires: kind === "temporary" ? now + TEMPORARY_MS : undefined,
    source: options.source ?? "user",
    created: now,
    updated: now,
  };
  save([memory, ...list], now);
  return { ok: true, memory };
}

type Patch = Partial<Pick<Memory, "text" | "kind" | "pinned" | "projectId">> & { allowPersonal?: boolean };

export function updateMemory(id: string, patch: Patch, now = Date.now()): MemoryResult {
  const list = readMemories(now);
  const current = list.find((m) => m.id === id);
  if (!current) return { ok: false, reason: "That memory no longer exists." };
  const text = patch.text === undefined ? current.text : patch.text.replace(/\s+/g, " ").trim();
  const projectId = patch.projectId === undefined ? current.projectId : patch.projectId || undefined;
  const kind = patch.kind ?? current.kind;
  if (text !== current.text || projectId !== current.projectId) {
    const problem = validate(text, list.filter((m) => m.id !== id), { projectId }, patch.allowPersonal ?? false);
    if (problem) return problem;
  }
  const expires = kind === "temporary" ? (current.kind === "temporary" ? current.expires : now + TEMPORARY_MS) : undefined;
  const memory: Memory = { ...current, text, kind, projectId, expires, pinned: patch.pinned ?? current.pinned, updated: now };
  save(list.map((m) => (m.id === id ? memory : m)), now);
  return { ok: true, memory };
}

export function removeMemory(id: string) {
  save(readAll().filter((m) => m.id !== id));
}

/**
 * Saves a suggestion right away (the reply shows it with Undo). A memory that says much the same thing (or the
 * same thing with a new value: "lost 10 kg" -> "lost 20 lbs") is updated instead, so near-copies never pile up.
 * Only plain, non-sensitive notes: personal ones still wait for the user, secrets are never saved.
 */
export function autoSaveProposal(p: Proposal, { projectId }: { projectId?: string }): { memoryId: string; previous?: string } | null {
  if (p.status !== "pending" || p.privacy !== "ok") return null;
  const scope = { projectId: projectId || undefined };
  const list = readMemories();
  const t = tokens(p.text);
  const similar =
    (p.conflictWith && list.find((m) => m.id === p.conflictWith!.id)) ??
    list.filter((m) => (m.projectId ?? "") === (scope.projectId ?? "")).map((m) => ({ m, score: jaccard(tokens(m.text), t) })).filter((x) => x.score >= 0.5).sort((a, b) => b.score - a.score)[0]?.m;
  if (similar) {
    const r = updateMemory(similar.id, { text: p.text });
    return r.ok ? { memoryId: similar.id, previous: similar.text } : null;
  }
  const r = addMemory(p.kind, p.text, { projectId: scope.projectId, source: "assistant" });
  return r.ok ? { memoryId: r.memory.id } : null;
}

/** Undoes an automatic save: the earlier text comes back, or the new memory goes. */
export function undoAutoSave({ memoryId, previous }: { memoryId: string; previous?: string }) {
  if (previous !== undefined) updateMemory(memoryId, { text: previous });
  else removeMemory(memoryId);
}

/** Saves an approved proposal. Blocked (secret) proposals can never be saved. */
export function approveProposal(p: Proposal, { projectId, replace }: { projectId?: string; replace?: boolean }): MemoryResult {
  if (p.status === "blocked" || p.privacy === "secret") return { ok: false, reason: "This suggestion contains sensitive data and can't be saved." };
  return addMemory(p.kind, p.text, { projectId, source: "assistant", allowPersonal: true, replaces: replace ? p.conflictWith?.id : undefined });
}

// ---------------------------------------------------------------- token budget for memory context

const BUDGET_KEY = "memory:budget";
const clampBudget = (n: number) => (Number.isFinite(n) ? Math.min(4000, Math.max(0, Math.round(n))) : DEFAULT_BUDGET);
const parseBudget = (raw: string | null | undefined) => (raw == null || raw === "" ? DEFAULT_BUDGET : clampBudget(Number(raw)));
export const useMemoryBudget = () => parseBudget(useUserString(BUDGET_KEY));
export const readMemoryBudget = () => parseBudget(localStorage.getItem(userKey(BUDGET_KEY)));
export const setMemoryBudget = (n: number) => setUserString(BUDGET_KEY, String(clampBudget(n)));
