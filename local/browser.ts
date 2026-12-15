// Browser automation for the agent: a separate, visible Chrome (or Edge, Brave, Chromium) window with its own empty
// profile, driven over the Chrome DevTools Protocol (the layer Playwright itself is built on; no extra dependency).
// - Your own browser, sign-ins, cookies and saved passwords are never touched: the profile lives in ~/.devspace.
// - Domain rules are enforced by intercepting every page navigation, not by trusting the agent's request.
// - Elements are found in the page (by reference), not by guessing screen coordinates.
// - Password fields are never read and never typed into. Downloads are refused.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import type { Readable, Writable } from "node:stream";

export type BrowserPolicy = { allow: string[]; block: string[] };
export type Element = { ref: string; tag: string; role: string; type: string; name: string; href?: string; password?: boolean };
export type Snapshot = { url: string; title: string; text: string; elements: Element[]; blocked: string[] };
/** What an element is, before acting on it: the service decides from this whether the action needs approval. */
export type Target = { x: number; y: number; tag: string; type: string; name: string; submit: boolean; password: boolean; editable: boolean; href: string | null };

export type CdpListener = (method: string, params: Record<string, unknown>, sessionId?: string) => void;
export type Cdp = {
  send: (method: string, params?: Record<string, unknown>, sessionId?: string) => Promise<Record<string, unknown>>;
  on: (listener: CdpListener) => () => void;
  close: () => void;
};
export type Launcher = () => Promise<{ cdp: Cdp; stop: () => void }>;

export class BrowserError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

// ---------------------------------------------------------------- policy

const matches = (host: string, rule: string) => {
  const r = rule.trim().toLowerCase().replace(/^\*\./, "");
  return !!r && (host === r || host.endsWith(`.${r}`));
};

/** Why a URL may not be opened, or null. Only http(s) and about:blank; your block list wins; an allow list restricts. */
export function refuseUrl(url: string, policy: BrowserPolicy): string | null {
  if (url === "about:blank") return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return "not a valid URL";
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return `${u.protocol} pages can't be opened by the agent`;
  if (u.username || u.password) return "URLs with credentials are refused";
  const host = u.hostname.toLowerCase();
  if (policy.block.some((r) => matches(host, r))) return `${host} is blocked in Settings › This computer`;
  if (policy.allow.length && !policy.allow.some((r) => matches(host, r))) return `${host} is not in the allowed sites (Settings › This computer)`;
  return null;
}

// Clicking these needs the user's approval: they submit, send, pay or change something outside this computer.
const CONSEQUENTIAL = /\b(submit|send|pay|buy|purchase|order|checkout|check out|delete|remove|post|publish|confirm|sign ?up|register|subscribe|transfer|book|reserve|donate|apply|upload|share|invite)\b/i;

/** Why acting on this element needs the user's approval, or null. */
export function needsApproval(t: Target, action: "click" | "type", submit = false): string | null {
  if (action === "type" && submit) return "submits a form";
  if (action === "click" && t.submit) return "submits a form";
  if (action === "click" && CONSEQUENTIAL.test(t.name)) return `"${t.name.slice(0, 40)}" may send, buy, publish or delete something`;
  return null;
}

// ---------------------------------------------------------------- page scripts (run inside the page, never in DevSpace)

// start: the first number for a page that has none yet, above every number used on earlier pages of this session.
const SNAPSHOT = (start: number) => `(() => {
  if (!window.__devspaceNext) window.__devspaceNext = ${start};
  const sel = 'a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=tab],[role=menuitem],[role=option],[contenteditable=""],[contenteditable=true]';
  // Numbers are stable: an element keeps its number while it stays on the page; new elements get new numbers, and
  // a number is never reused for a different element, on this page or a later one (so an old number can't hit
  // something else).
  const out = [];
  for (const el of document.querySelectorAll(sel)) {
    if (out.length >= 150) break;
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    if (r.width < 1 || r.height < 1 || st.visibility === 'hidden' || st.display === 'none') continue;
    let ref = el.getAttribute('data-devspace-ref');
    if (!ref) {
      window.__devspaceNext = (window.__devspaceNext || 0) + 1;
      ref = String(window.__devspaceNext);
      el.setAttribute('data-devspace-ref', ref);
    }
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute('type') || '').toLowerCase();
    const shown = ['submit', 'button', 'reset'].includes(type) ? el.value : '';
    const name = (el.getAttribute('aria-label') || el.innerText || shown || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('alt') || el.getAttribute('name') || '').trim().replace(/\\s+/g, ' ').slice(0, 80);
    out.push({ ref, tag, role: el.getAttribute('role') || '', type, name, href: el.href || undefined, password: type === 'password' || undefined });
  }
  const text = (document.body ? document.body.innerText : '').replace(/\\n{3,}/g, '\\n\\n').slice(0, 15000);
  return { url: location.href, title: document.title, text, elements: out };
})()`;

