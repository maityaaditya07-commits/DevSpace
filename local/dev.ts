// Development servers: detect how a project starts, run it in a visible terminal session, and find the URL it
// prints. One server per folder. Previews only ever point at this computer (loopback addresses).
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { RootConfig } from "./config.ts";
import { FsError } from "./paths.ts";
import type { Terminals } from "./terminal.ts";

export type PackageManager = "npm" | "pnpm" | "yarn" | "bun";
export type Project = {
  packageManager: PackageManager | null;
  framework: string | null;
  scripts: { name: string; command: string }[]; // runnable scripts, best first
  suggested: string | null; // the command DevSpace would run
  staticSite: boolean; // plain HTML without a package.json script: served by static.ts
};
export type DevState = {
  state: "idle" | "starting" | "running" | "exited" | "failed";
  command: string | null;
  url: string | null;
  session: string | null;
  code: number | null;
  startedAt: number | null;
  output: string; // the last lines, for errors
};

const SCRIPT_ORDER = ["dev", "start", "serve", "preview", "watch"];
const FRAMEWORKS: [string, string][] = [["next", "Next.js"], ["vite", "Vite"], ["@sveltejs/kit", "SvelteKit"], ["astro", "Astro"], ["nuxt", "Nuxt"], ["@remix-run/dev", "Remix"], ["react-scripts", "Create React App"], ["@angular/cli", "Angular"], ["vue", "Vue"], ["express", "Express"], ["svelte", "Svelte"], ["react", "React"]];
const TAIL = 6000;

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g;
const URL_RE = /\bhttps?:\/\/(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0|\[::\])(?::(\d{2,5}))?(\/[^\s'"`<>)\]]*)?/i; // not global: no lastIndex surprises

/** The first local URL a dev server prints ("Local:" lines win). 0.0.0.0 and :: become localhost. */
export function findUrl(output: string): string | null {
  const text = output.replace(ANSI, "");
  const lines = text.split("\n");
  const local = lines.find((l) => /\blocal\b/i.test(l) && URL_RE.test(l));
  const m = URL_RE.exec(local ?? text);
  if (!m || !m[2]) return null;
  const host = m[1] === "0.0.0.0" || m[1] === "[::]" ? "localhost" : m[1];
  return `http://${host}:${m[2]}${m[3] && m[3] !== "/" ? m[3] : "/"}`;
}

/** Only this computer: previews never point anywhere else. */
export const isLoopback = (url: string) => {
  try {
    const u = new URL(url);
    return (u.protocol === "http:" || u.protocol === "https:") && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  } catch {
    return false;
  }
};

const exists = (p: string) => fs.stat(p).then(() => true, () => false);

export async function detectProject(root: string): Promise<Project> {
  let pkg: { scripts?: Record<string, unknown>; dependencies?: Record<string, unknown>; devDependencies?: Record<string, unknown> } | null = null;
  try {
    pkg = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8"));
  } catch {
    pkg = null;
  }
  const pm: PackageManager | null = !pkg ? null
    : (await exists(path.join(root, "pnpm-lock.yaml"))) ? "pnpm"
    : (await exists(path.join(root, "yarn.lock"))) ? "yarn"
    : (await exists(path.join(root, "bun.lockb"))) || (await exists(path.join(root, "bun.lock"))) ? "bun"
    : "npm";
  const deps = { ...pkg?.dependencies, ...pkg?.devDependencies };
  const framework = FRAMEWORKS.find(([dep]) => dep in deps)?.[1] ?? null;
  const scripts = Object.entries(pkg?.scripts ?? {})
    .filter((e): e is [string, string] => typeof e[1] === "string")
    .map(([name, command]) => ({ name, command }))
    .sort((a, b) => rank(a.name) - rank(b.name));
  const runnable = scripts.filter((s) => SCRIPT_ORDER.includes(s.name));
  const staticSite = !runnable.length && (await exists(path.join(root, "index.html")));
  const suggested = runnable.length && pm ? runScript(pm, runnable[0].name) : staticSite ? STATIC : null;
  return { packageManager: pm, framework, scripts, suggested, staticSite };
}

const rank = (name: string) => (SCRIPT_ORDER.includes(name) ? SCRIPT_ORDER.indexOf(name) : 100);
export const runScript = (pm: PackageManager, script: string) => (pm === "npm" ? `npm run ${script}` : `${pm} run ${script}`);
export const STATIC = "Go Live"; // shown as the way to start; the command is below
const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
export const staticCommand = () => `${quote(process.execPath)} --disable-warning=ExperimentalWarning --disable-warning=MODULE_TYPELESS_PACKAGE_JSON ${quote(fileURLToPath(new URL("./static.ts", import.meta.url)))} .`;

export class DevServers {
  private terminals: Terminals;
  private states = new Map<string, DevState & { off?: () => void }>();

  constructor(terminals: Terminals) {
    this.terminals = terminals;
  }

  status(rootId: string): DevState {
    const s = this.states.get(rootId);
    if (!s) return { state: "idle", command: null, url: null, session: null, code: null, startedAt: null, output: "" };
    const { off: _off, ...rest } = s;
    void _off;
    return rest;
  }

  /** Starts `script` (a package.json script name, "static", or the suggested command when omitted). */
  async start(root: RootConfig, script?: string): Promise<DevState> {
    const cur = this.states.get(root.id);
    if (cur && (cur.state === "starting" || cur.state === "running")) throw new FsError("running", "The dev server is already running. Stop it first.", 409);
    const project = await detectProject(root.path);
    let command: string | null;
    if (script === "static") command = staticCommand();
    else if (script) {
      if (!project.scripts.some((s) => s.name === script) || !project.packageManager) throw new FsError("bad_request", `There is no "${script}" script in package.json.`);
      command = runScript(project.packageManager, script);
    } else command = project.suggested === STATIC ? staticCommand() : project.suggested;
    if (!command) throw new FsError("no_server", "No way to start this project was found: add a dev or start script to package.json (or an index.html for a static site).", 409);

    cur?.off?.();
    const session = cur?.session && this.terminals.list(root.id).some((x) => x.id === cur.session) ? cur.session : this.terminals.create(root, "Dev server").id;
    const state: DevState & { off?: () => void } = { state: "starting", command, url: null, session, code: null, startedAt: Date.now(), output: "" };
    this.states.set(root.id, state);
    let seen = "";
    state.off = this.terminals.subscribe(session, (e) => {
      if (e.type !== "output") return;
      seen = (seen + e.data).slice(-20_000);
      state.output = (state.output + e.data).replace(ANSI, "").slice(-TAIL);
      if (!state.url) {
        const url = findUrl(seen);
        if (url) {
          state.url = url;
          state.state = "running";
        }
      }
    });
    const { done } = this.terminals.run(session, command, { actor: "user", interactive: true, extraEnv: { PYTHONUNBUFFERED: "1", NODE_NO_WARNINGS: "1", BROWSER: "none", FORCE_COLOR: "0" } });
    void done.then((r) => {
      if (this.states.get(root.id) !== state) return;
      state.code = r.proc.code;
      state.state = r.proc.status === "done" || r.proc.status === "killed" ? "exited" : "failed";
      state.off?.();
    });
    return this.status(root.id);
  }

  stop(rootId: string) {
    const s = this.states.get(rootId);
    if (!s?.session || (s.state !== "starting" && s.state !== "running")) return this.status(rootId);
    try {
      this.terminals.signal(s.session, "SIGTERM");
    } catch {
      /* already stopped */
    }
    return this.status(rootId);
  }

  /** Is the server answering? Fetched from here, so the browser never probes arbitrary addresses. */
  async probe(rootId: string): Promise<{ ok: boolean; status?: number; error?: string }> {
    const s = this.states.get(rootId);
    if (!s?.url || !isLoopback(s.url)) return { ok: false, error: "The dev server has not reported an address yet." };
    try {
      const res = await fetch(s.url, { signal: AbortSignal.timeout(4000), redirect: "manual" });
      return { ok: res.status < 500, status: res.status };
    } catch (e) {
      return { ok: false, error: (e as Error).name === "TimeoutError" ? "The server did not answer within 4 seconds." : "Nothing is answering at that address yet." };
    }
  }
}
