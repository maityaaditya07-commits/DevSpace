"use client";
import { useCallback, useEffect, useState } from "react";
import { Icon } from "@/components/Icons";
import type { DevState, LocalClient, Project } from "@/lib/local/client";

export type Dev = { state: DevState | null; project: Project | null; error: string; start: (script?: string) => Promise<void>; stop: () => Promise<void>; refresh: () => void };

/** The folder's dev server: state polled from the service (quickly while starting). */
export function useDevServer(client: LocalClient | null, root: string | null): Dev {
  const [state, setState] = useState<DevState | null>(null);
  const [project, setProject] = useState<Project | null>(null);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    if (!client || !root) return;
    let live = true;
    client.devStatus(root).then((s) => { if (live) setState(s); }, () => {});
    const find = () => client.devProject(root).then((p) => { if (live) setProject(p); }, () => { if (live) again = setTimeout(find, 3000); }); // the service may just be restarting
    let again: ReturnType<typeof setTimeout> | undefined;
    void find();
    return () => { live = false; clearTimeout(again); };
  }, [client, root, tick]);
  const active = state?.state === "starting" || state?.state === "running";
  useEffect(() => {
    if (!client || !root || !active) return;
    const t = setInterval(() => void client.devStatus(root).then(setState, () => {}), state?.state === "starting" ? 700 : 4000);
    return () => clearInterval(t);
  }, [client, root, active, state?.state]);
  const start = useCallback(async (script?: string) => {
    if (!client || !root) return;
    setError("");
    try {
      setState(await client.devStart(root, script));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [client, root]);
  const stop = useCallback(async () => {
    if (!client || !root) return;
    try {
      setState(await client.devStop(root));
      setTimeout(refresh, 800);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [client, root, refresh]);
  return { state, project, error, start, stop, refresh };
}

const LOOPBACK = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):\d+\//;
const btn = "grid size-7 place-items-center rounded text-muted hover:bg-surface hover:text-fg disabled:opacity-40";

/**
 * The project's real dev server in a frame. It runs on its own address (another origin than DevSpace), so it can't
 * read DevSpace's data; an address equal to DevSpace's own is never framed.
 */
export default function LivePreview({ client, root, dev, page, onShowTerminal }: { client: LocalClient; root: string; dev: Dev; page: { path: string; seq: number } | null; onShowTerminal: () => void }) {
  const s = dev.state;
  const [path, setPath] = useState("/");
  const [reload, setReload] = useState(0);
  const [asked, setAsked] = useState(0);
  if (page && page.seq !== asked) { // Go Live on another page
    setAsked(page.seq);
    setPath(page.path);
  }
  const [probe, setProbe] = useState<{ ok: boolean; error?: string; status?: number } | null>(null);
  const url = s?.url && LOOPBACK.test(s.url) ? s.url : null;
  const sameOrigin = url && typeof window !== "undefined" ? new URL(url).origin === window.location.origin : false;
  const target = url ? new URL(path || "/", url).toString() : null;

  useEffect(() => {
    if (!url) return;
    let live = true;
    const check = () => client.devProbe(root).then((p) => { if (live) setProbe(p); }, () => {});
    void check();
    const t = setInterval(check, 5000);
    return () => { live = false; clearInterval(t); };
  }, [client, root, url, reload]);

  const running = s?.state === "running" || s?.state === "starting";
  return (
    <div className="flex min-h-0 flex-1 flex-col text-[13px]">
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-line px-2">
        {running ? (
          <button onClick={() => void dev.stop()} className={btn} title="Stop the dev server" aria-label="Stop the dev server"><span className="size-2.5 rounded-sm bg-red-500" /></button>
        ) : (
          <button onClick={() => void dev.start()} disabled={!dev.project?.suggested} className={btn} title={dev.project?.suggested ? `Start: ${dev.project.suggested}` : "No start command found"} aria-label="Start the dev server"><Icon name="arrowUp" className="size-4 rotate-90 text-nv-text" /></button>
        )}
        <button onClick={() => setReload((n) => n + 1)} disabled={!url} className={btn} title="Refresh" aria-label="Refresh preview"><Icon name="retry" className="size-3.5" /></button>
        <form onSubmit={(e) => { e.preventDefault(); setReload((n) => n + 1); }} className="flex h-6 min-w-0 flex-1 items-center rounded border border-line bg-bg px-2 focus-within:border-nv">
          <span className="shrink-0 text-faint">{url ? url.replace(/\/$/, "") : "No server"}</span>
          <input value={path} onChange={(e) => setPath(e.target.value.startsWith("/") ? e.target.value : `/${e.target.value}`)} disabled={!url} aria-label="Preview path" className="min-w-0 flex-1 bg-transparent outline-none" />
        </form>
        <a href={target ?? undefined} target="_blank" rel="noreferrer" aria-disabled={!target} className={`${btn} ${target ? "" : "pointer-events-none opacity-40"}`} title="Open in a new tab"><Icon name="external" className="size-3.5" /></a>
        <button onClick={onShowTerminal} className={btn} title="Show the server's terminal" aria-label="Show the server's terminal"><Icon name="terminal" className="size-3.5" /></button>
      </div>

      {dev.error && <p className="border-b border-line px-3 py-1.5 text-xs text-danger">{dev.error}</p>}
      {url && probe && !probe.ok && <p className="border-b border-line bg-surface px-3 py-1.5 text-xs text-warn">{probe.error ?? `The server answered with ${probe.status}.`}</p>}

      {target && !sameOrigin ? (
        <iframe
          key={`${target}:${reload}`}
          src={target}
          title="Live preview"
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"
          className="min-h-0 flex-1 bg-white"
        />
      ) : target && sameOrigin ? (
        <Center>This server uses the same address as DevSpace, so it can&apos;t be shown inside it safely. <a href={target} target="_blank" rel="noreferrer" className="text-nv-text underline">Open it in a new tab</a>.</Center>
      ) : s?.state === "starting" ? (
        <Center>
          <p className="shimmer">Starting {s.command}…</p>
          {s.output && <Output text={s.output} />}
        </Center>
      ) : s?.state === "failed" || s?.state === "exited" ? (
        <Center>
          <p className={s.state === "failed" ? "text-danger" : "text-muted"}>{s.state === "failed" ? `The dev server stopped with an error (exit ${s.code ?? "?"}).` : "The dev server stopped."}</p>
          {s.output && <Output text={s.output} />}
          <button onClick={() => void dev.start()} className="mt-3 rounded bg-nv px-3 py-1 font-medium text-on-nv">Start again</button>
        </Center>
      ) : (
        <Center>
          {dev.project?.suggested ? (
            <>
              <p className="text-muted">{dev.project.framework ? `${dev.project.framework} project. ` : ""}Start the dev server to preview it.</p>
              <button onClick={() => void dev.start()} className="mt-3 rounded bg-nv px-3 py-1.5 font-medium text-on-nv">{dev.project.staticSite ? "Go Live" : `Run ${dev.project.suggested}`}</button>
              {dev.project.scripts.length > 1 && (
                <p className="mt-3 flex flex-wrap justify-center gap-1.5 text-xs">
                  {dev.project.scripts.slice(0, 8).map((x) => <button key={x.name} onClick={() => void dev.start(x.name)} title={x.command} className="rounded border border-line px-2 py-0.5 text-muted hover:border-nv hover:text-fg">{x.name}</button>)}
                </p>
              )}
            </>
          ) : (
            <p className="text-muted">{!dev.project ? "Looking at the project…" : "No dev or start script in package.json and no index.html, so there is nothing to start. Run your server in the terminal and DevSpace will not guess its address."}</p>
          )}
        </Center>
      )}
    </div>
  );
}

const Center = ({ children }: { children: React.ReactNode }) => <div className="grid min-h-0 flex-1 place-items-center overflow-y-auto p-6 text-center"><div className="w-full max-w-xl">{children}</div></div>;
const Output = ({ text }: { text: string }) => <pre className="mt-3 max-h-64 overflow-auto rounded border border-line bg-code p-3 text-left font-mono text-xs leading-5">{text.split("\n").slice(-40).join("\n")}</pre>;
