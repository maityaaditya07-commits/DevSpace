// The Code agent loop, independent of React and of any model provider:
//   understand -> inspect -> plan -> read -> edit -> run -> test -> observe errors -> debug -> verify.
// Every tool request becomes an Execution with an ID, structured input, status and result. Results come only from
// DevSpace: text in a reply that looks like a tool result is cut off, and nothing the model says counts as verification.
import { parseReply, type Action, type Change, type PermissionMode } from "../agent";
import { fitMessages, shorten, summaryPrompt, totalTokens, UNKNOWN_BUDGET } from "../budget";
import { classifyError, backoff } from "../engine/observe";
import { redactSecrets } from "../secrets";
import { ContextLimitError } from "../stream";
import { checkArgs, type Tool } from "../engine/tools";
import type { ModelPort, Risk } from "../engine/types";
import type { Files } from "../files";
import type { Git } from "../git";
import { isReadOnly, type ShellResult } from "../shell";
import type { ApiMsg } from "../stream";
import type { CodeMsg, Workspace } from "../workspace";
import { approvalOf } from "../local/client";
import { memoryFs, overlayFs, type CodeFs } from "./fs";
import type { ExecutionRecord } from "../tools/types";
import { codeTools, testCommand, type CodeToolHost } from "./tools";
import { excludeFs } from "./project";
import { agentWrote } from "./history";
import { diffLines } from "../diff";
import { joinChunk } from "../restart";

export type ExecStatus = "ok" | "error" | "applied" | "proposed" | "blocked" | "skipped";
export type Execution = {
  approval?: "approved" | "declined"; // a proposed command or change the user decided on
  approvalId?: string; // the local service's approval record for this exact operation
  risk?: string;
  change?: Change; // a file change held for approval
  id: string;
  tool: string;
  input: Record<string, unknown>;
  status: ExecStatus;
  output: string;
  error?: string;
  startedAt: number;
  finishedAt: number;
};

export type TurnStatus = "done" | "review" | "stopped" | "error" | "limit";
export type TurnResult = { status: TurnStatus; error?: string; verified?: boolean; checks?: Execution[]; unbackedClaim?: boolean };

/** Where the loop is, for the UI: which round and what it is doing now. */
export type Progress = { round: number; maxRounds: number; phase: "thinking" | "reading" | "editing" | "running" | "testing" | "checking"; detail?: string };

export type CodeHost = {
  get: () => Workspace;
  update: (change: (w: Workspace) => Workspace) => void;
  /** The project's files: in memory for browser sessions, the real folder for local ones. */
  fs: CodeFs;
  /** Makes one change real (auto mode, or after the user accepts). Throws when it can't, e.g. the file changed meanwhile. */
  apply: (change: Change) => Promise<void>;
  /** The workspace shell: simulated for browser sessions, the local service's terminal for real folders. */
  shell?: (command: string, state: { files: Files; git: Git }, signal: AbortSignal) => Promise<ShellResult>;
  /** Tools: real Git for local folders, your tool choices, and where executions are logged. */
  git?: CodeToolHost["git"];
  computer?: CodeToolHost["computer"];
  toolGrants?: string[] | null;
  toolLog?: (r: ExecutionRecord) => void;
  /** Paths the user keeps away from the agent (glob patterns, project settings). */
  exclude?: string[];
  /** Real folders: whether a command may run now, needs the user's approval, or is refused (the service enforces the same). */
  commandPolicy?: { decide: (command: string, mode: PermissionMode) => { decision: "allow" | "ask" | "deny"; label: string; reason: string } };
  /** Compiles JavaScript without running it (in a sandbox). null when it parses. */
  checkSyntax: (code: string) => Promise<string | null>;
};

/** A host for a browser session: files live in the workspace record. */
export function browserHost(h: Omit<CodeHost, "fs" | "apply">): CodeHost {
  return {
    ...h,
    fs: memoryFs(() => h.get().files),
    apply: async (ch) =>
      h.update((w) => {
        const files = { ...w.files };
        if (ch.content === null) delete files[ch.path];
        else files[ch.path] = ch.content;
        return agentWrote({ ...w, files }, [ch], Date.now()); // the journal knows this was the agent, not you
      }),
  };
}

