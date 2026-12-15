// The Code agent's tools: real operations on the workspace, registered in the same provider-independent registry as Cowork's.
// Tools that change files only prepare a change; the engine decides from the permission mode whether it is applied or proposed.
import type { Change } from "../agent";
import type { ToolRegistry } from "../engine/tools";
import { READ_LINES } from "../tools/catalog";
import { ToolBox } from "../tools/registry";
import { computerImplementations, webReadImplementation } from "../tools/computer";
import type { LocalClient } from "../local/client";
import type { ExecutionRecord, Implementation } from "../tools/types";
import type { ToolResult } from "../engine/types";
import { diffLines } from "../diff";
import { cleanPath } from "../files";
import type { ShellResult } from "../shell";
import { containsRedaction } from "../secrets";
import type { CodeFs } from "./fs";
import { analyzeProject, describeProject } from "./project";

export type CodeToolHost = {
  /** The project as this reply sees it: the workspace plus changes earlier in the same reply. */
  fs: CodeFs;
  /** Runs one command line in the workspace shell; absent where no shell exists yet. */
  shell?: (command: string, signal: AbortSignal) => Promise<ShellResult>;
  /** Real Git (local folders, through the local service); absent elsewhere. */
  git?: { status: () => Promise<{ repo: boolean; branch?: string | null; files?: { path: string; index: string; worktree: string; conflicted: boolean; untracked: boolean }[] }>; show: (path: string, ref: "HEAD" | "index") => Promise<string | null> };
  grants?: string[] | null; // your choice of Code tools (Settings › Tools)
  /** The local service as the agent, for DevSpace's browser (absent or null: those tools are not offered). */
  computer?: () => LocalClient | null;
  log?: (r: ExecutionRecord) => void;
};

const REDACTED_WRITE = "This text contains a placeholder for a secret that was hidden from you. Writing it would replace the real value. Leave those lines unchanged (use edit_file on other lines), or ask the user.";

export const NO_SHELL = "Commands can't run in a folder on your computer yet: the real terminal service is not built. Ask the user to run it.";

export const MAX_FILE_BYTES = 1_000_000;
const MAX_HITS = 60;
export const TEST_FILE = /(^|\/)(tests?\/[^/]+\.m?js|[^/]+\.(test|spec)\.m?js|test\.m?js)$/;

const fail = (code: string, message: string): ToolResult => ({ ok: false, text: message, error: { code, message, recoverable: true } });
const str = (v: unknown) => (typeof v === "string" ? v : "");
const lineCount = (s: string) => (s ? s.split("\n").length : 0);

async function missing(fs: CodeFs, path: string): Promise<ToolResult> {
  const name = path.split("/").pop() ?? path;
  const all = await fs.list("").catch(() => ({ paths: [] }));
  const similar = all.paths.map((p) => p.path).filter((p) => p.endsWith(name) || p.includes(name.replace(/\.\w+$/, ""))).slice(0, 5);
  return fail("not_found", `${path} does not exist.${similar.length ? ` Did you mean: ${similar.join(", ")}?` : " Use list_files to see the project."}`);
}

/** Reads through the project view; refusals (binary, private, too large) become tool errors, not crashes. */
async function load(fs: CodeFs, path: string): Promise<{ text?: string; error?: ToolResult }> {
  try {
    return { text: await fs.read(path) };
  } catch (e) {
    return { error: fail("unreadable", (e as Error).message) };
  }
}

const change = (c: Change, text: string): ToolResult => ({ ok: true, text, data: { change: c } });

export function codeTools(host: CodeToolHost): ToolRegistry {
  const computer = host.computer;
  const extra = computer ? { ...computerImplementations(computer), web_read: webReadImplementation() } : {};
  return new ToolBox({ mode: "code", implementations: { ...codeImplementations(host), ...extra }, grants: host.grants, log: host.log }).registry();
}

