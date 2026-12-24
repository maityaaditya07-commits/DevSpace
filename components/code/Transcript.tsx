"use client";
import { workReport } from "@/lib/code/receipt";
import { memo, useMemo, useState } from "react";
import { Icon } from "@/components/Icons";
import { Mark } from "@/components/Logo";
import { Markdown } from "@/components/chat/Message";
import { parseReply, type Change } from "@/lib/agent";
import { diffLines, diffStats } from "@/lib/diff";
import type { Files } from "@/lib/files";
import type { Execution, ExecStatus } from "@/lib/code/engine";
import type { CodeMsg, Verdict } from "@/lib/workspace";
import DiffView from "./DiffView";

type CardProps = { change: Change; before: string | undefined; verdict?: Verdict; streaming: boolean; onDecide: (v: Verdict) => void };

function ChangeCard({ change, before, verdict, streaming, onDecide }: CardProps) {
  const [open, setOpen] = useState(false);
  const lines = useMemo(() => {
    if (!change.done) return [];
    if (change.content === null) return (before ?? "").split("\n").map((text) => ({ t: "-" as const, text }));
    return diffLines(before ?? "", change.content);
  }, [change, before]);
  const { added, removed } = diffStats(lines);
  // Once decided, the file already matches the change, so "New" vs "Edit" can no longer be told apart.
  const kind = change.content === null ? "Delete" : verdict ? "" : before === undefined ? "New" : "Edit";

  let status = <span className="text-muted">+{added} −{removed}</span>;
  if (verdict) status = <span className={verdict === "accepted" ? "text-nv-text" : "text-faint"}>{verdict === "accepted" ? "Applied" : "Rejected"}</span>;
  else if (!change.done) status = streaming ? <span className="animate-pulse text-muted">Writing…</span> : <span className="text-faint">Incomplete</span>;

  return (
    <div className="overflow-hidden rounded-xl border border-line">
      <button onClick={() => setOpen((o) => !o)} disabled={!change.done || !!verdict} aria-expanded={open} className="flex w-full items-center gap-3 px-3 py-2.5 text-left text-sm transition-colors enabled:hover:bg-surface">
        {kind && <span className="text-faint">{kind}</span>}
        <span className="min-w-0 flex-1 truncate font-mono">{change.path}</span>
        {status}
      </button>
      {open && change.done && !verdict && <DiffView lines={lines} />}
      {!verdict && change.done && (
        <div className="flex gap-2 border-t border-line px-3 py-2">
          <button onClick={() => onDecide("accepted")} className="rounded-lg bg-nv px-3 py-1 text-sm font-medium text-on-nv transition-colors hover:bg-nv-hover">Accept</button>
          <button onClick={() => onDecide("rejected")} className="rounded-lg border border-line px-3 py-1 text-sm transition-colors hover:border-faint">Reject</button>
        </div>
      )}
    </div>
  );
}

type TurnProps = {
  index: number;
  msg: CodeMsg;
  streaming: boolean;
  decisions: Record<string, Verdict>;
  files: Files;
  onDecide: (index: number, changes: Change[], verdict: Verdict) => void;
};