export type TurnOptions = {
  host: CodeHost;
  port: ModelPort;
  mode: PermissionMode;
  system: (files: Files) => string;
  signal: AbortSignal;
  onLive?: (text: string | null) => void;
  /** The model's reasoning as it arrives (models that think before answering); never part of the reply. */
  onThinking?: (text: string) => void;
  maxRounds?: number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  now?: () => number;
  makeId?: () => string;
  knownKeys?: string[]; // the keys configured in Settings, removed from tool output
  onProgress?: (p: Progress) => void;
};

export const MAX_ROUNDS = 8;
const MAX_VERIFY_ROUNDS = 2;
const MODEL_RETRIES = 2;
const RESULT_LIMIT = 8000;
const OLD_RESULT_LIMIT = 1500;
const KEEP_FULL_RESULTS = 4;

export const BLOCKED = "Not run: this command changes files or git, and edits need the user's approval in this mode. Propose changes with <file>, edit_file or <delete> instead, or ask the user to run it in the terminal.";

const sleeper = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => { clearTimeout(t); reject(signal.reason); }, { once: true });
  });
const randomId = () => `x${Math.random().toString(36).slice(2, 10)}`;

/** The conversation as the model sees it. Older tool results are shortened so long sessions stay within context. */
export function modelMessages(system: string, msgs: CodeMsg[], summary?: { upTo: number; text: string }): ApiMsg[] {
  const toolIdx = msgs.flatMap((m, i) => (m.tool && m.calls ? [i] : []));
  const recent = new Set(toolIdx.slice(-KEEP_FULL_RESULTS));
  const from = summary && summary.upTo <= msgs.length ? summary.upTo : 0;
  return [
    { role: "system", content: system },
    // Long sessions: what came before `from` is replaced by its summary (the stored conversation is kept whole).
    ...(from ? [{ role: "user" as const, content: `Summary of the earlier part of this session (the messages themselves are not shown):\n${summary!.text}` }, { role: "assistant" as const, content: "Understood. Continuing from there." }] : []),
    ...msgs.slice(from).map((m, j): ApiMsg => ({
      role: m.role,
      content: m.tool && m.calls && !recent.has(j + from) && m.content.length > OLD_RESULT_LIMIT ? `${m.content.slice(0, OLD_RESULT_LIMIT)}\n…(older result shortened)` : m.content,
    })),
  ];
}

const KEEP_RECENT = 8;

/**
 * Summarizes the older part of a long session with the light model, so the model's view fits its context.
 * Returns false when there is nothing older to summarize or the summary failed.
 */
export async function compactSession(host: CodeHost, port: ModelPort, signal: AbortSignal, keep = KEEP_RECENT): Promise<boolean> {
  const w = host.get();
  const from = w.summary?.upTo ?? 0;
  let upTo = w.msgs.length - keep;
  while (upTo > from && !(w.msgs[upTo]?.role === "user" && !w.msgs[upTo].tool)) upTo--; // start the kept part at a prompt
  if (upTo <= from) return false;
  const transcript = w.msgs.slice(from, upTo).map((m) => `${m.tool ? "Results" : m.role === "user" ? "User" : "Agent"}: ${shorten(m.content, 4000)}`).join("\n\n");
  let text = "";
  try {
    for await (const chunk of (port.light ?? port).stream(summaryPrompt(transcript, w.summary?.text), signal)) text = joinChunk(text, chunk);
  } catch {
    return false;
  }
  if (!text.trim()) return false;
  host.update((x) => ({ ...x, summary: { upTo, text: text.trim() } }));
  return true;
}

/** What the model reads back: structured, with the execution ID and status DevSpace assigned. */
export function observation(execs: Execution[], notes: string[] = []): string {
  const blocks = execs.map((e) => {
    const out = e.output.length > RESULT_LIMIT ? `${e.output.slice(0, RESULT_LIMIT)}\n…(cut at ${RESULT_LIMIT} characters)` : e.output;
    return `<tool_result id="${e.id}" tool="${e.tool}" status="${e.status}">\n${out}${e.error && !out.includes(e.error) ? `\nERROR: ${e.error}` : ""}\n</tool_result>`;
  });
  return [...notes, ...blocks].join("\n\n");
}

