// .vscode/launch.json for the debugger, and the ${variables} VS Code allows in its files.
import type { LaunchOptions } from "@/local/debug";
import { parseJsonc } from "./jsonc";

export type VarContext = { folder: string; file: string | null; line?: number; selection?: string; env?: Record<string, string> };

/** Fills in ${workspaceFolder}, ${file} and the like. Unknown ones stay as they are and are reported. */
export function expandVars(text: string, c: VarContext): { text: string; missing: string[] } {
  const missing: string[] = [];
  const rel = c.file ?? "";
  const base = rel.split("/").pop() ?? "";
  const dir = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
  const known: Record<string, string | undefined> = {
    workspaceFolder: c.folder, workspaceRoot: c.folder, workspaceFolderBasename: c.folder.split("/").pop(), cwd: c.folder, pathSeparator: "/", "/": "/",
    ...(c.file ? {
      file: `${c.folder}/${rel}`, relativeFile: rel, fileBasename: base, fileBasenameNoExtension: base.replace(/\.[^.]+$/, ""), fileExtname: /\.[^.]+$/.exec(base)?.[0] ?? "",
      fileDirname: dir ? `${c.folder}/${dir}` : c.folder, relativeFileDirname: dir || ".", fileWorkspaceFolder: c.folder, fileDirnameBasename: (dir || c.folder).split("/").pop(),
      lineNumber: c.line ? String(c.line) : undefined, selectedText: c.selection ?? "",
    } : {}),
  };
  const out = text.replace(/\$\{([^}]+)\}/g, (all, name: string) => {
    const value = name.startsWith("env:") ? (c.env?.[name.slice(4)] ?? "") : known[name];
    if (value === undefined) missing.push(all);
    return value ?? all;
  });
  return { text: out, missing };
}

export type LaunchConfig = { name: string; problem?: string; raw: Record<string, unknown> };

/** The configurations in a launch.json. Ones DevSpace can't start say why. */
export function readLaunch(text: string): LaunchConfig[] {
  const file = parseJsonc(text) as { configurations?: unknown } | null;
  return (Array.isArray(file?.configurations) ? file.configurations : []).flatMap((c: unknown) => {
    const raw = c as Record<string, unknown> | null;
    if (!raw || typeof raw.name !== "string") return [];
    const problem = !/^(pwa-)?node$/.test(String(raw.type)) ? `DevSpace debugs Node.js programs, not "${String(raw.type)}".`
      : raw.request !== "launch" ? "Only configurations that launch a program can be started."
      : typeof raw.program !== "string" ? "It has no program to start." : undefined;
    return [{ name: raw.name, problem, raw }];
  });
}

/** A configuration ready to start, with paths inside the folder. Throws, saying what is wrong. */
export function resolveLaunch(c: LaunchConfig, ctx: VarContext): { path: string; options: LaunchOptions } {
  if (c.problem) throw new Error(c.problem);
  const fill = (v: unknown): string => {
    const { text, missing } = expandVars(String(v), ctx);
    if (missing.length) throw new Error(`"${c.name}" uses ${missing[0]}, which has no value here.${/file/i.test(missing[0]) ? " Open a file first." : ""}`);
    return text;
  };
  const inside = (p: string): string => {
    const clean = p.replace(/^\.\//, "");
    if (!clean.startsWith("/")) return clean;
    if (clean !== ctx.folder && !clean.startsWith(`${ctx.folder}/`)) throw new Error(`"${c.name}" points outside this folder.`);
    return clean.slice(ctx.folder.length + 1);
  };
  const list = (v: unknown) => (Array.isArray(v) ? v.map(fill) : typeof v === "string" ? v.split(/\s+/).filter(Boolean).map(fill) : []);
  const env = Object.fromEntries(Object.entries((c.raw.env ?? {}) as Record<string, unknown>).filter(([, v]) => v !== null).map(([k, v]) => [k, fill(v)]));
  return { path: inside(fill(c.raw.program)), options: { args: list(c.raw.args), nodeArgs: list(c.raw.runtimeArgs), cwd: c.raw.cwd ? inside(fill(c.raw.cwd)) : "", env, stopOnEntry: c.raw.stopOnEntry === true } };
}

export const NEW_LAUNCH = `{
  // Press F5 to start the one chosen in Tasks & Debug.
  "version": "0.2.0",
  "configurations": [
    {
      "type": "node",
      "request": "launch",
      "name": "Debug the open file",
      "program": "\${file}",
      "args": []
    }
  ]
}
`;