// Memoized: while one reply streams, earlier turns don't re-render.
const Turn = memo(function Turn({ index, msg, streaming, decisions, files, onDecide }: TurnProps) {
  const parsed = useMemo(() => parseReply(msg.content), [msg.content]);
  const { prose, runs, todos } = parsed;
  const changes = msg.changes ?? parsed.changes; // stored changes include edit_file results with full contents
  const pending = msg.interrupted ? [] : changes.filter((c) => c.done && !decisions[`${index}:${c.path}`]);
  const asking = streaming ? parsed.actions.filter((a) => !["write_file", "delete_file", "run"].includes(a.tool)) : [];

  return (
    <div className="rise-fast space-y-3">
      {prose && <Markdown text={prose} />}
      {todos && (
        <div className="rounded-xl border border-line p-3">
          <p className="mb-2 flex items-center gap-2 text-sm font-medium"><Icon name="list" className="size-4 text-nv-text" /> Tasks <span className="text-faint">{todos.filter((t) => t.done).length}/{todos.length}</span></p>
          <ul className="space-y-1.5">
            {todos.map((t, i) => (
              <li key={i} className="flex items-start gap-2.5 text-[15px]">
                <span className={`mt-1 grid size-4 shrink-0 place-items-center rounded border ${t.done ? "border-nv bg-nv text-on-nv" : "border-line"}`}>{t.done && <Icon name="check" className="size-3" />}</span>
                <span className={t.done ? "text-faint line-through" : ""}>{t.text}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {!msg.interrupted && changes.map((c) => (
        <ChangeCard key={c.path} change={c} before={c.before !== undefined ? (c.before ?? undefined) : files[c.path]} verdict={decisions[`${index}:${c.path}`]} streaming={streaming} onDecide={(v) => onDecide(index, [c], v)} />
      ))}
      {asking.map((a, i) => (
        <p key={i} className="truncate rounded-lg border border-line px-3 py-1.5 font-mono text-sm text-muted">{a.tool} {JSON.stringify(a.args)}</p>
      ))}
      {msg.note && <p className={`text-sm ${msg.interrupted ? "text-danger" : "text-faint"}`}>{msg.note}</p>}
      {runs.map((cmd, i) => (
        <p key={i} className="truncate rounded-lg border border-line px-3 py-1.5 font-mono text-sm"><span className="text-nv-text">$ </span>{cmd}</p>
      ))}
      {pending.length > 1 && !streaming && (
        <div className="flex gap-4 text-sm">
          <button onClick={() => onDecide(index, pending, "accepted")} className="text-nv-text hover:underline">Accept all</button>
          <button onClick={() => onDecide(index, pending, "rejected")} className="text-faint hover:text-fg">Reject all</button>
        </div>
      )}
      {streaming && <Mark height={22} className="breathe" />}
    </div>
  );
});

const STATUS_CLASS: Record<ExecStatus, string> = {
  ok: "text-nv-text",
  applied: "text-nv-text",
  proposed: "text-muted",
  error: "text-danger",
  blocked: "text-faint",
  skipped: "text-faint",
};

const arg = (e: Execution, k: string) => String(e.input[k] ?? "");
function describe(e: Execution): string {
  switch (e.tool) {
    case "read_file": return `Read ${arg(e, "path")}`;
    case "write_file": return `Wrote ${arg(e, "path")}`;
    case "edit_file": return `Edited ${arg(e, "path")}`;
    case "delete_file": return `Deleted ${arg(e, "path")}`;
    case "search": return `Searched "${arg(e, "pattern")}"`;
    case "list_files": return "Listed files";
    case "run": return `Ran ${arg(e, "command")}`;
    case "run_tests": return "Ran tests";
    case "check_json": case "check_links": case "check_syntax": return `Checked ${arg(e, "path")}`;
    default: return e.tool;
  }
}

/** Results DevSpace sent back to the agent: structured executions, or older plain-text command output. */
type CommandDecision = (index: number, id: string, run: boolean) => void;

const ToolCard = memo(function ToolCard({ msg, index, onCommand, report }: { msg: CodeMsg; index: number; onCommand?: CommandDecision; report?: () => string }) {
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(false);
  const calls = msg.calls;
  // Operations held for the user's approval: commands, and file changes the folder's profile wants approved.
  const asking = onCommand ? (calls ?? []).filter((c) => c.status === "proposed" && !c.approval && (c.approvalId || c.tool === "run")) : [];
  let label: string;
  let tone = "text-muted";
  if (!calls) {
    const count = (msg.content.match(/^\$ /gm) ?? []).length;
    label = msg.content.startsWith("Command results:") ? `Ran ${count} command${count === 1 ? "" : "s"}` : "Earlier conversation summarized";
  } else if (!calls.length) {
    label = msg.content.split("\n")[0];
  } else {
    const failed = calls.filter((c) => c.status === "error").length;
    if (msg.final) label = failed ? `Checks: ${failed} of ${calls.length} failed` : `Checks passed (${calls.length})`;
    else label = calls.slice(0, 3).map(describe).join(", ") + (calls.length > 3 ? ` and ${calls.length - 3} more` : "") + (failed ? ` · ${failed} failed` : "");
    if (failed) tone = "text-danger";
    else if (msg.final) tone = "text-nv-text";
  }
  return (
    <div className="rise-fast overflow-hidden rounded-xl border border-line">
      <button onClick={() => setOpen((o) => !o)} aria-expanded={open} className={`flex w-full items-center gap-3 px-3 py-2 text-left text-sm transition-colors hover:bg-surface ${tone}`}>
        <Icon name={msg.final ? "check" : "terminal"} className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <Icon name="chevronDown" className={`size-4 shrink-0 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && !calls && <pre className="max-h-64 overflow-auto whitespace-pre-wrap border-t border-line bg-code p-3 font-mono text-[13px] leading-5">{msg.content.replace(/^Command results:\n?/, "")}</pre>}
      {open && calls && (
        <ul className="divide-y divide-line border-t border-line">
          {calls.length === 0 && <li className="px-3 py-2 text-sm text-muted">{msg.content}</li>}
          {calls.map((c) => (
            <li key={c.id} className="text-sm">
              <p className="flex items-center gap-2 px-3 py-1.5">
                <span className={`font-mono text-xs ${STATUS_CLASS[c.status]}`}>{c.status}</span>
                <span className="min-w-0 flex-1 truncate">{describe(c)}</span>
                <span className="font-mono text-xs text-faint">{c.id}</span>
              </p>
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap bg-code px-3 py-2 font-mono text-[13px] leading-5">{c.output}</pre>
            </li>
          ))}
        </ul>
      )}
      {open && report && <button onClick={() => { navigator.clipboard.writeText(report()).then(() => setCopied(true), () => {}); }} title="What changed and which checks really ran, as text for a pull request or a message" className="flex w-full items-center gap-2 border-t border-line px-3 py-2 text-left text-sm text-muted hover:text-fg"><Icon name="copy" className="size-4" />{copied ? "Copied" : "Copy work report"}</button>}
      {asking.map((c) => <ApprovalCard key={c.id} exec={c} onAnswer={(yes) => onCommand!(index, c.id, yes)} />)}
    </div>
  );
});

const RISK_TONE: Record<string, string> = { low: "text-muted border-line", medium: "text-warn border-warn/50", high: "text-orange-500 border-orange-500/60", critical: "text-danger border-danger/70" };

/** What the agent wants to do, how risky it is, and the choice. File changes can be inspected first. */
function ApprovalCard({ exec, onAnswer }: { exec: Execution; onAnswer: (yes: boolean) => void }) {
  const [diff, setDiff] = useState(false);
  const command = exec.input.command !== undefined ? String(exec.input.command) : null;
  const change = exec.change;
  return (
    <div className="space-y-2 border-t border-nv/60 px-3 py-2.5 text-sm">
      <div className="flex items-start gap-2">
        <p className="min-w-0 flex-1 break-all font-mono text-[13px]">{command !== null ? <><span className="text-nv-text">$ </span>{command}</> : /^(browser|desktop)_/.test(exec.tool) ? `${exec.tool.replace("_", ": ").replace(/_/g, " ")}${exec.input.ref !== undefined ? ` (element ${String(exec.input.ref)})` : ""}` : `${change?.content === null ? "Delete" : "Write"} ${change?.path ?? String(exec.input.path ?? "")}`}</p>
        {exec.risk && <span className={`shrink-0 rounded border px-1.5 text-[11px] first-letter:uppercase ${RISK_TONE[exec.risk] ?? RISK_TONE.low}`}>{exec.risk} risk</span>}
      </div>
      <p className="text-muted">{exec.output.replace(/^Waiting for the user to approve: /, "Needs your approval: ")}</p>
      {change && change.content !== null && diff && <div className="max-h-64 overflow-auto rounded border border-line"><DiffView lines={diffLines(change.before ?? "", change.content)} /></div>}
      <div className="flex gap-2">
        <button onClick={() => onAnswer(true)} className="rounded-lg bg-nv px-3 py-1 font-medium text-on-nv transition-colors hover:bg-nv-hover">{command !== null ? "Run" : "Allow"}</button>
        <button onClick={() => onAnswer(false)} className="rounded-lg border border-line px-3 py-1 transition-colors hover:border-faint">{command !== null ? "Don't run" : "Don't allow"}</button>
        {change && change.content !== null && <button onClick={() => setDiff((v) => !v)} className="ml-auto text-xs text-muted hover:text-fg">{diff ? "Hide changes" : "Show changes"}</button>}
      </div>
    </div>
  );
}

type Props = {
  msgs: CodeMsg[];
  liveLast: boolean;
  decisions: Record<string, Verdict>;
  files: Files;
  planReady: boolean;
  onDecide: (index: number, changes: Change[], verdict: Verdict) => void;
  onRewind: (index: number) => void;
  onApprovePlan: () => void;
  onCommand?: CommandDecision; // real folders: approve or decline a command the agent proposed
  onCompare?: (index: number) => void; // show what changed since this prompt's checkpoint
};

export default function Transcript({ msgs, liveLast, decisions, files, planReady, onDecide, onRewind, onCompare, onApprovePlan, onCommand }: Props) {
  return (
    <div className="space-y-6">
      {msgs.map((m, i) => {
        if (m.role === "assistant") return <Turn key={i} index={i} msg={m} streaming={liveLast && i === msgs.length - 1} decisions={decisions} files={files} onDecide={onDecide} />;
        if (m.tool) return <ToolCard key={i} msg={m} index={i} onCommand={onCommand} report={m.final ? () => workReport(msgs, i) : undefined} />;
        return (
          <div key={i} className="group rise-fast flex items-start justify-end gap-2">
            {m.checkpoint && onCompare && (
              <button onClick={() => onCompare(i)} title="Files changed since this prompt, and by whom" className="mt-1.5 flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1 text-sm text-faint opacity-0 transition-opacity hover:text-fg focus-visible:opacity-100 group-hover:opacity-100">
                <Icon name="layers" className="size-4" /> Changes
              </button>
            )}
            {m.checkpoint && (
              <button onClick={() => onRewind(i)} title="Rewind code and conversation to before this prompt" className="mt-1.5 flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1 text-sm text-faint opacity-0 transition-opacity hover:text-fg focus-visible:opacity-100 group-hover:opacity-100">
                <Icon name="rewind" className="size-4" /> Rewind
              </button>
            )}
            <p className="min-w-0 max-w-[85%] whitespace-pre-wrap break-words rounded-2xl bg-surface-2 px-4 py-2.5 text-[16px] leading-7">{m.content}</p>
          </div>
        );
      })}
      {planReady && (
        <div className="rise-fast flex flex-wrap items-center gap-3 rounded-xl border border-nv/60 p-4">
          <p className="min-w-0 flex-1 text-[15px]">Plan ready. Approve it to start making changes.</p>
          <button onClick={onApprovePlan} className="rounded-lg bg-nv px-4 py-2 text-sm font-medium text-on-nv transition-colors hover:bg-nv-hover">Approve and build</button>
        </div>
      )}
    </div>
  );
}
