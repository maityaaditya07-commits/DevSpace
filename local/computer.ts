// The service's browser and desktop endpoints. Who may do what is decided here, for every request:
// - Settings (allowed and blocked sites, approved apps) and Stop: you only.
// - Reading a page or an app window: the agent may, within those settings.
// - Clicks that submit, send, pay or delete, typing that submits, and every desktop press or typed value:
//   the agent needs your approval for that exact action (single use, see approvals.ts).
// Everything is written to the activity log under "computer".
import { createHash } from "node:crypto";
import type { Approvals } from "./approvals.ts";
import { fingerprint } from "./approvals.ts";
import { BrowserError, needsApproval, type BrowserController } from "./browser.ts";
import { audit, readAudit, type AgentConfig } from "./config.ts";
import { desktopAvailable, DesktopError, isBlockedApp, type Desktop } from "./desktop.ts";
import { FsError } from "./paths.ts";
import type { Actor } from "./protocol.ts";

/** The pseudo-root approvals and log entries of browser and desktop actions belong to. */
export const COMPUTER = "computer";

export type ComputerSettings = { browserAllow: string[]; browserBlock: string[]; desktopApps: string[] };

export type ComputerContext = {
  route: string;
  actor: Actor;
  q: URLSearchParams;
  body: () => Promise<Record<string, unknown>>;
  config: AgentConfig;
  save: (c: AgentConfig) => Promise<void>;
  approvals: Approvals;
  browser?: BrowserController;
  desktop?: Desktop;
  ok: (data: unknown) => Response;
};

export const settingsOf = (c: AgentConfig): ComputerSettings => ({
  browserAllow: c.computer?.browserAllow ?? [],
  browserBlock: c.computer?.browserBlock ?? [],
  desktopApps: c.computer?.desktopApps ?? [],
});

const log = (entry: Record<string, unknown>) => audit({ root: COMPUTER, ...entry }).catch(() => {});
const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);

/** Converts browser and desktop errors into the service's error format. */
function wrap<T>(p: Promise<T>): Promise<T> {
  return p.catch((e: unknown) => {
    if (e instanceof BrowserError || e instanceof DesktopError) {
      const status = e.code === "blocked" || e.code === "password" || e.code === "secure" ? 403 : e.code === "no_browser" || e.code === "permission" ? 503 : 400;
      throw new FsError(e.code, e.message, status);
    }
    throw e;
  });
}

