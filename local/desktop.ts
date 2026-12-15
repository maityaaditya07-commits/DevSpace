// Desktop control for approved macOS apps, through the accessibility API (System Events), not screen coordinates:
// the agent reads an app's window as a tree of named controls and presses or fills them by reference.
// - Only apps you approve, never the ones on the BLOCKED list (system settings, terminals, password managers...).
// - Secure text fields (passwords) are never read or typed into.
// - Every press and every typed value needs your approval (enforced in http.ts).
// Needs macOS, and Accessibility permission for the program that runs the service.
import { execFile } from "node:child_process";

export type UiNode = { ref: string; role: string; name: string; value?: string; enabled: boolean; secure?: boolean };
export type AppWindow = { app: string; window: string; nodes: UiNode[]; truncated: boolean };

/** Apps the agent may never control, whatever you approve: they change the system, run commands or hold secrets. */
export const BLOCKED_APPS = [
  "System Settings", "System Preferences", "Keychain Access", "Passwords", "Terminal", "iTerm", "iTerm2", "Warp", "Ghostty",
  "Script Editor", "Automator", "Shortcuts", "Activity Monitor", "Disk Utility", "Console", "Installer", "Migration Assistant",
  "Boot Camp Assistant", "Directory Utility", "Screen Sharing", "Finder", "1Password", "1Password 7", "Bitwarden", "LastPass",
  "Dashlane", "KeePassXC", "Enpass", "SecurityAgent", "loginwindow", "Claude",
];

export const isBlockedApp = (name: string) => BLOCKED_APPS.some((b) => b.toLowerCase() === name.trim().toLowerCase());

export class DesktopError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export const desktopAvailable = () => (process.platform === "darwin" ? null : "Desktop control is only available on macOS.");

export type Runner = (script: string, args: string[]) => Promise<string>;

/** Runs a JavaScript for Automation script with arguments (never interpolated into the script). */
export const osascript: Runner = (script, args) =>
  new Promise((resolve, reject) => {
    execFile("/usr/bin/osascript", ["-l", "JavaScript", "-e", script, ...args], { timeout: 15_000, maxBuffer: 4_000_000 }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout.trim());
      const text = `${stderr || err.message}`;
      if (/-1719|-25211|assistive access|not allowed/i.test(text)) {
        reject(new DesktopError("permission", "macOS has not allowed DevSpace to control apps. In System Settings › Privacy & Security › Accessibility, turn on the program that runs the local service (for example Terminal or node), then try again."));
      } else if (/timed out|ETIMEDOUT/i.test(text) || (err as NodeJS.ErrnoException & { killed?: boolean }).killed) {
        reject(new DesktopError("timeout", "The app took too long to answer."));
      } else reject(new DesktopError("script", text.replace(/^[\s\S]*execution error: /, "").slice(0, 300)));
    });
  });