function riskOf(tool: Tool, args: Record<string, unknown>): Risk {
  return tool.name === "run" ? (isReadOnly(String(args.command ?? "")) ? "read" : "write") : tool.risk;
}

/** Runs one agent turn on the workspace's current conversation (its last message is the user's request or a tool result). */
export async function runCodeTurn(o: TurnOptions): Promise<TurnResult> {
  const { host, port, mode, signal } = o;
  const now = o.now ?? Date.now;
  const makeId = o.makeId ?? randomId;
  const sleep = o.sleep ?? sleeper;
  const maxRounds = o.maxRounds ?? MAX_ROUNDS;
  const changed = new Set<string>(); // applied this turn, for verification
  // Keys and tokens never enter the conversation, even when a command or file prints them.
  const scrubbed = (list: Execution[]) => list.map((e) => ({ ...e, output: redactSecrets(e.output, o.knownKeys ?? []).text, error: e.error && redactSecrets(e.error, o.knownKeys ?? []).text }));
  let verifyRounds = 0;
  let emptyReplies = 0;
  let nudged = false; // told once that a claim of passing tests had nothing behind it
  let unbackedClaim: boolean | undefined;
  const origin = new Map<string, string | null>(); // each file as it was before this turn changed it, for the final review
  const progress = (phase: Progress["phase"], detail?: string, round = 0) => o.onProgress?.({ round: round + 1, maxRounds, phase, detail });
  let checks: Execution[] | undefined;
  let verified: boolean | undefined;

  for (let round = 0; round < maxRounds; round++) {
    // 1. Ask the model, retrying connection hiccups before any text arrived.
    let reply = "";
    const budget = port.budget ?? UNKNOWN_BUDGET;
    const view = () => modelMessages(o.system(host.get().files), host.get().msgs, host.get().summary);
    if (totalTokens(view()) > budget) await compactSession(host, port, signal);
    let squeezed = false;
    progress("thinking", undefined, round);
    for (let attempt = 0; ; attempt++) {
      reply = "";
      try {
        o.onLive?.("");
        for await (const chunk of port.stream(fitMessages(view(), budget).messages, signal, { onThinking: o.onThinking })) {
          reply = joinChunk(reply, chunk);
          o.onLive?.(reply);
        }
        break;
      } catch (e) {
        o.onLive?.(null);
        if (signal.aborted) {
          if (reply.trim()) saveInterrupted(host, reply, "Stopped by you before the reply finished. Its actions were not run.");
          return { status: "stopped" };
        }
        const err = classifyError(e);
        if (reply.trim()) {
          saveInterrupted(host, reply, `The reply was cut off (${err.message}). Its actions were not run.`);
          return { status: "error", error: err.message };
        }
        // The provider says the prompt is too long: summarize more of the session and try once more.
        if (e instanceof ContextLimitError && !squeezed) {
          squeezed = true;
          if (await compactSession(host, port, signal, 3)) continue;
        }
        if (!err.recoverable || attempt >= MODEL_RETRIES) return { status: "error", error: err.message };
        await sleep(backoff(attempt), signal).catch(() => undefined);
        if (signal.aborted) return { status: "stopped" };
      }
    }
    o.onLive?.(null);

    if (!reply.trim()) {
      if (++emptyReplies > 1) return { status: "error", error: "The model returned an empty reply twice." };
      host.update((w) => ({ ...w, msgs: [...w.msgs, { role: "user", tool: true, calls: [], content: "Your reply was empty. Continue with the task." }] }));
      continue;
    }

    // 2. Parse. Anything after imagined tool results is dropped before it is stored.
    const parsed = parseReply(reply);
    const stored = parsed.fabricated ? cutAtFake(reply) : reply;
    host.update((w) => ({ ...w, msgs: [...w.msgs, { role: "assistant", content: stored, note: parsed.fabricated ? "Text that imitated tool results was removed from this reply." : undefined }] }));
    const index = host.get().msgs.length - 1;

    // 3. Execute in order, under the permission mode.
    // Each finished action is saved at once: if the page closes mid-reply, Continue knows what already ran.
    const persist = (list: Execution[]) => host.update((w) => {
      const msg: CodeMsg = { role: "user", tool: true, partial: true, calls: scrubbed(list), content: `${observation(scrubbed(list))}\n\n(Still running: more results may follow.)` };
      return { ...w, msgs: w.msgs[w.msgs.length - 1]?.partial ? [...w.msgs.slice(0, -1), msg] : [...w.msgs, msg] };
    });
    const { execs, changes, proposed } = await execute(parsed.actions, { host, mode, signal, index, now, makeId, changed, origin, persist, progress: (phase, detail) => progress(phase, detail, round) });
    if (changes.length) host.update((w) => ({ ...w, msgs: w.msgs.map((m, i) => (i === index ? { ...m, changes } : m)) }));
    if (signal.aborted) {
      record(host, scrubbed(execs), []);
      return { status: "stopped" };
    }

    const notes: string[] = [];
    if (parsed.fabricated) notes.push("Note: your reply contained text formatted as tool results. It was removed. Only results DevSpace returns in <tool_result> blocks are real; wait for them.");
    for (const what of parsed.incomplete) notes.push(`ERROR: your ${what} was cut off before its closing tag, so it was not used. Write it again in full.`);

    // 4. Decide what happens next.
    if (proposed) {
      record(host, scrubbed(execs), notes);
      return { status: "review" }; // ask mode: the user reviews the changes before anything else runs
    }
    if (execs.length || notes.length) {
      record(host, scrubbed(execs), notes);
      if (mode === "plan" && !execs.some((e) => e.status === "ok") && !notes.length) return { status: "done" };
      continue; // observe the results in the next round
    }

    // 5. A reply with no actions is the model's answer. Verify what this turn changed before accepting it.
    let roundChecks: Execution[] = [];
    if (mode === "auto" && changed.size) {
      progress("checking", undefined, round);
      checks = roundChecks = await verify(host, [...changed], signal, now, makeId);
      verified = checks.every((c) => c.status === "ok");
      if (!verified && verifyRounds < MAX_VERIFY_ROUNDS && round + 1 < maxRounds) {
        verifyRounds++;
        record(host, scrubbed(checks), ["DevSpace checked your changes and found problems. Fix them, then answer again."]);
        continue;
      }
    }
    // The model may not claim tests or checks passed unless DevSpace ran them since the user's request.
    if (mode !== "plan" && claimsChecks(stored) && !hasEvidence([...sinceRequest(host.get().msgs), ...roundChecks])) {
      if (!nudged && round + 1 < maxRounds) {
        nudged = true;
        record(host, scrubbed(roundChecks), [UNBACKED]);
        continue;
      }
      unbackedClaim = true;
      host.update((w) => ({ ...w, msgs: w.msgs.map((m, i) => (i === index ? { ...m, note: "DevSpace: this reply says tests or checks passed, but none ran for this request." } : m)) }));
    }
    const review = origin.size ? [await reviewDiff(host.fs, origin, now, makeId)] : [];
    if (roundChecks.length || review.length) record(host, scrubbed([...roundChecks, ...review]), [], true);
    return { status: "done", verified, checks, unbackedClaim };
  }
  return { status: "limit", error: `Stopped after ${maxRounds} rounds. Send a message to continue.`, verified, checks };
}