export async function handleComputer(c: ComputerContext): Promise<Response | null> {
  const { route, actor, q, approvals } = c;
  const agent = actor === "agent";
  /** Refuses unless this exact action carries an approval you granted; otherwise returns an approval record. */
  const gate = (summary: string, label: string, reason: string, print: unknown, approval: unknown) => {
    if (!agent) return;
    const fp = fingerprint({ root: COMPUTER, ...(print as object) });
    if (approvals.consume(approval, COMPUTER, fp)) return;
    const rec = approvals.request(COMPUTER, fp, { kind: "command", summary, risk: "high", label, reason });
    void log({ op: "approval_requested", actor, what: summary, reason });
    throw new FsError("needs_approval", `Needs your approval: ${label.toLowerCase()} (${reason}).`, 403, { approval: rec });
  };
  const browser = () => {
    if (!c.browser) throw new FsError("unavailable", "Browser automation is not available in this service.", 503);
    return c.browser;
  };
  const desktop = () => {
    const why = desktopAvailable();
    if (why || !c.desktop) throw new FsError("unavailable", why ?? "Desktop control is not available in this service.", 503);
    return c.desktop;
  };
  const approvedApp = (v: unknown) => {
    const app = String(v ?? "").trim();
    if (!app) throw new FsError("bad_request", "Name the app.");
    if (isBlockedApp(app)) throw new FsError("blocked", `${app} can never be controlled by the agent.`, 403);
    if (agent && !settingsOf(c.config).desktopApps.some((a) => a.toLowerCase() === app.toLowerCase())) {
      throw new FsError("not_approved", `${app} is not approved for the agent. Approve it in Settings › This computer.`, 403);
    }
    return app;
  };

  switch (route) {
    case "GET /computer/status":
      return c.ok({
        settings: settingsOf(c.config),
        browser: { available: !!c.browser, running: !!c.browser?.running },
        desktop: { available: !desktopAvailable() && !!c.desktop, reason: desktopAvailable() },
      });
    case "PATCH /computer/settings": {
      if (agent) throw new FsError("forbidden", "Only you can change what the agent may control.", 403);
      const b = await c.body();
      const list = (v: unknown, re: RegExp) => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string").map((x) => x.trim()).filter((x) => re.test(x)))].slice(0, 200) : undefined);
      const host = /^(\*\.)?[a-z0-9.-]{1,253}(:\d+)?$/i;
      const now = settingsOf(c.config);
      const apps = list(b.desktopApps, /^[\w .&'+-]{1,60}$/)?.filter((a) => !isBlockedApp(a));
      c.config.computer = { browserAllow: list(b.browserAllow, host) ?? now.browserAllow, browserBlock: list(b.browserBlock, host) ?? now.browserBlock, desktopApps: apps ?? now.desktopApps };
      await c.save(c.config);
      await log({ op: "computer_settings", actor, ...c.config.computer });
      return c.ok({ settings: settingsOf(c.config) });
    }
    case "POST /computer/stop": {
      // Stop is always allowed (even for the agent): it only ends things.
      c.browser?.stop();
      await log({ op: "stop", actor });
      return c.ok({ ok: true });
    }
    case "GET /computer/activity": {
      if (agent) throw new FsError("forbidden", "Only you can read the activity log.", 403);
      return c.ok({ entries: await readAudit(COMPUTER, Math.min(Number(q.get("limit") ?? 100) || 100, 500)) });
    }

    // ---------------------------------------------------------------- browser
    case "POST /browser/open": {
      const url = String((await c.body()).url ?? "").trim();
      const snap = await wrap(browser().open(url));
      await log({ op: "browser_open", actor, url: snap.url, blocked: snap.blocked.length || undefined });
      return c.ok({ page: snap });
    }
    case "GET /browser/read": {
      const snap = await wrap(browser().read());
      await log({ op: "browser_read", actor, url: snap.url });
      return c.ok({ page: snap });
    }
    case "POST /browser/click": {
      const b = await c.body();
      const ref = String(b.ref ?? "");
      const t = await wrap(browser().target(ref));
      const why = needsApproval(t, "click");
      if (why) gate(`Click "${t.name || t.tag}"`, "Click that submits or sends", why, { op: "browser_click", ref, name: t.name, href: t.href }, b.approval);
      const snap = await wrap(browser().click(ref));
      await log({ op: "browser_click", actor, element: t.name || t.tag, url: snap.url, approved: why ? true : undefined });
      return c.ok({ page: snap, clicked: t.name || t.tag });
    }
    case "POST /browser/type": {
      const b = await c.body();
      const ref = String(b.ref ?? "");
      const text = String(b.text ?? "");
      if (text.length > 5000) throw new FsError("too_large", "Type at most 5000 characters at a time.");
      const t = await wrap(browser().target(ref));
      if (t.password) throw new FsError("password", "The agent never types into password fields. Ask the user to sign in themselves.", 403);
      const submit = b.submit === true;
      const why = needsApproval(t, "type", submit);
      if (why) gate(`Type into "${t.name || t.tag}" and submit`, "Typing that submits a form", why, { op: "browser_type", ref, name: t.name, text: sha(text) }, b.approval);
      const snap = await wrap(browser().type(ref, text, submit));
      await log({ op: "browser_type", actor, element: t.name || t.tag, chars: text.length, submit, url: snap.url });
      return c.ok({ page: snap });
    }
    case "GET /browser/screenshot": {
      const data = await wrap(browser().screenshot());
      await log({ op: "browser_screenshot", actor });
      return c.ok({ image: `data:image/jpeg;base64,${data}` });
    }

    // ---------------------------------------------------------------- desktop
    case "GET /desktop/apps": {
      const running = await wrap(desktop().apps());
      const approved = settingsOf(c.config).desktopApps.map((a) => a.toLowerCase());
      return c.ok({ apps: running.map((name) => ({ name, approved: approved.includes(name.toLowerCase()), blocked: isBlockedApp(name) })) });
    }
    case "GET /desktop/read": {
      const app = approvedApp(q.get("app"));
      const win = await wrap(desktop().read(app));
      await log({ op: "desktop_read", actor, app, window: win.window });
      return c.ok({ window: win });
    }
    case "POST /desktop/press": {
      const b = await c.body();
      const app = approvedApp(b.app);
      const ref = String(b.ref ?? "");
      const el = await wrap(desktop().describe(app, ref));
      gate(`Press "${el.name || el.role}" in ${app}`, `Press a control in ${app}`, "every desktop action is approved by you", { op: "desktop_press", app, ref, name: el.name }, b.approval);
      const r = await wrap(desktop().press(app, ref));
      await log({ op: "desktop_press", actor, app, control: r.name || r.role });
      return c.ok({ pressed: r.name || r.role });
    }
    case "POST /desktop/type": {
      const b = await c.body();
      const app = approvedApp(b.app);
      const ref = String(b.ref ?? "");
      const text = String(b.text ?? "");
      if (text.length > 5000) throw new FsError("too_large", "Type at most 5000 characters at a time.");
      const el = await wrap(desktop().describe(app, ref));
      if (el.secure) throw new FsError("secure", "The agent never types into password fields. Ask the user to do it.", 403);
      gate(`Type ${text.length} characters into "${el.name || el.role}" in ${app}`, `Type into ${app}`, "every desktop action is approved by you", { op: "desktop_type", app, ref, text: sha(text) }, b.approval);
      const r = await wrap(desktop().type(app, ref, text));
      await log({ op: "desktop_type", actor, app, control: r.name || r.role, chars: text.length });
      return c.ok({ typed: r.name || r.role });
    }
  }
  return null;
}