const TARGET = (ref: string) => `((ref) => {
  const el = document.querySelector('[data-devspace-ref="' + ref + '"]');
  if (!el) return null;
  el.scrollIntoView({ block: 'center', inline: 'center' });
  const r = el.getBoundingClientRect();
  const tag = el.tagName.toLowerCase();
  const type = (el.getAttribute('type') || '').toLowerCase();
  const form = el.form || el.closest('form');
  const submit = (tag === 'button' && (type === '' || type === 'submit') && !!form) || (tag === 'input' && (type === 'submit' || type === 'image'));
  const shown = ['submit', 'button', 'reset'].includes(type) ? el.value : '';
  const name = (el.getAttribute('aria-label') || el.innerText || shown || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('name') || '').trim().replace(/\\s+/g, ' ').slice(0, 80);
  const editable = tag === 'textarea' || (tag === 'input' && !['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'image', 'hidden'].includes(type)) || el.isContentEditable;
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, tag, type, name, submit, password: type === 'password', editable, href: el.href || null };
})(${JSON.stringify(ref)})`;

const FOCUS = (ref: string) => `(() => { const el = document.querySelector('[data-devspace-ref=${JSON.stringify(ref)}]'); if (!el) return false; el.focus(); if ('select' in el && typeof el.select === 'function') el.select(); return true; })()`;

