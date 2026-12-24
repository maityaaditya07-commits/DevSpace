// The work report: what one request changed and which checks DevSpace itself ran, in plain Markdown to paste into a pull
// request or a message. It only repeats recorded results, and says what was not checked.
import type { CodeMsg } from "../workspace";

export function workReport(msgs: CodeMsg[], end: number): string {
  let start = end;
  while (start > 0 && !(msgs[start].role === "user" && !msgs[start].tool)) start--;
  const turn = msgs.slice(start, end + 1);
  const calls = turn.flatMap((m) => m.calls ?? []);
  const did = (status: string[], tools: RegExp) => calls.filter((c) => status.includes(c.status) && tools.test(c.tool));
  const changed = new Map<string, string>();
  for (const c of did(["ok", "applied"], /^(write_file|edit_file|delete_file)$/)) changed.set(String(c.input.path ?? ""), c.tool === "delete_file" ? "deleted" : changed.get(String(c.input.path ?? "")) ?? (c.tool === "write_file" ? "written" : "edited"));
  for (const m of turn) for (const x of m.changes ?? []) if (!changed.has(x.path)) changed.set(x.path, "proposed, not confirmed as applied");
  // The closing checks count; earlier ones were followed by more work.
  const last = turn.findLast((m) => m.final)?.calls ?? [];
  const ran = did(["ok", "error"], /^run$/).slice(-8);
  const name = (c: (typeof calls)[number]) => (c.tool === "run_tests" ? "Tests" : c.tool === "run" ? `\`${String(c.input.command ?? "")}\`` : `${c.tool.replace(/^check_/, "").replace(/_/g, " ")} of \`${String(c.input.path ?? "")}\``);
  const line = (c: (typeof calls)[number]) => `- ${c.status === "ok" || c.status === "applied" ? "Passed" : c.status === "error" ? "**Failed**" : "Not run"}: ${name(c)}${c.status === "error" ? ` (${c.output.split("\n").find((l) => l.trim())?.trim().slice(0, 160) ?? "no details"})` : ""}`;
  const testsRan = [...last, ...calls].some((c) => (c.tool === "run_tests" || (c.tool === "run" && /\btest\b/.test(String(c.input.command ?? "")))) && (c.status === "ok" || c.status === "error"));
  return [
    "## Work report", "", `**Request:** ${msgs[start].content.replace(/\s+/g, " ").slice(0, 300)}`, "",
    `### Files changed (${changed.size})`, ...(changed.size ? [...changed].map(([p, how]) => `- \`${p}\` (${how})`) : ["- None"]), "",
    "### Checks DevSpace ran", ...(last.length ? last.map(line) : ["- None"]), "",
    ...(ran.length ? ["### Commands", ...ran.map(line), ""] : []),
    ...(testsRan ? [] : ["No automated tests were run for this request, so its behaviour is not proven. Try it before relying on it.", ""]),
  ].join("\n");
}
