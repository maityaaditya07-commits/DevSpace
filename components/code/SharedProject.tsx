"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useUser } from "@/lib/auth";
import { unpack, type Shared } from "@/lib/code/sharelink";
import { createWorkspace, openWorkspace, useWorkspacesReady } from "@/lib/workspace";
import { Brand } from "../Logo";
import Preview from "./Preview";

/** What a share link opens: the files to read, a preview that starts only when asked, and a copy to work on. */
export default function SharedProject() {
  const router = useRouter();
  const user = useUser();
  const ready = useWorkspacesReady();
  const [shared, setShared] = useState<Shared | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState("");
  const [running, setRunning] = useState(false);

  useEffect(() => {
    const read = () => {
      unpack(location.hash).then((s) => {
        setShared(s);
        setError("");
        setRunning(false);
        setOpen(["README.md", "index.html"].find((f) => f in s.files) ?? Object.keys(s.files)[0]);
      }, (e: Error) => setError(e.message));
    };
    read();
    window.addEventListener("hashchange", read);
    return () => { window.removeEventListener("hashchange", read); };
  }, []);

  const copy = () => {
    if (!shared) return;
    openWorkspace(createWorkspace(shared.title, shared.files));
    router.push("/code");
  };
  const page = shared ? (/\.html?$/i.test(open) ? open : "index.html" in shared.files ? "index.html" : null) : null;

  return (
    <main className="flex h-dvh flex-col bg-bg text-fg">
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-line px-4">
        <Link href="/" aria-label="DevSpace home"><Brand /></Link>
        <p className="min-w-0 flex-1 truncate text-sm text-muted">{shared?.title}</p>
        {shared && page && <button onClick={() => setRunning((v) => !v)} className="rounded-lg border border-line px-3 py-1.5 text-sm text-muted hover:text-fg">{running ? "Show code" : "Run the page"}</button>}
        {shared && (user ? <button onClick={copy} disabled={!ready} className="rounded-lg bg-nv px-3 py-1.5 text-sm font-medium text-on-nv hover:bg-nv-hover">Open a copy</button> : <Link href="/login" target="_blank" className="rounded-lg bg-nv px-3 py-1.5 text-sm font-medium text-on-nv hover:bg-nv-hover">Log in to edit a copy</Link>)}
      </header>
      <p className="shrink-0 border-b border-line px-4 py-1.5 text-xs text-faint">Made by whoever sent you this link, not by DevSpace. Don&apos;t type passwords or card numbers into it.</p>
      {error && <p role="alert" className="m-auto p-6 text-center text-muted">{error}</p>}
      {!error && !shared && <p className="m-auto text-sm text-faint">Opening…</p>}
      {shared && running && page && <Preview files={shared.files} page={page} />}
      {shared && !(running && page) && (
        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          <nav aria-label="Files" className="max-h-40 shrink-0 overflow-auto border-b border-line p-2 text-sm sm:max-h-none sm:w-60 sm:border-b-0 sm:border-r">
            {Object.keys(shared.files).sort().map((f) => (
              <button key={f} onClick={() => setOpen(f)} aria-current={f === open} className={`block w-full truncate rounded px-2 py-1 text-left ${f === open ? "bg-surface-2 text-fg" : "text-muted hover:text-fg"}`}>{f}</button>
            ))}
          </nav>
          <pre className="min-h-0 min-w-0 flex-1 overflow-auto p-4 font-mono text-[13px] leading-6">{shared.files[open]}</pre>
        </div>
      )}
    </main>
  );
}
