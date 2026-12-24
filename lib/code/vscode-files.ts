// The files VS Code keeps in a project: .vscode/settings.json, .vscode/tasks.json and *.code-workspace.
import { cleanSettings, type EditorSettings } from "./editor-settings";
import { parseJsonc } from "./jsonc";
import { expandVars, type VarContext } from "./launch";

const object = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

// ---------------------------------------------------------------- settings.json

export type ProjectSettings = { editor: Partial<EditorSettings>; hide: string[]; skipSearch: string[]; autoSave?: boolean };
export const NO_PROJECT_SETTINGS: ProjectSettings = { editor: {}, hide: [], skipSearch: [] };

/** The settings DevSpace also has, from a VS Code settings file. The rest is left alone. */
export function readSettings(text: string): ProjectSettings {
  const s = object(parseJsonc(text));
  const raw: Record<string, unknown> = {};
  const take = (key: keyof EditorSettings, value: unknown) => { if (value !== undefined) raw[key] = value; };
  const on = (v: unknown) => (typeof v === "boolean" ? v : undefined);
  take("fontFamily", typeof s["editor.fontFamily"] === "string" ? s["editor.fontFamily"] : undefined);
  take("fontSize", s["editor.fontSize"]);
  const size = Number(s["editor.fontSize"]) || 13.5;
  const height = Number(s["editor.lineHeight"]);
  take("lineHeight", height > 0 ? (height < 8 ? height : height / size) : undefined); // VS Code: small numbers multiply, large ones are pixels
  take("tabSize", [2, 4, 8].includes(Number(s["editor.tabSize"])) ? Number(s["editor.tabSize"]) : undefined);
  take("wordWrap", typeof s["editor.wordWrap"] === "string" ? s["editor.wordWrap"] !== "off" : undefined);
  take("whitespace", typeof s["editor.renderWhitespace"] === "string" ? /^(all|boundary)$/.test(s["editor.renderWhitespace"]) : undefined);
  take("lineNumbers", typeof s["editor.lineNumbers"] === "string" ? s["editor.lineNumbers"] !== "off" : undefined);
  take("stickyScroll", on(s["editor.stickyScroll.enabled"]));
  take("bracketColors", on(s["editor.bracketPairColorization.enabled"]));
  take("indentGuides", on(s["editor.guides.indentation"]));
  take("formatOnSave", on(s["editor.formatOnSave"]));
  take("trimOnSave", on(s["files.trimTrailingWhitespace"]));
  take("finalNewline", on(s["files.insertFinalNewline"]));
  const clean = cleanSettings(raw);
  const globs = (v: unknown) => Object.entries(object(v)).flatMap(([glob, use]) => (use === true ? [glob] : []));
  const hide = globs(s["files.exclude"]);
  return {
    editor: Object.fromEntries(Object.keys(raw).map((k) => [k, clean[k as keyof EditorSettings]])),
    hide,
    skipSearch: [...hide, ...globs(s["search.exclude"])],
    autoSave: typeof s["files.autoSave"] === "string" ? s["files.autoSave"] !== "off" : undefined,
  };
}

// ---------------------------------------------------------------- tasks.json

export type Input = { id: string; type: "promptString" | "pickString"; description: string; default?: string; options: string[] };
export type VsTask = { name: string; group: "build" | "test" | null; main: boolean; problem?: string; raw: Record<string, unknown> };
export type TaskFile = { tasks: VsTask[]; inputs: Input[] };

const nameOf = (t: Record<string, unknown>) => (typeof t.label === "string" ? t.label : typeof t.taskName === "string" ? t.taskName : t.type === "npm" && typeof t.script === "string" ? `npm: ${t.script}` : null);

export function readTasks(text: string, os: "osx" | "linux" | "windows"): TaskFile {
  const file = object(parseJsonc(text));
  const tasks = (Array.isArray(file.tasks) ? file.tasks : []).flatMap((x: unknown): VsTask[] => {
    const t = object(x);
    const name = nameOf(t);
    if (!name) return [];
    const raw: Record<string, unknown> = { ...t, ...object(t[os]), options: { ...object(file.options), ...object(t.options), ...object(object(t[os]).options) } };
    const group = typeof t.group === "string" ? t.group : object(t.group).kind;
    const type = String(raw.type ?? "shell");
    const problem = !/^(shell|process|npm)$/.test(type) ? `Tasks of type "${type}" come from a VS Code extension.` : type !== "npm" && !raw.command && !raw.dependsOn ? "It has no command." : undefined;
    return [{ name, group: group === "build" || group === "test" ? group : null, main: object(t.group).isDefault === true, problem, raw }];
  });
  const inputs = (Array.isArray(file.inputs) ? file.inputs : []).flatMap((x: unknown): Input[] => {
    const i = object(x);
    if (typeof i.id !== "string" || (i.type !== "promptString" && i.type !== "pickString")) return [];
    const options = (Array.isArray(i.options) ? i.options : []).map((o: unknown) => (typeof o === "string" ? o : String(object(o).value ?? "")));
    return [{ id: i.id, type: i.type, description: typeof i.description === "string" ? i.description : i.id, default: typeof i.default === "string" ? i.default : undefined, options }];
  });
  return { tasks, inputs };
}

