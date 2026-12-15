// Deliverable manager: versions every file the agent writes and validates it before a task may complete.
import { cleanPath } from "../files";
import type { Source } from "../stream";
import type { RawDeliverable } from "./observe";
import type { Deliverable, HistoryEvent, Task, ToolCallRecord } from "./types";

export const MAX_DELIVERABLE = 1_000_000; // characters

/** URLs the agent may cite: those returned by tools in this task, and those the user wrote. */
export function knownSources(task: Pick<Task, "calls" | "messages">): Map<string, Source> {
  const out = new Map<string, Source>();
  for (const c of task.calls) for (const s of c.result?.sources ?? []) out.set(normUrl(s.url), s);
  for (const m of task.messages) for (const url of urls(m.content)) out.set(normUrl(url), { title: url, url });
  return out;
}

const urls = (text: string) => [...text.matchAll(/https?:\/\/[^\s)<>"'\]]+/g)].map((m) => m[0].replace(/[.,;:!?]+$/, ""));
const normUrl = (url: string) => url.replace(/#.*$/, "").replace(/\/$/, "").toLowerCase();

function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n") { row.push(cell.replace(/\r$/, "")); rows.push(row); row = []; cell = ""; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

/** Format checks for one deliverable. Returns the problems found; empty means valid. */
export function validate(d: Pick<Deliverable, "name" | "type">, content: string, known: Map<string, Source>): string[] {
  const problems: string[] = [];
  if (!cleanPath(d.name)) problems.push("The file name is missing or unsafe.");
  if (!content.trim()) problems.push("The file is empty.");
  if (content.length > MAX_DELIVERABLE) problems.push("The file is larger than 1 MB.");
  if (d.type === "json") {
    try {
      JSON.parse(content);
    } catch (e) {
      problems.push(`Invalid JSON: ${(e as Error).message}`);
    }
  }
  if (d.type === "csv") {
    const rows = csvRows(content);
    if (rows.length < 1) problems.push("The CSV has no rows.");
    const width = rows[0]?.length ?? 0;
    const bad = rows.findIndex((r) => r.length !== width);
    if (bad > 0) problems.push(`CSV row ${bad + 1} has ${rows[bad].length} columns; the header has ${width}.`);
  }
  if (d.type === "html") {
    if (!/<[a-z][\s\S]*>/i.test(content)) problems.push("The HTML has no elements.");
    if (/<html[\s>]/i.test(content) && !/<\/html>/i.test(content)) problems.push("The HTML document is not closed (</html> missing).");
  }
  if (d.type === "markdown" || d.type === "text") {
    const invented = urls(content).filter((u) => !known.has(normUrl(u)));
    if (invented.length) problems.push(`Cites URL(s) that no tool returned and the user did not give: ${[...new Set(invented)].slice(0, 3).join(", ")}. Cite only sources from tool results.`);
  }
  return problems;
}

/** Adds a new version (only when the content changed) and re-validates. Returns the list and what happened. */
export function upsertDeliverable(task: Task, raw: RawDeliverable, stepId: string, now: number): { deliverables: Deliverable[]; event: HistoryEvent | null } {
  const name = cleanPath(raw.name) ?? raw.name;
  const known = knownSources(task);
  const existing = task.deliverables.find((d) => d.name === name);
  const latest = existing?.versions[existing.versions.length - 1];
  if (existing && latest?.content === raw.content && existing.complete === raw.complete) return { deliverables: task.deliverables, event: null };
  const versions = existing ? [...existing.versions] : [];
  if (latest && !existing?.complete) versions.pop(); // replace a cut-off draft instead of keeping it as a version
  versions.push({ version: (versions[versions.length - 1]?.version ?? 0) + 1, content: raw.content, stepId, at: now });
  const cited = urls(raw.content).map((u) => known.get(normUrl(u))).filter((s): s is Source => !!s);
  const next: Deliverable = {
    name,
    type: raw.type,
    versions,
    complete: raw.complete,
    problems: raw.complete ? validate({ name, type: raw.type }, raw.content, known) : ["Not finished: the file was cut off."],
    sources: [...new Map(cited.map((s) => [s.url, s])).values()],
  };
  const deliverables = existing ? task.deliverables.map((d) => (d.name === name ? next : d)) : [...task.deliverables, next];
  const v = versions[versions.length - 1].version;
  const event: HistoryEvent = { at: now, type: "deliverable", stepId, text: `${name} v${v}${next.problems.length ? ` (problems: ${next.problems.join(" ")})` : " (valid)"}` };
  return { deliverables, event };
}

export const latestContent = (d: Deliverable) => d.versions[d.versions.length - 1]?.content ?? "";

/** Every deliverable complete and valid, or the problems that block completion. */
export function verifyDeliverables(deliverables: Deliverable[]): string[] {
  return deliverables.flatMap((d) => (d.complete && !d.problems.length ? [] : [`${d.name}: ${d.problems.join(" ") || "incomplete"}`]));
}

export const callSources = (calls: ToolCallRecord[]) => calls.flatMap((c) => c.result?.sources ?? []);
