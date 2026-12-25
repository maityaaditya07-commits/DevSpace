import { cleanPath, type Files } from "./files";
import { POWER_PROMPT, type Power } from "./models";
import { todayLine } from "./today";

// content === null means delete. before: the file as the agent saw it (null: did not exist), used for review and safe apply.
export type Change = { path: string; content: string | null; done: boolean; before?: string | null };
export type Todo = { text: string; done: boolean };
export type Parsed = {
  prose: string;
  changes: Change[]; // whole-file changes written with <file>/<delete>, for display (edit_file results are stored on the message)
  runs: string[];
  todos: Todo[] | null;
  actions: Action[]; // every tool request, in order
  incomplete: string[]; // blocks the reply opened but never closed (cut off)
  fabricated: boolean; // the reply contained its own "tool results"; everything from there on was dropped
};

export const PERMISSION_MODES = [
  { id: "ask", label: "Ask before edits", hint: "Review each change before it is applied" },
  { id: "plan", label: "Plan mode", hint: "Explore and propose a plan, change nothing" },
  { id: "auto", label: "Auto-apply edits", hint: "Apply changes right away (you can rewind)" },
] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number]["id"];

export const COMMANDS = [
  { name: "/plan", hint: "Switch to plan mode", args: false },
  { name: "/ide", hint: "Toggle the full IDE", args: false },
  { name: "/review", hint: "Review the code for bugs, security and quality", args: false },
  { name: "/debug", hint: "Find and fix a problem: /debug <what is wrong>", args: true },
  { name: "/test", hint: "Write tests for the project", args: false },
  { name: "/init", hint: "Create a DEV.md with project instructions", args: false },
  { name: "/instructions", hint: "Your instructions for the agent in this project: /instructions <text> (empty shows them)", args: true },
  { name: "/exclude", hint: "Keep paths from the agent: /exclude <pattern>, /exclude -<pattern> to remove, empty lists", args: true },
  { name: "/compact", hint: "Summarise the conversation to save context", args: false },
  { name: "/rewind", hint: "Undo the last turn (code and conversation)", args: false },
  { name: "/diff", hint: "Show pending changes", args: false },
  { name: "/code", hint: "Show the editor", args: false },
  { name: "/preview", hint: "Show the live preview", args: false },
  { name: "/open", hint: "Open a file: /open <path>", args: true },
  { name: "/clear", hint: "Clear the conversation (keeps your files)", args: false },
  { name: "/help", hint: "List commands", args: false },
] as const;

// Open models are unreliable at native tool calling, so the agent speaks a plain-text
// block protocol that any model can follow and the app parses.
const BASE = `You are DevSpace Code, a coding agent in a browser workspace of static web files (HTML, CSS, JavaScript). Work in a loop: understand the request, inspect the relevant files, plan, make changes, run and test them, read the results, fix what fails, and only then give your final answer.

Output format (use exactly these tags):
<file path="index.html">
...the COMPLETE new contents of the file...
</file>
<delete path="old.js" />
<run>ls</run>            runs a command in the workspace shell
<tool_call name="read_file">{"path": "src/app.js"}</tool_call>
<todos>
- [x] finished step
- [ ] next step
</todos>

Tools for <tool_call> (arguments are a JSON object):
- list_files(dir?): the project's files with line counts
- read_file(path, start?, end?): a file with line numbers
- search(pattern, path?): matching lines as file:line
- edit_file(path, old, new): replace one exact snippet that appears once (copy it from read_file, without line numbers). Prefer this over rewriting a large file.
- run_tests(file?): runs test.js, *.test.js and tests/*.js with node and reports PASS or FAIL per file

How results work:
- After your tags, stop. DevSpace runs them in order and replies with <tool_result id=".." tool=".." status="..."> blocks. Statuses: ok, error, applied (change made), proposed (waiting for the user), blocked, skipped.
- Never write <tool_result> yourself and never say a command or test passed before you have seen its result. Imagined results are removed.
- When a result says error or FAIL, read it, fix the cause and try again.
- When the work is done, answer in plain text without tags. In auto mode DevSpace then checks your changes (JSON, links, syntax, tests) and sends back any problems.

Rules:
- Start with 1-3 plain sentences on what you will do. File contents go only inside <file> blocks, never in markdown fences.
- Write whole files, never partial snippets. Use relative paths (index.html, style.css, src/app.js), no leading slash.
- For anything with 3 or more steps, include a <todos> list and update it as you go.
- The live preview runs index.html. Link files with <link rel="stylesheet" href="style.css"> and <script src="script.js"></script>. Use plain scripts, not ES module imports between files. CDN libraries over https are fine.
- The shell supports: ls, cat, grep, find, tree, head, tail, wc, node <file> (runs JavaScript and TypeScript), python <file.py> (runs Python, with common packages such as numpy and pandas), git. There is no npm or pip, and programs run there can't ask for input. The user can also run these and other languages (C, C++, Java, Go and more) with the Run button. Use <run> to check your work, for example node test.js.
- Use <run> to read and test, not to change files: commands that write, move or delete files (rm, mv, cp, touch, >, git add, git commit) may be refused. Change files with <file> and <delete> blocks.
- Your file changes may need the user's approval before they apply (status proposed). Do not assume they are applied until a result says applied or the user confirms it.
- Tests are plain scripts: const assert = require("assert"); assert.strictEqual(add(1, 2), 3). A test fails when it throws or sets process.exitCode.
- Keep code clean and minimal. If the user is not asking for changes, answer in plain text without tags.`;