export const quoteArg = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/**
 * A task as one line for the terminal, after the tasks it depends on. `ask` gets the value of an ${input:...}, or null
 * when you cancel. Throws, saying why, when it can't run; returns null after a cancel.
 */
export function taskCommand(file: TaskFile, name: string, ctx: VarContext, ask: (i: Input) => string | null): string | null {
  const answers = new Map<string, string>();
  let cancelled = false;
  const fill = (v: unknown, task: string): string => {
    const text = String(v).replace(/\$\{input:([^}]+)\}/g, (all, id: string) => {
      const input = file.inputs.find((i) => i.id === id);
      if (!input || cancelled) return all;
      if (!answers.has(id)) {
        const got = ask(input);
        if (got === null) { cancelled = true; return ""; }
        answers.set(id, got);
      }
      return answers.get(id)!;
    });
    const r = expandVars(text, ctx);
    if (r.missing.length && !cancelled) throw new Error(`"${task}" uses ${r.missing[0]}, which has no value here.`);
    return r.text;
  };
  const line = (task: string, above: string[]): string => {
    if (above.includes(task)) throw new Error(`The tasks ${[...above, task].join(" → ")} wait for each other.`);
    const t = file.tasks.find((x) => x.name === task);
    if (!t) throw new Error(`There is no task called "${task}".`);
    if (t.problem) throw new Error(`"${task}": ${t.problem}`);
    const needs = (Array.isArray(t.raw.dependsOn) ? t.raw.dependsOn : t.raw.dependsOn ? [t.raw.dependsOn] : []).map(String);
    const first = needs.map((n) => {
      if (file.tasks.find((x) => x.name === n)?.raw.isBackground === true) throw new Error(`"${task}" needs "${n}", which keeps running. Start that one yourself first.`);
      return line(n, [...above, task]);
    });
    const { raw } = t;
    const options = object(raw.options);
    let own = "";
    if (raw.type === "npm") own = `npm run ${quoteArg(String(raw.script))}`;
    else if (raw.command) {
      const command = fill(typeof raw.command === "string" ? raw.command : (object(raw.command).value ?? ""), task);
      const args = (Array.isArray(raw.args) ? raw.args : []).map((a: unknown) => quoteArg(fill(typeof a === "string" ? a : (object(a).value ?? ""), task)));
      // A shell command is a line of its own; a process is one program, whatever its name looks like.
      own = [raw.type === "process" ? quoteArg(command) : command, ...args].join(" ");
    }
    if (own) {
      const env = Object.entries(object(options.env)).filter(([k]) => /^\w+$/.test(k)).map(([k, v]) => `export ${k}=${quoteArg(fill(v, task))}`);
      const cwd = typeof options.cwd === "string" ? [`cd ${quoteArg(fill(options.cwd, task))}`] : typeof raw.path === "string" && raw.path ? [`cd ${quoteArg(fill(raw.path, task))}`] : [];
      if (env.length || cwd.length) own = `(${[...cwd, ...env, own].join(" && ")})`; // in brackets: the terminal stays where it is
    }
    return [...first, own].filter(Boolean).join(" && ");
  };
  const out = line(name, []);
  return cancelled ? null : out;
}

/** The task for "Run Build Task": the default one, or the only one in the group. */
export function groupTask(file: TaskFile, group: "build" | "test"): VsTask | null {
  const list = file.tasks.filter((t) => t.group === group);
  return list.find((t) => t.main) ?? (list.length === 1 ? list[0] : null);
}

export const NEW_TASKS = `{
  "version": "2.0.0",
  "tasks": [
    {
      "label": "Build",
      "type": "shell",
      "command": "npm run build",
      "group": { "kind": "build", "isDefault": true }
    }
  ]
}
`;

// ---------------------------------------------------------------- *.code-workspace

/** Joins and tidies a path: "/a/b" + "../c" is "/a/c". */
export function joinPath(base: string, rel: string): string {
  const out: string[] = [];
  for (const part of (rel.startsWith("/") ? rel : `${base}/${rel}`).split("/")) {
    if (part === "..") out.pop();
    else if (part && part !== ".") out.push(part);
  }
  return `/${out.join("/")}`;
}

/** The folders a workspace file lists, as full paths. `dir`: the folder the file is in. */
export function readWorkspaceFile(text: string, dir: string): { path: string; name?: string }[] {
  const { folders } = object(parseJsonc(text));
  return (Array.isArray(folders) ? folders : []).flatMap((f: unknown) => {
    const { path, name } = object(f);
    return typeof path === "string" && path ? [{ path: joinPath(dir, path), ...(typeof name === "string" ? { name } : {}) }] : [];
  });
}

/** A workspace file for these folders, with paths relative to `dir` where that is short. */
export function writeWorkspaceFile(folders: { path: string; name: string }[], dir: string): string {
  const from = dir.split("/").filter(Boolean);
  const relative = (p: string) => {
    const to = p.split("/").filter(Boolean);
    let same = 0;
    while (same < from.length && same < to.length && from[same] === to[same]) same++;
    const up = from.length - same;
    return !same || up > 2 ? p : [...Array<string>(up).fill(".."), ...to.slice(same)].join("/") || ".";
  };
  return `${JSON.stringify({ folders: folders.map((f) => ({ path: relative(f.path), ...(f.name !== f.path.split("/").pop() ? { name: f.name } : {}) })), settings: {} }, null, 2)}\n`;
}
