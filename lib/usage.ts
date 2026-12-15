// Token usage as providers report it, per day and model. Requests without counts are counted as "not reported".
import type { Model } from "./models";
import { readUser, useUserJson, writeUser } from "./store";
import type { Usage } from "./stream";

export type UsageRow = { requests: number; reported: number; input: number; output: number };
export type UsageLog = Record<string, Record<string, UsageRow>>; // day (YYYY-MM-DD) -> model id -> totals
const KEY = "usage-log";
const KEEP_DAYS = 31;
const EMPTY: UsageLog = {};

export function addUsage(log: UsageLog, day: string, modelId: string, usage: Usage | null): UsageLog {
  const today = { ...(log[day] ?? {}) };
  const row = { ...(today[modelId] ?? { requests: 0, reported: 0, input: 0, output: 0 }) };
  row.requests++;
  if (usage) {
    row.reported++;
    row.input += usage.input ?? 0;
    row.output += usage.output ?? (usage.total !== null && usage.input !== null ? Math.max(0, usage.total - usage.input) : 0);
  }
  today[modelId] = row;
  const next = { ...log, [day]: today };
  for (const d of Object.keys(next).sort().slice(0, -KEEP_DAYS)) delete next[d];
  return next;
}

export function recordUsage(model: Model, usage: Usage | null) {
  writeUser(KEY, addUsage(readUser<UsageLog>(KEY, {}), new Date().toISOString().slice(0, 10), model.id, usage));
}

export const useUsageLog = () => useUserJson<UsageLog>(KEY, EMPTY);

/** Totals per model over the stored days. */
export function usageTotals(log: UsageLog): Record<string, UsageRow> {
  const out: Record<string, UsageRow> = {};
  for (const day of Object.values(log)) {
    for (const [id, r] of Object.entries(day)) {
      const t = (out[id] ??= { requests: 0, reported: 0, input: 0, output: 0 });
      t.requests += r.requests;
      t.reported += r.reported;
      t.input += r.input;
      t.output += r.output;
    }
  }
  return out;
}