const PLAN = `PLAN MODE is on. Do not output <file>, <delete>, edit_file or commands that change anything; they are blocked. You may use list_files, read_file, search and read-only commands to explore. Then answer with a short numbered plan: what you will change, in which files, and any risks. End by asking the user to approve the plan.`;

// project: a ready-made overview (used for real folders instead of inlining files). folder: the real folder's name.
// brief: what DevSpace found about the project and this task. inspected: which files the agent has read. exclude: paths kept from the agent.
type Options = { mode: PermissionMode; power: Power; instructions?: string; instructionFile?: string; files: Files; focus?: string | null; project?: string; folder?: string; brief?: string; inspected?: string; exclude?: (path: string) => boolean };

const LOCAL = (name: string) => `This session is the real folder "${name}" on the user's computer. Your changes are written to disk (in ask mode, after the user accepts them). Commands run in a real terminal in this folder: non-interactive (no input), with a time limit, so never start servers or watchers. Some commands wait for the user's approval (installs, deletes, network, publishing) and some are refused (administrator rights, printing secrets); read each result's status. Credential files (.env, keys) are refused to you.`;

export function codeSystem({ mode, power, instructions, instructionFile: from, files, focus, project, folder, brief, inspected, exclude }: Options): string {
  // A real folder can hold any language, so the browser workspace's own description must not contradict that.
  const base = folder ? BASE.replace(" in a browser workspace of static web files (HTML, CSS, JavaScript)", " working in a real project folder on the user's computer") : BASE;
  const parts = [base, todayLine(), mode === "plan" ? PLAN : "", POWER_PROMPT[power], folder ? LOCAL(folder) : ""];
  if (instructions) parts.push(`Project instructions (from ${from ?? "the project's instruction file"}):\n${instructions}`);
  if (brief) parts.push(brief);
  if (focus) parts.push(`The user is focused on ${focus}.`);
  parts.push(project ?? projectContext(exclude ? Object.fromEntries(Object.entries(files).filter(([p]) => !exclude(p))) : files));
  if (inspected) parts.push(inspected);
  return parts.filter(Boolean).join("\n\n");
}

/** Current project contents, included in every request. */
export function projectContext(files: Files): string {
  const entries = Object.entries(files);
  if (!entries.length) return "The project is currently empty.";
  let budget = 40_000;
  let out = "Current project files (the source of truth):\n";
  for (const [path, content] of entries) {
    const block = `<file path="${path}">\n${content}\n</file>\n`;
    if (block.length > budget || content.length > 12_000) {
      out += `<file path="${path}">(not included: ${content.split("\n").length} lines. Use read_file to read it.)</file>\n`;
      continue;
    }
    budget -= block.length;
    out += block;
  }
  return out;
}

export const instructionFile = (files: Files) => files["DEV.md"] ?? files["AGENTS.md"] ?? files["CLAUDE.md"]; // same order as real folders

function stripFence(text: string): string {
  let out = text.replace(/^\r?\n/, "");
  const fence = /^```[\w-]*\r?\n/.exec(out);
  if (fence) out = out.slice(fence[0].length).replace(/\r?\n?```\s*$/, "");
  return out.replace(/\r?\n$/, "");
}

/** One thing the model asked for, in the order it appeared. Legacy tags map onto the same tools. */
export type Action = { tool: string; args: Record<string, unknown>; error?: string };

const EDIT_FORM = 'Write <tool_call name="edit_file">{"path": "a.js", "old": "exact text", "new": "new text"}</tool_call>, or the whole file in <file path="a.js">...</file>.';

// Only DevSpace writes tool results. A reply that contains one is imagining the outcome of its own calls.
const FAKE_RESULT = /<tool_result\b|<\/tool_result>|<observation\b|^\s*(?:Command|Tool) results:/im;