type ExecContext = { host: CodeHost; mode: PermissionMode; signal: AbortSignal; index: number; now: () => number; makeId: () => string; changed: Set<string>; origin: Map<string, string | null>; persist?: (execs: Execution[]) => void; progress: (phase: Progress["phase"], detail?: string) => void };

const PHASE: Record<string, Progress["phase"]> = { write_file: "editing", edit_file: "editing", delete_file: "editing", run: "running", run_tests: "testing" };

async function execute(actions: Action[], c: ExecContext) {
  const { host, mode, signal, index, now, makeId } = c;
  const execs: Execution[] = [];
  const save = () => { if (execs.length) c.persist?.(execs); };
  const byPath = new Map<string, Change>();
  // The reply sees its own earlier edits, so edit_file after write_file works. In auto mode they are already applied.
  const pending = new Map<string, Change>();
  const agentFs = excludeFs(host.fs, host.exclude); // excluded paths are invisible to every tool
  const registryFs = mode === "auto" ? agentFs : overlayFs(agentFs, pending);
  const registry = codeTools({ fs: registryFs, shell: shellFor(host), git: host.git, computer: host.computer, grants: host.toolGrants, log: host.toolLog });
  let proposed = false;

  for (const action of actions) {
    const startedAt = now();
    const done = (status: ExecStatus, output: string, error?: string) =>
      execs.push({ id: makeId(), tool: action.tool, input: action.args, status, output, error, startedAt, finishedAt: now() });
    save();
    if (signal.aborted) break;
    c.progress(PHASE[action.tool] ?? "reading", String(action.args.path ?? action.args.command ?? action.args.pattern ?? action.args.file ?? "") || undefined);
    const tool = registry.get(action.tool);
    if (action.error) { done("error", action.error, action.error); continue; }
    if (!tool) { done("error", `Unknown tool "${action.tool}". Available: ${registry.all().map((t) => t.name).join(", ")}.`, "unknown tool"); continue; }
    const bad = checkArgs(tool, action.args);
    if (bad) { done("error", bad, bad); continue; }
    const risk = riskOf(tool, action.args);

    const why = tool.unavailable();
    if (why) { done("error", why, "unavailable"); continue; }
    if (host.commandPolicy && (tool.name === "run" || tool.name === "run_tests") && !action.args.file) {
      const command = tool.name === "run" ? String(action.args.command) : await testCommand(registryFs);
      if (command) {
        const d = host.commandPolicy.decide(command, mode);
        if (d.decision === "deny") { done("blocked", `Not allowed: ${d.label.toLowerCase()} (${d.reason}).${mode === "plan" ? " Plan mode only runs commands that read." : " Ask the user to run it themselves if it is needed."}`, "refused by policy"); continue; }
        if (proposed) { done("skipped", "Not run: your other changes are waiting for the user's review.", "waiting for review"); continue; }
        if (d.decision === "ask") {
          proposed = true;
          execs.push({ id: makeId(), tool: "run", input: { command }, status: "proposed", output: `Waiting for the user to approve: ${d.label.toLowerCase()} (${d.reason}).`, startedAt, finishedAt: now() });
          continue;
        }
      }
    } else if (mode === "plan" && risk !== "read") { done("blocked", "Plan mode: nothing may change. Put this in the plan instead.", "blocked in plan mode"); continue; }
    // Browser sessions: the simulated shell only reads in ask mode. Real folders: the local service decides.
    if (!host.commandPolicy && host.fs.kind === "browser" && mode === "ask" && tool.name === "run" && risk !== "read") { done("blocked", BLOCKED, "needs approval"); continue; }
    if (proposed && (tool.name === "run" || tool.name === "run_tests")) { done("skipped", "Not run: your file changes are waiting for the user's review.", "waiting for review"); continue; }

    let result;
    try {
      result = await tool.run(action.args, { signal, taskId: host.get().id });
    } catch (e) {
      if (signal.aborted) break;
      const ap = approvalOf(e);
      if (ap && tool.serviceGated) {
        // A browser action the service holds for the user's approval (it submits, sends or deletes something).
        proposed = true;
        execs.push({ id: makeId(), tool: action.tool, input: action.args, status: "proposed", output: `Waiting for the user to approve: ${ap.summary} (${ap.reason}).`, approvalId: ap.id, risk: ap.risk, startedAt, finishedAt: now() });
        continue;
      }
      if (ap) {
        // The service is holding this command for the user's approval.
        const command = tool.name === "run" ? String(action.args.command) : await testCommand(registryFs);
        proposed = true;
        execs.push({ id: makeId(), tool: "run", input: { command }, status: "proposed", output: `Waiting for the user to approve: ${ap.label.toLowerCase()} (${ap.reason}).`, approvalId: ap.id, risk: ap.risk, startedAt, finishedAt: now() });
        continue;
      }
      const msg = classifyError(e).message;
      done("error", `The tool failed: ${msg}`, msg);
      continue;
    }

    const ch = (result.data as { change?: Change } | undefined)?.change;
    if (ch) {
      if (!result.ok) { done("error", result.text, result.error?.message); continue; }
      if (mode === "auto") {
        try {
          await host.apply(ch);
        } catch (e) {
          const ap = approvalOf(e);
          if (ap) {
            // The folder's profile wants the user to approve this change (for example a delete under Balanced).
            proposed = true;
            execs.push({ id: makeId(), tool: action.tool, input: { path: ch.path }, status: "proposed", output: `${result.text} Waiting for the user's approval: ${ap.label.toLowerCase()}.`, approvalId: ap.id, risk: ap.risk, change: ch, startedAt, finishedAt: now() });
          } else done("error", `Not applied: ${(e as Error).message}`, (e as Error).message);
          continue;
        }
        byPath.set(ch.path, ch);
        if (!c.origin.has(ch.path)) c.origin.set(ch.path, ch.before ?? null);
        host.update((w) => ({ ...w, decisions: { ...w.decisions, [`${index}:${ch.path}`]: "accepted" } }));
        c.changed.add(ch.path);
        done("applied", result.text);
      } else {
        byPath.set(ch.path, ch);
        pending.set(ch.path, ch);
        proposed = true;
        done("proposed", `${result.text} Waiting for the user to accept it.`);
      }
      continue;
    }

    if (tool.name === "run") {
      const data = result.data as { files: Files; git: Git } | undefined;
      if (data && mode === "auto" && host.fs.kind === "browser") {
        const before = host.get().files;
        for (const p of new Set([...Object.keys(before), ...Object.keys(data.files)])) {
          if (before[p] === data.files[p]) continue;
          c.changed.add(p);
          if (!c.origin.has(p)) c.origin.set(p, before[p] ?? null);
        }
        const touched = Object.keys({ ...before, ...data.files }).filter((p) => before[p] !== data.files[p]);
        host.update((w) => agentWrote({ ...w, files: data.files, git: data.git }, touched.map((p) => ({ path: p, content: data.files[p] ?? null })), now()));
      }
    }
    done(result.ok ? "ok" : "error", result.text, result.ok ? undefined : (result.error?.message ?? "failed"));
  }
  return { execs, changes: [...byPath.values()], proposed };
}