// ---------------------------------------------------------------- the controller

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class BrowserController {
  private page: { cdp: Cdp; stop: () => void; session: string; off: () => void } | null = null;
  private starting: Promise<void> | null = null;
  private blocked: string[] = [];
  private lastRef = 0; // the highest element number handed out in this browser session

  private o: { launch: Launcher; policy: () => BrowserPolicy; settle?: number };
  constructor(o: { launch: Launcher; policy: () => BrowserPolicy; settle?: number }) {
    this.o = o;
  }

  get running() {
    return !!this.page;
  }

  private async ensure() {
    if (this.page) return this.page;
    this.starting ??= (async () => {
      const { cdp, stop } = await this.o.launch();
      try {
        await cdp.send("Browser.setDownloadBehavior", { behavior: "deny" }).catch(() => undefined);
        const { targetId } = (await cdp.send("Target.createTarget", { url: "about:blank" })) as { targetId: string };
        const { sessionId } = (await cdp.send("Target.attachToTarget", { targetId, flatten: true })) as { sessionId: string };
        // Every top-level and frame navigation passes through here first: blocked sites never load.
        const off = cdp.on((method, params, sid) => {
          if (method === "Fetch.requestPaused" && sid === sessionId) void this.screen(cdp, sessionId, params);
          if (method === "Target.targetDestroyed" && (params.targetId === targetId || params.targetId === "*")) this.forget(); // tab or browser closed
        });
        await cdp.send("Fetch.enable", { patterns: [{ resourceType: "Document", requestStage: "Request" }] }, sessionId);
        await cdp.send("Page.enable", {}, sessionId);
        this.page = { cdp, stop, session: sessionId, off };
      } catch (e) {
        stop();
        throw e;
      }
    })().finally(() => { this.starting = null; });
    await this.starting;
    return this.page!;
  }

  private async screen(cdp: Cdp, session: string, params: Record<string, unknown>) {
    const id = String(params.requestId);
    const url = String((params.request as { url?: string } | undefined)?.url ?? "");
    const why = refuseUrl(url, this.o.policy());
    if (why) {
      this.blocked.push(`${url.slice(0, 200)} (${why})`);
      await cdp.send("Fetch.failRequest", { requestId: id, errorReason: "BlockedByClient" }, session).catch(() => undefined);
    } else {
      await cdp.send("Fetch.continueRequest", { requestId: id }, session).catch(() => undefined);
    }
  }

  private forget() {
    this.page?.off();
    this.page = null;
  }

  private async evaluate<T>(expression: string): Promise<T> {
    const p = await this.ensure();
    const r = (await p.cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, p.session)) as { result?: { value?: T }; exceptionDetails?: { text?: string } };
    if (r.exceptionDetails) throw new BrowserError("page_error", `The page raised an error: ${r.exceptionDetails.text ?? "unknown"}`);
    return r.result?.value as T;
  }

  async open(url: string): Promise<Snapshot> {
    const why = refuseUrl(url, this.o.policy());
    if (why) throw new BrowserError("blocked", `Not opened: ${why}.`);
    const p = await this.ensure();
    this.blocked = [];
    const r = (await p.cdp.send("Page.navigate", { url }, p.session)) as { errorText?: string };
    if (r.errorText) throw new BrowserError(r.errorText === "net::ERR_BLOCKED_BY_CLIENT" ? "blocked" : "navigation", `Could not open ${url}: ${r.errorText}${this.blocked.length ? ` (${this.blocked[0]})` : ""}.`);
    await this.settle();
    return this.read();
  }

  async read(): Promise<Snapshot> {
    const snap = await this.evaluate<Omit<Snapshot, "blocked">>(SNAPSHOT(this.lastRef));
    for (const e of snap.elements) this.lastRef = Math.max(this.lastRef, Number(e.ref) || 0);
    const blocked = this.blocked;
    this.blocked = [];
    return { ...snap, blocked };
  }

  /** The element behind a reference from the last read. */
  async target(ref: string): Promise<Target> {
    if (!/^\d{1,7}$/.test(ref)) throw new BrowserError("bad_ref", "Use an element ref from browser_read (a number).");
    const t = await this.evaluate<Target | null>(TARGET(ref));
    if (!t) throw new BrowserError("stale_ref", `Element ${ref} is no longer on the page. Read the page again.`);
    return t;
  }

  async click(ref: string): Promise<Snapshot> {
    const t = await this.target(ref);
    const p = await this.ensure();
    const at = { x: Math.round(t.x), y: Math.round(t.y) };
    await p.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at }, p.session);
    await p.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...at }, p.session);
    await p.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...at }, p.session);
    await this.settle();
    return this.read();
  }

  async type(ref: string, text: string, submit: boolean): Promise<Snapshot> {
    const t = await this.target(ref);
    if (t.password) throw new BrowserError("password", "The agent never types into password fields. Ask the user to sign in themselves.");
    if (!t.editable) throw new BrowserError("not_editable", `Element ${ref} (${t.tag}) is not a text field.`);
    if (!(await this.evaluate<boolean>(FOCUS(ref)))) throw new BrowserError("stale_ref", `Element ${ref} is no longer on the page.`);
    const p = await this.ensure();
    await p.cdp.send("Input.insertText", { text }, p.session);
    if (submit) {
      for (const type of ["keyDown", "keyUp"]) await p.cdp.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 }, p.session);
    }
    await this.settle();
    return this.read();
  }

  async screenshot(): Promise<string> {
    const p = await this.ensure();
    const r = (await p.cdp.send("Page.captureScreenshot", { format: "jpeg", quality: 60 }, p.session)) as { data?: string };
    if (!r.data) throw new BrowserError("screenshot", "The browser returned no screenshot.");
    return r.data;
  }

  stop() {
    const p = this.page;
    this.forget();
    p?.cdp.close();
    p?.stop();
  }

  private settle = () => sleep(this.o.settle ?? 700);
}

// ---------------------------------------------------------------- launching a real browser

const CANDIDATES = process.platform === "darwin"
  ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"]
  : process.platform === "win32"
    ? ["C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"]
    : ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge", "/usr/bin/brave-browser"];

/** An installed Chromium-based browser, or null (DEVSPACE_BROWSER overrides). */
export function findBrowser(): string | null {
  const own = process.env.DEVSPACE_BROWSER;
  if (own && existsSync(own)) return own;
  return CANDIDATES.find((c) => existsSync(c)) ?? null;
}