/** Splits a reply into prose, file changes, commands, todos and tool calls. Safe on a half-streamed reply. */
export function parseReply(text: string): Parsed {
  const fake = FAKE_RESULT.exec(text);
  if (fake) text = text.slice(0, fake.index);
  const tag = /<file\s+path=["']?([^"'<>\n]+)["']?\s*>|<delete\s+path=["']([^"']+)["']\s*\/?>|<run>|<todos>|<tool_call\s+name=["']([\w-]+)["']\s*>|<(edit_file|write_file|read_file)\s+path=["']([^"'<>\n]+)["']([^<>\n]*)>/g;
  const byPath = new Map<string, Change>();
  const runs: string[] = [];
  const actions: Action[] = [];
  const incomplete: string[] = [];
  let todos: Todo[] | null = null;
  let prose = "";
  let pos = 0;

  for (let m = tag.exec(text); m; m = tag.exec(text)) {
    prose += text.slice(pos, m.index);
    pos = tag.lastIndex;

    if (m[2] !== undefined) {
      const path = cleanPath(m[2]);
      if (path) {
        byPath.set(path, { path, content: null, done: true });
        actions.push({ tool: "delete_file", args: { path } });
      } else actions.push({ tool: "delete_file", args: { path: m[2] }, error: `Invalid path "${m[2]}".` });
    } else if (m[3] !== undefined) {
      const end = text.indexOf("</tool_call>", pos);
      if (end === -1) {
        incomplete.push(`tool call ${m[3]}`);
        pos = text.length;
      } else {
        actions.push(callAction(m[3], text.slice(pos, end)));
        pos = end + "</tool_call>".length;
      }
    } else if (m[4] !== undefined) {
      // A tool's name used as its own tag: do what is clear, and say what is wrong otherwise. Never drop it silently.
      const [, , , , tool, path, rest] = m;
      const close = `</${tool}>`;
      const safe = cleanPath(path);
      const selfClosing = rest.trimEnd().endsWith("/");
      const end = selfClosing ? pos : text.indexOf(close, pos);
      if (tool === "read_file") actions.push({ tool, args: { path } });
      else if (end === -1) incomplete.push(`${tool} ${path}`);
      else if (tool === "write_file" && !selfClosing && safe) {
        const file = { path: safe, content: stripFence(text.slice(pos, end)) };
        byPath.set(file.path, { ...file, done: true });
        actions.push({ tool, args: file });
      } else if (tool === "edit_file" && !selfClosing) {
        // Many open models write the old text in one block and the new text in the next. The tool still checks that the old text appears exactly once.
        const next = new RegExp(`^\\s*<edit_file\\s+path=["']${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']\\s*>`).exec(text.slice(end + close.length));
        const from = next ? end + close.length + next[0].length : -1;
        const to = next ? text.indexOf(close, from) : -1;
        if (next && to === -1) {
          incomplete.push(`${tool} ${path}`);
          pos = tag.lastIndex = text.length;
          continue;
        }
        if (next) {
          actions.push({ tool, args: { path, old: stripFence(text.slice(pos, end)), new: stripFence(text.slice(from, to)) } });
          pos = tag.lastIndex = to + close.length;
          continue;
        }
        actions.push({ tool, args: { path }, error: `Nothing was changed: the text to replace is missing. ${EDIT_FORM}` });
      } else actions.push({ tool, args: { path }, error: `Nothing was changed: <${tool}> is not a tag. ${EDIT_FORM}` });
      const isOpen = tool !== "read_file" || (end !== -1 && !text.slice(pos, end).trim());
      pos = selfClosing ? pos : end === -1 ? (tool === "read_file" ? pos : text.length) : isOpen ? end + close.length : pos;
    } else if (m[0] === "<run>" || m[0] === "<todos>") {
      const closing = m[0] === "<run>" ? "</run>" : "</todos>";
      const end = text.indexOf(closing, pos);
      const body = text.slice(pos, end === -1 ? undefined : end);
      if (end !== -1) {
        if (m[0] === "<run>") {
          const command = stripFence(body).trim();
          runs.push(command);
          actions.push({ tool: "run", args: { command } });
        } else todos = [...body.matchAll(/^\s*[-*]\s*\[([ xX])\]\s*(.+)$/gm)].map((t) => ({ done: t[1] !== " ", text: t[2].trim() }));
      } else if (m[0] === "<run>") incomplete.push("run command");
      pos = end === -1 ? text.length : end + closing.length;
    } else {
      const path = cleanPath(m[1]);
      const end = text.indexOf("</file>", pos);
      let body = text.slice(pos, end === -1 ? undefined : end);
      if (end === -1) body = body.replace(/<\/?(?:f(?:i(?:l(?:e)?)?)?)?$/, ""); // half-typed closing tag
      if (path) {
        byPath.set(path, { path, content: stripFence(body), done: end !== -1 });
        if (end !== -1) actions.push({ tool: "write_file", args: { path, content: stripFence(body) } });
        else incomplete.push(`file ${path}`);
      } else actions.push({ tool: "write_file", args: { path: m[1] }, error: `Invalid path "${m[1]}". Use a relative path such as src/app.js.` });
      pos = end === -1 ? text.length : end + "</file>".length;
    }
    tag.lastIndex = pos;
  }

  prose += text.slice(pos);
  // A closing tag with no opening one (models sometimes close a file twice) is protocol noise, not prose.
  prose = prose.replace(/<\/(?:file|run|todos|tool_calls?|read_file)>/g, "").replace(/\n{3,}/g, "\n\n");
  return { prose: prose.trim(), changes: [...byPath.values()], runs, todos, actions, incomplete, fabricated: !!fake };
}

function callAction(tool: string, raw: string): Action {
  const body = raw.trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
  if (!body) return { tool, args: {} };
  try {
    const args: unknown = JSON.parse(body);
    if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("not an object");
    return { tool, args: args as Record<string, unknown> };
  } catch {
    return { tool, args: {}, error: 'The arguments are not valid JSON. Write a JSON object, for example {"path": "index.html"}.' };
  }
}