/** Checks DevSpace runs itself after an auto-mode turn changed files. The model's own claims never count. */
export async function verify(host: CodeHost, paths: string[], signal: AbortSignal, now: () => number, makeId: () => string): Promise<Execution[]> {
  const out: Execution[] = [];
  const add = (tool: string, input: Record<string, unknown>, ok: boolean, output: string) =>
    out.push({ id: makeId(), tool, input, status: ok ? "ok" : "error", output, error: ok ? undefined : output, startedAt: now(), finishedAt: now() });
  const norm = (p: string) => p.split("/").reduce<string[]>((acc, part) => (part === ".." ? acc.slice(0, -1) : part && part !== "." ? [...acc, part] : acc), []).join("/");

  for (const path of [...paths].sort()) {
    if (signal.aborted) break;
    const text = await host.fs.read(path).catch(() => undefined);
    if (text === undefined) continue; // deleted, or not text
    if (/\.json$/i.test(path)) {
      try { JSON.parse(text); add("check_json", { path }, true, `${path} is valid JSON.`); }
      catch (e) { add("check_json", { path }, false, `${path} is not valid JSON: ${(e as Error).message}`); }
    } else if (/\.html?$/i.test(path)) {
      const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/") + 1) : "";
      const refs = [...new Set([...text.matchAll(/\s(?:src|href)=["']([^"'#?]+)/gi)].map((m) => m[1]).filter((r) => !/^(?:[a-z]+:|\/\/|data:)/i.test(r)))].slice(0, 50);
      const broken: string[] = [];
      for (const r of refs) if (!(await host.fs.exists(norm(r.startsWith("/") ? r : dir + r)))) broken.push(r);
      add("check_links", { path }, !broken.length, broken.length ? `${path} links to missing files: ${broken.join(", ")}` : `${path}: all ${refs.length} local links exist.`);
    } else if (/\.(c?js)$/i.test(path) && !/^\s*(import|export)\s/m.test(text)) {
      const problem = await host.checkSyntax(text);
      add("check_syntax", { path }, !problem, problem ? `${path}: ${problem}` : `${path} parses.`);
    }
  }
  const shell = shellFor(host);
  if (shell && !signal.aborted) {
    const command = await testCommand(host.fs);
    if (command && (!host.commandPolicy || host.commandPolicy.decide(command, "auto").decision === "allow")) {
      const r = await codeTools({ fs: host.fs, shell }).get("run_tests")!.run({}, { signal, taskId: host.get().id });
      add("run_tests", {}, r.ok, r.text);
    }
    // Real folders: the project's own type check and lint, when code changed and the profile lets them run.
    if (paths.some((p) => CODE_FILE.test(p))) {
      for (const check of await checkCommands(host.fs)) {
        if (signal.aborted) break;
        if (host.commandPolicy && host.commandPolicy.decide(check.command, "auto").decision !== "allow") continue;
        try {
          const r = await shell(check.command, signal);
          add(check.tool, { command: check.command }, r.ok, `${r.ok ? "Passed" : "Failed"}: ${check.command}\n${r.out.split("\n").slice(-60).join("\n")}`);
        } catch (e) {
          if (signal.aborted || approvalOf(e)) continue; // held for approval: not run, so it proves nothing either way
          add(check.tool, { command: check.command }, false, `${check.command} could not run: ${(e as Error).message}`);
        }
      }
    }
  }
  return out;
}

const CODE_FILE = /\.(m?[jt]sx?|cjs|vue|svelte)$/i;

/** The project's type-check and lint commands (real folders only), from its scripts and config. */
export async function checkCommands(fs: CodeFs): Promise<{ tool: "typecheck" | "lint"; command: string }[]> {
  if (fs.kind !== "local") return [];
  let pkg: { scripts?: Record<string, unknown>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> } = {};
  try { pkg = JSON.parse((await fs.read("package.json").catch(() => undefined)) ?? "{}"); } catch { return []; }
  const s = pkg.scripts ?? {};
  const out: { tool: "typecheck" | "lint"; command: string }[] = [];
  const tc = ["typecheck", "type-check", "check-types", "tsc"].find((k) => typeof s[k] === "string");
  if (tc) out.push({ tool: "typecheck", command: `npm run ${tc}` });
  else if ("typescript" in { ...pkg.dependencies, ...pkg.devDependencies } && (await fs.exists("tsconfig.json"))) out.push({ tool: "typecheck", command: "npx tsc --noEmit" });
  if (typeof s.lint === "string") out.push({ tool: "lint", command: "npm run lint" });
  return out;
}

const UNBACKED = "You said tests or checks passed, but none have run since the user's request. Run them (run_tests, or the project's check command with run), or say plainly that they were not run.";
const CLAIM = /\b(tests?|test suite|specs?|type[- ]?checks?|tsc|lint(?:er|ing)?|build)\b[^.!?\n]{0,50}\b(pass(?:es|ed|ing)?|succeed(?:s|ed)?|green|clean|no (?:type )?errors)\b/i;
const HEDGE = /\b(not|never|unable|cannot|without|should|would|will|once|if|until|run them|haven't|didn't|couldn't|wasn't|weren't)\b|n't\b/i;

/** True when an answer states that tests, type checks, lint or a build passed (code blocks and hedged sentences aside). */
export function claimsChecks(text: string): boolean {
  return text.replace(/```[\s\S]*?```/g, "").split(/(?<=[.!?])\s+|\n/).some((s) => CLAIM.test(s) && !HEDGE.test(s));
}

/** True when a check that could back such a claim actually ran and passed. */
export function hasEvidence(execs: Execution[]): boolean {
  return execs.some((e) => e.status === "ok" && (["run_tests", "typecheck", "lint"].includes(e.tool) || (e.tool === "run" && /\b(test|tsc|lint|check|pytest|vitest|jest|mocha|build)\b/i.test(String(e.input.command ?? "")))));
}

/** Every execution since the user's latest request (including commands the user approved in between). */
function sinceRequest(msgs: CodeMsg[]): Execution[] {
  let i = msgs.length - 1;
  while (i >= 0 && !(msgs[i].role === "user" && !msgs[i].tool)) i--;
  return msgs.slice(i + 1).flatMap((m) => m.calls ?? []);
}

/** The turn's net changes, file by file, computed by DevSpace from the files themselves. */
export async function reviewDiff(fs: CodeFs, origin: Map<string, string | null>, now: () => number, makeId: () => string): Promise<Execution> {
  const lines: string[] = [];
  let net = 0;
  for (const [path, before] of [...origin.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const after = (await fs.read(path).catch(() => undefined)) ?? null;
    if (before === after) { lines.push(`${path}: unchanged in the end`); continue; }
    net++;
    if (before === null) { lines.push(`${path}: created (${after!.split("\n").length} lines)`); continue; }
    if (after === null) { lines.push(`${path}: deleted`); continue; }
    const d = diffLines(before, after);
    lines.push(`${path}: +${d.filter((l) => l.t === "+").length} −${d.filter((l) => l.t === "-").length}`);
  }
  const t = now();
  return { id: makeId(), tool: "review_diff", input: {}, status: "ok", output: `Changed ${net} file${net === 1 ? "" : "s"} in this turn:\n${lines.join("\n")}`, startedAt: t, finishedAt: t };
}

const shellFor = (host: CodeHost) => {
  const shell = host.shell;
  return shell ? (command: string, sig: AbortSignal) => shell(command, { files: host.get().files, git: host.get().git }, sig) : undefined;
};

function record(host: CodeHost, execs: Execution[], notes: string[], final = false) {
  if (!execs.length && !notes.length) return;
  // Replaces the results saved while the actions ran (same executions, now complete).
  host.update((w) => {
    const msg: CodeMsg = { role: "user", tool: true, calls: execs, final: final || undefined, content: observation(execs, notes) };
    return { ...w, msgs: w.msgs[w.msgs.length - 1]?.partial ? [...w.msgs.slice(0, -1), msg] : [...w.msgs, msg] };
  });
}

function saveInterrupted(host: CodeHost, reply: string, note: string) {
  host.update((w) => ({ ...w, msgs: [...w.msgs, { role: "assistant", content: reply, interrupted: true, note }] }));
}

function cutAtFake(reply: string): string {
  const m = /<tool_result\b|<\/tool_result>|<observation\b|^\s*(?:Command|Tool) results:/im.exec(reply);
  return m ? reply.slice(0, m.index).trimEnd() : reply;
}

/** True when the conversation stopped part-way (reload, network error, stop) and the loop can pick it up. */
export function canContinue(msgs: CodeMsg[]): boolean {
  const last = msgs[msgs.length - 1];
  if (!last) return false;
  if (last.role === "assistant") return !!last.interrupted;
  if (!last.tool) return msgs.length > 0 && !last.calls; // a prompt that never got a reply (the page closed first)
  return !last.final && !!last.calls; // tool results the model has not answered yet
}

/** What the model is told when the user presses Continue. Nothing that already ran is repeated. */
export function continuationMessage(w: Workspace): CodeMsg | null {
  const last = w.msgs[w.msgs.length - 1];
  if (last?.role === "assistant" && last.interrupted) {
    return { role: "user", tool: true, calls: [], content: "Your previous reply was interrupted and its actions were not run. Continue from where it stopped; write any cut-off file again in full." };
  }
  // Commands the user approved (with their real results) or declined.
  const reviewedCommands = last?.tool ? (last.calls ?? []).filter((c) => c.approval) : [];
  if (reviewedCommands.length && !last?.calls?.some((c) => c.status === "proposed" && !c.approval)) {
    const declined = (c: Execution) => (c.input.command !== undefined ? `The user declined to run: ${String(c.input.command)}` : `The user declined the change: ${c.tool} ${String(c.input.path ?? "")}`);
    const lines = reviewedCommands.map((c) => (c.approval === "declined" ? declined(c) : observation([c])));
    return { role: "user", tool: true, calls: [], content: `The user reviewed your requests:\n\n${lines.join("\n\n")}\n\nContinue the task.` };
  }
  // After a review: tell the model what the user decided about its proposed changes.
  const reviewed = w.msgs.flatMap((m, i) => (m.role === "assistant" && m.changes ? m.changes.map((c) => ({ path: c.path, verdict: w.decisions[`${i}:${c.path}`] })) : [])).slice(-20);
  const proposedLast = last?.tool && last.calls?.some((c) => c.status === "proposed");
  if (proposedLast && reviewed.length) {
    const said = reviewed.map((r) => `${r.path}: ${r.verdict ?? "not decided yet"}`).join("\n");
    return { role: "user", tool: true, calls: [], content: `The user reviewed your changes:\n${said}\nContinue the task with the files as they are now.` };
  }
  return null;
}