/** How each Code tool runs here. Their definitions (description, input schema, risk, timeout) are in lib/tools/catalog.ts. */
export function codeImplementations(host: CodeToolHost): Record<string, Implementation> {
  return {
    list_files: {
      unavailable: () => null,
      async run(args) {
        const dir = str(args.dir).replace(/^\.?\/*|\/+$/g, "");
        const { paths, truncated } = await host.fs.list(dir);
        if (!paths.length) return { ok: true, text: dir ? `No files under ${dir}.` : "The project is empty." };
        const size = (n: number) => (n < 1000 ? `${n} B` : `${(n / 1000).toFixed(1)} KB`);
        return { ok: true, text: paths.map((p) => `${p.path}  (${size(p.size)})`).join("\n") + (truncated ? "\n(list cut short; pass dir to see one folder)" : ""), data: paths.length };
      },
    },
    read_file: {
      unavailable: () => null,
      async run(args) {
        const path = cleanPath(str(args.path));
        if (!path) return fail("bad_path", `Invalid path "${str(args.path)}".`);
        const { text, error } = await load(host.fs, path);
        if (error) return error;
        if (text === undefined) return missing(host.fs, path);
        const lines = text.split("\n");
        const start = Math.max(1, Math.floor(Number(args.start ?? 1)));
        const end = Math.min(lines.length, Math.floor(Number(args.end ?? start + READ_LINES - 1)), start + READ_LINES - 1);
        if (start > lines.length) return fail("range", `${path} has only ${lines.length} lines.`);
        const body = lines.slice(start - 1, end).map((l, i) => `${String(start + i).padStart(4)}  ${l}`).join("\n");
        const more = end < lines.length ? `\n(lines ${end + 1}-${lines.length} not shown; read again with start=${end + 1})` : "";
        return { ok: true, text: `${path} (${lines.length} lines)\n${body}${more}` };
      },
    },
    search: {
      unavailable: () => null,
      async run(args) {
        const scope = str(args.path).replace(/^\.?\/*|\/+$/g, "");
        const { hits, truncated } = await host.fs.search(str(args.pattern), scope);
        const shown = hits.slice(0, MAX_HITS);
        return { ok: true, text: shown.length ? shown.join("\n") + (truncated || hits.length > MAX_HITS ? `\n(stopped at ${shown.length} matches)` : "") : "No matches.", data: shown.length };
      },
    },
    write_file: {
      unavailable: () => null,
      async run(args) {
        const path = cleanPath(str(args.path));
        if (!path) return fail("bad_path", `Invalid path "${str(args.path)}". Use a relative path such as src/app.js.`);
        const content = str(args.content);
        if (containsRedaction(content)) return fail("redacted", REDACTED_WRITE);
        if (content.length > MAX_FILE_BYTES) return fail("too_large", `${path} is larger than 1 MB.`);
        const { text: before, error } = await load(host.fs, path);
        if (error) return error;
        return change({ path, content, done: true, before: before ?? null }, `${before === undefined ? "Created" : "Rewrote"} ${path} (${lineCount(content)} lines).`);
      },
    },
    edit_file: {
      unavailable: () => null,
      async run(args) {
        const path = cleanPath(str(args.path));
        if (!path) return fail("bad_path", `Invalid path "${str(args.path)}".`);
        const { text: before, error } = await load(host.fs, path);
        if (error) return error;
        if (before === undefined) return missing(host.fs, path);
        const old = str(args.old);
        const count = before.split(old).length - 1;
        if (!count) return fail("no_match", `The old text was not found in ${path}. Read the file again and copy the text exactly, including spaces.`);
        if (count > 1) return fail("ambiguous", `The old text appears ${count} times in ${path}. Include more surrounding lines so it is unique.`);
        if (containsRedaction(str(args.new))) return fail("redacted", REDACTED_WRITE);
        const content = before.replace(old, () => str(args.new));
        return change({ path, content, done: true, before }, `Edited ${path}: replaced ${lineCount(old)} line(s) with ${lineCount(str(args.new))}.`);
      },
    },
    delete_file: {
      unavailable: () => null,
      async run(args) {
        const path = cleanPath(str(args.path));
        if (!path) return fail("bad_path", `Invalid path "${str(args.path)}".`);
        const { text: before, error } = await load(host.fs, path);
        if (error) return error;
        if (before === undefined) return missing(host.fs, path);
        return change({ path, content: null, done: true, before }, `Deleted ${path}.`);
      },
    },
    run: {
      unavailable: () => (host.shell ? null : NO_SHELL),
      async run(args, { signal }) {
        if (!host.shell) return fail("unavailable", NO_SHELL);
        const r = await host.shell(str(args.command), signal);
        return { ok: r.ok, text: r.out || "(no output)", data: { files: r.files, git: r.git }, error: r.ok ? undefined : { code: "exit", message: "The command failed.", recoverable: true } };
      },
    },
    run_tests: {
      unavailable: () => (host.shell ? null : NO_SHELL),
      async run(args, { signal }) {
        if (!host.shell) return fail("unavailable", NO_SHELL);
        if (host.fs.kind === "local" && !args.file) {
          const command = await testCommand(host.fs);
          if (!command) return fail("no_tests", "No tests found: no test script in package.json, no pytest files and no test.js files.");
          const r = await host.shell(command, signal);
          const summary = r.ok ? `Tests passed (${command}).` : `Tests failed (${command}).`;
          return { ok: r.ok, text: `${summary}\n\n${r.out.split("\n").slice(-80).join("\n")}`, error: r.ok ? undefined : { code: "tests_failed", message: summary, recoverable: true } };
        }
        const one = cleanPath(str(args.file));
        if (args.file && (!one || !(await host.fs.exists(one)))) return missing(host.fs, str(args.file));
        const targets = one ? [one] : (await host.fs.list("")).paths.map((p) => p.path).filter((p) => TEST_FILE.test(p)).sort();
        if (!targets.length) return fail("no_tests", "No test files found. Add one (for example test.js using assert) and run it.");
        const lines: string[] = [];
        let failed = 0;
        for (const f of targets) {
          const r = await host.shell(`node ${f}`, signal);
          if (!r.ok) failed++;
          lines.push(`${r.ok ? "PASS" : "FAIL"} ${f}${r.out && r.out !== "(no output)" ? `\n${r.out.split("\n").slice(-30).join("\n")}` : ""}`);
        }
        const summary = `${targets.length - failed} of ${targets.length} test file${targets.length === 1 ? "" : "s"} passed.`;
        return { ok: failed === 0, text: `${summary}\n\n${lines.join("\n\n")}`, data: { passed: targets.length - failed, failed }, error: failed ? { code: "tests_failed", message: summary, recoverable: true } : undefined };
      },
    },
    git_status: {
      unavailable: () => (host.git ? null : "Git tools need a folder on your computer (through the local service)."),
      async run() {
        const st = await host.git!.status();
        if (!st.repo) return { ok: true, text: "This folder is not a Git repository.", data: { repo: false } };
        const files = st.files ?? [];
        const lines = files.slice(0, 200).map((f) => `${f.conflicted ? "CONFLICT" : f.untracked ? "untracked" : `${f.index}${f.worktree}`.replace(/\./g, " ").trim()}  ${f.path}`);
        return { ok: true, text: `Branch: ${st.branch ?? "(detached)"}\n${lines.length ? lines.join("\n") : "No changes."}${files.length > 200 ? `\n(${files.length - 200} more)` : ""}`, data: { repo: true, branch: st.branch ?? "", changed: files.length } };
      },
    },
    git_diff: {
      unavailable: () => (host.git ? null : "Git tools need a folder on your computer (through the local service)."),
      async run(args) {
        const path = cleanPath(str(args.path));
        if (!path) return fail("bad_path", `Invalid path "${str(args.path)}".`);
        const before = (await host.git!.show(path, args.staged === true ? "HEAD" : "index")) ?? (args.staged === true ? null : await host.git!.show(path, "HEAD"));
        const after = args.staged === true ? await host.git!.show(path, "index") : await load(host.fs, path).then((r) => r.text ?? null);
        if (before === null && after === null) return fail("not_found", `${path} is not in Git and does not exist.`);
        const lines = diffLines(before ?? "", after ?? "").filter((l) => l.t !== " ");
        if (!lines.length) return { ok: true, text: `No ${args.staged === true ? "staged " : ""}changes in ${path}.` };
        return { ok: true, text: `${before === null ? "New file" : after === null ? "Deleted" : "Changed"}: ${path}\n${lines.slice(0, 400).map((l) => `${l.t}${l.text}`).join("\n")}${lines.length > 400 ? `\n(${lines.length - 400} more changed lines)` : ""}` };
      },
    },
    project_overview: {
      async run() {
        const facts = await analyzeProject(host.fs);
        return { ok: true, text: describeProject(facts), data: { files: facts.files, framework: facts.framework, packageManager: facts.packageManager } };
      },
    },
  };
}


/** The command that runs a real project's tests, or null when there are none. */
export async function testCommand(fs: CodeFs): Promise<string | null> {
  const pkg = await fs.read("package.json").catch(() => undefined);
  if (pkg) {
    try {
      const test = (JSON.parse(pkg) as { scripts?: Record<string, unknown> }).scripts?.test;
      if (typeof test === "string" && !/no test specified/.test(test)) return "npm test";
    } catch {
      /* not valid JSON: fall through */
    }
  }
  const { paths } = await fs.list("");
  if (paths.some((p) => /(^|\/)(test_[^/]*|[^/]*_test)\.py$/.test(p.path))) return "python3 -m pytest -q";
  const node = paths.map((p) => p.path).filter((p) => TEST_FILE.test(p)).sort();
  return node.length ? node.map((f) => `node ${f}`).join(" && ") : null;
}
