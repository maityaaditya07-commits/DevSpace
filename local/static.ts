// "Go Live": serves a folder of web pages on this computer and refreshes them in every tab when a file changes.
// Started by the local service as `node local/static.ts <folder>`. Only this computer can reach it (127.0.0.1), and it
// hands out nothing outside the folder and no hidden files such as .env.
import { createReadStream, watch } from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TYPES: Record<string, string> = {
  html: "text/html", htm: "text/html", css: "text/css", js: "text/javascript", mjs: "text/javascript", json: "application/json", map: "application/json", txt: "text/plain", md: "text/plain", xml: "application/xml", webmanifest: "application/manifest+json",
  svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", ico: "image/x-icon", woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", otf: "font/otf", mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", mp4: "video/mp4", webm: "video/webm", pdf: "application/pdf", wasm: "application/wasm",
};
const EVENTS = "/__devspace_live";
const RELOAD = `<script>new EventSource("${EVENTS}").onmessage=()=>location.reload()</script>`;

/** The file a web address means, or null: outside the folder, hidden, or not there. */
export async function resolveUrl(root: string, url: string): Promise<{ file: string } | { dir: string } | null> {
  let clean: string;
  try {
    clean = decodeURIComponent(url.split(/[?#]/)[0]);
  } catch {
    return null;
  }
  const parts = clean.split("/").filter(Boolean);
  if (parts.some((p) => p.startsWith(".") || p.includes("\\") || p.includes("\0"))) return null;
  const real = await fs.realpath(path.join(root, ...parts)).catch(() => null);
  if (!real || (real !== root && !real.startsWith(root + path.sep))) return null; // a link that leads out of the folder
  const st = await fs.stat(real);
  if (st.isFile()) return { file: real };
  const index = path.join(real, "index.html");
  return (await fs.stat(index).then((s) => s.isFile(), () => false)) ? { file: index } : { dir: real };
}

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

export async function serve(folder: string): Promise<{ port: number; close: () => void }> {
  const root = await fs.realpath(folder);
  const open = new Set<http.ServerResponse>();
  const server = http.createServer(async (req, res) => {
    // Another website can't reach this server under a name of its own.
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host ?? "")) return void res.writeHead(403).end();
    if (req.url === EVENTS) {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" }).write(":\n\n");
      open.add(res);
      req.on("close", () => open.delete(res));
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") return void res.writeHead(405).end();
    const url = req.url ?? "/";
    const page = (status: number, body: string) => res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }).end(`<!doctype html><meta name="viewport" content="width=device-width"><body style="font:16px system-ui;padding:2rem">${body}${RELOAD}`);
    try {
      const at = await resolveUrl(root, url);
      if (!at) return void page(404, `<h1>Not found</h1><p>${escape(url)} is not in this folder.</p>`);
      if ("dir" in at) {
        if (!url.split("?")[0].endsWith("/")) return void res.writeHead(302, { Location: `${url.split("?")[0]}/` }).end();
        const names = (await fs.readdir(at.dir, { withFileTypes: true })).filter((d) => !d.name.startsWith(".") && d.name !== "node_modules");
        return void page(200, `<h1>${escape(url)}</h1><ul>${names.map((d) => { const n = d.name + (d.isDirectory() ? "/" : ""); return `<li><a href="${encodeURIComponent(d.name)}${d.isDirectory() ? "/" : ""}">${escape(n)}</a>`; }).join("")}</ul>`);
      }
      const type = TYPES[path.extname(at.file).slice(1).toLowerCase()] ?? "application/octet-stream";
      const headers = { "Content-Type": /^(text|application\/(json|xml))/.test(type) ? `${type}; charset=utf-8` : type, "Cache-Control": "no-store" };
      if (type === "text/html") {
        const html = await fs.readFile(at.file, "utf8");
        const end = html.toLowerCase().lastIndexOf("</body>");
        return void res.writeHead(200, headers).end(end < 0 ? html + RELOAD : html.slice(0, end) + RELOAD + html.slice(end));
      }
      const { size } = await fs.stat(at.file);
      const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? ""); // videos ask for parts
      if (range && (range[1] || range[2])) {
        const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
        const stop = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
        if (start > stop) return void res.writeHead(416, { "Content-Range": `bytes */${size}` }).end();
        res.writeHead(206, { ...headers, "Content-Range": `bytes ${start}-${stop}/${size}`, "Content-Length": stop - start + 1, "Accept-Ranges": "bytes" });
        return void createReadStream(at.file, { start, end: stop }).on("error", () => res.destroy()).pipe(res);
      }
      res.writeHead(200, { ...headers, "Content-Length": size, "Accept-Ranges": "bytes" });
      createReadStream(at.file).on("error", () => res.destroy()).pipe(res);
    } catch {
      if (res.headersSent) res.destroy();
      else res.writeHead(500).end();
    }
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = (name: string | null) => {
    if (name && /(^|[/\\])(\.|node_modules)/.test(name)) return;
    clearTimeout(timer);
    timer = setTimeout(() => open.forEach((r) => r.write("data: 1\n\n")), 120); // one refresh for a burst of saves
  };
  const watcher = watch(root, { recursive: true }, (_e, name) => refresh(name));
  watcher.on("error", () => {});
  // VS Code's usual port when it is free, so the address stays the same from day to day.
  const port = await new Promise<number>((ok, no) => {
    const listen = (p: number) => server.once("error", (e: NodeJS.ErrnoException) => (e.code === "EADDRINUSE" && p ? listen(p < 5510 ? p + 1 : 0) : no(e))).listen(p, "127.0.0.1", () => { server.removeAllListeners("error"); ok((server.address() as { port: number }).port); });
    listen(5500);
  });
  return { port, close: () => { watcher.close(); clearTimeout(timer); open.forEach((r) => r.end()); server.close(); server.closeAllConnections(); } };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  serve(process.argv[2] ?? ".").then(({ port }) => console.log(`Live at http://127.0.0.1:${port}/\nPages refresh by themselves when you save.`), (e: Error) => { console.error(`Go Live could not start: ${e.message}`); process.exit(1); });
}