/** Starts the browser with its own profile and a private debugging pipe (no TCP port), and connects to it. */
export function chromeLauncher(profileDir: string, bin = findBrowser()): Launcher {
  return async () => {
    if (!bin) throw new BrowserError("no_browser", "No Chrome, Edge, Brave or Chromium found. Install one, or set DEVSPACE_BROWSER to its path.");
    await fs.mkdir(profileDir, { recursive: true, mode: 0o700 });
    const child: ChildProcess = spawn(bin, [
      `--user-data-dir=${profileDir}`, "--remote-debugging-pipe",
      "--no-first-run", "--no-default-browser-check", "--disable-sync", "--disable-features=Translate,PasswordManagerOnboarding",
      "--password-store=basic", "--window-size=1280,900", "about:blank",
    ], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
    const stop = () => { if (child.exitCode === null) child.kill(); };
    const tx = child.stdio[3] as Writable | null;
    const rx = child.stdio[4] as Readable | null;
    if (!tx || !rx) {
      stop();
      throw new BrowserError("launch", "The browser did not start with a debugging pipe.");
    }
    const cdp = connectPipeCdp(tx, rx);
    try {
      await Promise.race([
        cdp.send("Browser.getVersion"),
        new Promise((_, reject) => setTimeout(() => reject(new BrowserError("launch", "The browser did not start (it may already be running with this profile). Try Stop in Settings › This computer.")), 10_000)),
      ]);
    } catch (e) {
      cdp.close();
      stop();
      throw e;
    }
    return { cdp, stop };
  };
}

/** A DevTools Protocol connection over Chrome's private NUL-delimited pipe (fds 3 and 4). */
export function connectPipeCdp(tx: Writable, rx: Readable): Cdp {
  let next = 0;
  let closed = false;
  let buf = "";
  const waiting = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>();
  const listeners = new Set<CdpListener>();

  const onClose = () => {
    if (closed) return;
    closed = true;
    for (const w of waiting.values()) w.reject(new BrowserError("closed", "The browser was closed."));
    waiting.clear();
    for (const l of listeners) l("Target.targetDestroyed", { targetId: "*" });
  };

  rx.setEncoding("utf8");
  rx.on("data", (chunk: string) => {
    buf += chunk;
    for (let i = buf.indexOf("\0"); i !== -1; i = buf.indexOf("\0")) {
      const raw = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!raw) continue;
      const msg = JSON.parse(raw) as { id?: number; result?: Record<string, unknown>; error?: { message: string }; method?: string; params?: Record<string, unknown>; sessionId?: string };
      if (msg.id !== undefined) {
        const w = waiting.get(msg.id);
        waiting.delete(msg.id);
        if (msg.error) w?.reject(new BrowserError("cdp", msg.error.message));
        else w?.resolve(msg.result ?? {});
      } else if (msg.method) for (const l of listeners) l(msg.method, msg.params ?? {}, msg.sessionId);
    }
  });
  rx.on("close", onClose);
  rx.on("error", onClose);
  tx.on("error", onClose);

  return {
    send: (method, params = {}, sessionId) =>
      new Promise((resolve, reject) => {
        if (closed) return reject(new BrowserError("closed", "The browser was closed."));
        const id = ++next;
        waiting.set(id, { resolve, reject });
        tx.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + "\0");
        setTimeout(() => { if (waiting.delete(id)) reject(new BrowserError("timeout", `${method} took too long.`)); }, 20_000);
      }),
    on: (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
    close: () => { onClose(); tx.end(); rx.destroy(); },
  };
}

/** A DevTools Protocol connection over WebSocket (Node's built-in WebSocket). */
export async function connectCdp(endpoint: string): Promise<Cdp> {
  const ws = new WebSocket(endpoint);
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve(), { once: true });
    ws.addEventListener("error", () => reject(new BrowserError("connect", "Could not connect to the browser.")), { once: true });
  });
  let next = 0;
  const waiting = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>();
  const listeners = new Set<CdpListener>();
  ws.addEventListener("message", (ev: MessageEvent) => {
    const msg = JSON.parse(String(ev.data)) as { id?: number; result?: Record<string, unknown>; error?: { message: string }; method?: string; params?: Record<string, unknown>; sessionId?: string };
    if (msg.id !== undefined) {
      const w = waiting.get(msg.id);
      waiting.delete(msg.id);
      if (msg.error) w?.reject(new BrowserError("cdp", msg.error.message));
      else w?.resolve(msg.result ?? {});
    } else if (msg.method) for (const l of listeners) l(msg.method, msg.params ?? {}, msg.sessionId);
  });
  ws.addEventListener("close", () => {
    for (const w of waiting.values()) w.reject(new BrowserError("closed", "The browser was closed."));
    waiting.clear();
    for (const l of listeners) l("Target.targetDestroyed", { targetId: "*" });
  });
  return {
    send: (method, params = {}, sessionId) =>
      new Promise((resolve, reject) => {
        const id = ++next;
        waiting.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
        setTimeout(() => { if (waiting.delete(id)) reject(new BrowserError("timeout", `${method} took too long.`)); }, 20_000);
      }),
    on: (l) => { listeners.add(l); return () => { listeners.delete(l); }; },
    close: () => ws.close(),
  };
}
