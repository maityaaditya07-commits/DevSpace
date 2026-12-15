// DevSpace local service: gives the browser app permissioned access to approved project folders on this computer.
// Run it with: npm run local   (options: --port 4317  --save-port  --origin https://your-devspace.example  --allow /path/to/project)
// It listens on 127.0.0.1 only and needs the token it prints. It is a separate process from the Next.js server.
import http from "node:http";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { homeDir, loadConfig, newRoot, saveConfig } from "./config.ts";
import { Approvals } from "./approvals.ts";
import { DevServers } from "./dev.ts";
import { probeIsolation, seatbeltProfile } from "./sandbox.ts";
import { EnvStore } from "./env.ts";
import { createHandler } from "./http.ts";
import { checkRoot } from "./paths.ts";
import { AGENT_VERSION } from "./protocol.ts";
import { loginPath, pickShell, probePty, Terminals } from "./terminal.ts";
import { Watchers } from "./watch.ts";
import { BrowserController, chromeLauncher, findBrowser } from "./browser.ts";
import { DebugManager } from "./debug.ts";
import { Desktop } from "./desktop.ts";
import { LspManager } from "./lsp.ts";

function args(argv: string[]) {
  const out: { port?: number; savePort: boolean; origins: string[]; allow: string[] } = { savePort: false, origins: [], allow: [] };
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i + 1];
    if (argv[i] === "--port" && v) { out.port = Number(v); i++; }
    else if (argv[i] === "--save-port" || argv[i] === "--save") { out.savePort = true; }
    else if (argv[i] === "--origin" && v) { out.origins.push(new URL(v).origin); i++; }
    else if (argv[i] === "--allow" && v) { out.allow.push(v); i++; }
  }
  return out;
}

async function main() {
  const opts = args(process.argv.slice(2));
  const config = await loadConfig();
  const listenPort = opts.port || config.port;
  if (opts.port && opts.savePort) config.port = opts.port;
  for (const o of opts.origins) if (!config.origins.includes(o)) config.origins.push(o);
  for (const p of opts.allow) {
    const real = await checkRoot(p);
    if (!config.roots.some((r) => r.path === real)) config.roots.push(newRoot(real));
  }
  await saveConfig(config);

  const watchers = new Watchers();
  const env = new EnvStore();
  const shell = pickShell();
  const [pty, loginPATH, isolation] = await Promise.all([probePty(path.join(path.dirname(fileURLToPath(import.meta.url)), "pty_relay.py")), loginPath(shell), probeIsolation()]);
  // Sandboxes: processes may only write inside their copy (and temp/cache folders) when the OS supports it.
  const wrap = (rootId: string) => {
    const r = config.roots.find((x) => x.id === rootId);
    return r?.sandboxOf && isolation ? ["/usr/bin/sandbox-exec", "-p", seatbeltProfile(r.path)] : null;
  };
  const terminals = new Terminals({ shell, pty, path: loginPATH, env: (rootId) => env.get(rootId), historyDir: path.join(homeDir(), "history"), wrap });
  const dev = new DevServers(terminals);
  // Browser automation: its own profile in ~/.devspace/browser, started on first use, in a visible window.
  const browser = new BrowserController({ launch: chromeLauncher(path.join(homeDir(), "browser")), policy: () => ({ allow: config.computer?.browserAllow ?? [], block: config.computer?.browserBlock ?? [] }) });
  const desktop = new Desktop();
  const lsp = new LspManager();
  const debug = new DebugManager();
  const handle = createHandler({ config, watchers, terminals, env, dev, approvals: new Approvals(), isolation, browser, desktop, lsp, debug });

  const server = http.createServer(async (req, res) => {
    const ctrl = new AbortController();
    res.on("close", () => ctrl.abort());
    try {
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(", ") : v);
      const hasBody = req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS";
      const request = new Request(`http://${req.headers.host ?? "invalid"}${req.url ?? "/"}`, {
        method: req.method,
        headers,
        body: hasBody ? (Readable.toWeb(req) as ReadableStream<Uint8Array>) : undefined,
        signal: ctrl.signal,
        duplex: "half",
      } as RequestInit);
      const response = await handle(request);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body) {
        const reader = response.body.getReader();
        for (let r = await reader.read(); !r.done; r = await reader.read()) res.write(r.value);
      }
      res.end();
    } catch (e) {
      if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { code: "internal", message: (e as Error).message } }));
    }
  });
  server.headersTimeout = 30_000;
  server.requestTimeout = 0; // the change stream stays open
  server.on("error", (e: NodeJS.ErrnoException) => {
    console.error(e.code === "EADDRINUSE" ? `Port ${listenPort} is in use. Is the service already running? Try --port.` : e.message);
    process.exit(1);
  });
  server.listen(listenPort, "127.0.0.1", () => {
    console.log(`DevSpace local service ${AGENT_VERSION} on http://127.0.0.1:${listenPort}`);
    console.log(`Access token (paste into DevSpace › Settings › Local): ${config.token}`);
    console.log(`Allowed app origins: ${config.origins.join(", ")}`);
    console.log(`Terminal: ${shell}, ${pty ? "PTY (interactive programs supported)" : "pipes (no PTY: python3 missing or PTYs unavailable; prompts work line by line)"}`);
    console.log(`Sandboxes: ${isolation ? "confined by macOS sandbox-exec (writes only inside the copy)" : "copies only (no OS isolation available here)"}`);
    console.log(`Browser automation: ${findBrowser() ?? "no Chrome, Edge, Brave or Chromium found (set DEVSPACE_BROWSER)"}`);
    console.log(config.roots.length ? `Approved folders:\n${config.roots.map((r) => `  ${r.path}`).join("\n")}` : "No folders approved yet. Open one from DevSpace Code.");
  });
  let stopping = false;
  for (const sig of ["SIGINT", "SIGTERM"] as const) {
    process.on(sig, () => {
      if (stopping) process.exit(130);
      stopping = true;
      watchers.stopAll();
      terminals.shutdown(); // no command outlives the service
      browser.stop();
      lsp.stop();
      debug.stopAll();
      server.close(() => process.exit(0));
      server.closeAllConnections?.();
      setTimeout(() => process.exit(0), 500).unref();
    });
  }
}

main().catch((e: Error) => {
  console.error(e.message);
  process.exit(1);
});