// The scripts take their inputs from argv and return JSON. Node references are paths of child indices ("0.3.1").
const SCRIPT = `
function run(argv) {
  const [op, appName, ref, text] = argv;
  const se = Application('System Events');
  if (op === 'apps') return JSON.stringify(se.processes.whose({ backgroundOnly: false }).name());
  const proc = se.processes.byName(appName);
  if (!proc.exists()) return JSON.stringify({ error: 'not_running' });
  const win = proc.windows.length ? proc.windows[0] : null;
  if (!win) return JSON.stringify({ error: 'no_window' });
  const safe = (f, d) => { try { const v = f(); return v === null || v === undefined ? d : v; } catch (e) { return d; } };
  const isSecure = (el) => safe(() => el.subrole(), '') === 'AXSecureTextField' || safe(() => el.role(), '') === 'AXSecureTextField';
  if (op === 'read') {
    const nodes = [];
    let truncated = false;
    const walk = (el, path, depth) => {
      if (nodes.length >= 300) { truncated = true; return; }
      const kids = safe(() => el.uiElements(), []);
      for (let i = 0; i < kids.length; i++) {
        if (nodes.length >= 300) { truncated = true; return; }
        const k = kids[i];
        const ref = path ? path + '.' + i : String(i);
        const role = safe(() => k.role(), '');
        const name = String(safe(() => k.name(), '') || safe(() => k.description(), '') || safe(() => k.title(), '') || '').slice(0, 80);
        const secure = isSecure(k);
        let value = secure ? undefined : safe(() => k.value(), undefined);
        if (value !== undefined && value !== null) value = String(value).slice(0, 200); else value = undefined;
        if (role !== 'AXGroup' || name) nodes.push({ ref, role, name, value, enabled: !!safe(() => k.enabled(), true), secure: secure || undefined });
        if (depth < 7) walk(k, ref, depth + 1);
      }
    };
    walk(win, '', 0);
    return JSON.stringify({ window: String(safe(() => win.name(), '')), nodes, truncated });
  }
  let el = win;
  for (const i of ref.split('.')) { const kids = safe(() => el.uiElements(), []); el = kids[Number(i)]; if (!el) return JSON.stringify({ error: 'stale_ref' }); }
  const info = { role: safe(() => el.role(), ''), name: String(safe(() => el.name(), '') || safe(() => el.description(), '') || '') };
  if (op === 'describe') return JSON.stringify({ ...info, secure: isSecure(el) });
  if (op === 'press') { el.actions.byName('AXPress').perform(); return JSON.stringify({ ok: true, ...info }); }
  if (op === 'type') {
    if (isSecure(el)) return JSON.stringify({ error: 'secure' });
    el.focused = true;
    el.value = text;
    return JSON.stringify({ ok: true, ...info });
  }
  return JSON.stringify({ error: 'bad_op' });
}`;

const REF = /^\d{1,3}(\.\d{1,3}){0,8}$/;

export class Desktop {
  private run: Runner;
  constructor(run: Runner = osascript) {
    this.run = run;
  }

  private async call<T>(args: string[]): Promise<T> {
    const out = JSON.parse((await this.run(SCRIPT, args)) || "null") as (T & { error?: string }) | null;
    if (!out) throw new DesktopError("script", "No answer from the app.");
    if (out.error === "not_running") throw new DesktopError("not_running", `${args[1]} is not running. Ask the user to open it.`);
    if (out.error === "no_window") throw new DesktopError("no_window", `${args[1]} has no open window.`);
    if (out.error === "stale_ref") throw new DesktopError("stale_ref", "That control is no longer there. Read the window again.");
    if (out.error === "secure") throw new DesktopError("secure", "The agent never types into password fields. Ask the user to do it.");
    if (out.error) throw new DesktopError("script", out.error);
    return out;
  }

  /** Running apps with windows (names only). */
  apps = () => this.run(SCRIPT, ["apps", "", "", ""]).then((t) => (JSON.parse(t || "[]") as string[]).filter((n) => typeof n === "string"));

  async read(app: string): Promise<AppWindow> {
    const r = await this.call<{ window: string; nodes: UiNode[]; truncated: boolean }>(["read", app, "", ""]);
    return { app, ...r };
  }

  async describe(app: string, ref: string) {
    if (!REF.test(ref)) throw new DesktopError("bad_ref", "Use a control ref from desktop_read (like 0.3.1).");
    return this.call<{ role: string; name: string; secure: boolean }>(["describe", app, ref, ""]);
  }

  async press(app: string, ref: string) {
    if (!REF.test(ref)) throw new DesktopError("bad_ref", "Use a control ref from desktop_read (like 0.3.1).");
    return this.call<{ role: string; name: string }>(["press", app, ref, ""]);
  }

  async type(app: string, ref: string, text: string) {
    if (!REF.test(ref)) throw new DesktopError("bad_ref", "Use a control ref from desktop_read (like 0.3.1).");
    return this.call<{ role: string; name: string }>(["type", app, ref, text]);
  }
}
