"use client";
import { useCallback, useEffect, useState } from "react";
import type { ComputerSettings as Settings, ComputerStatus } from "@/lib/local/client";
import { useLocalClient } from "@/lib/settings";

const box = "w-full rounded-lg border border-line bg-bg px-3 py-2 font-mono text-sm outline-none focus:border-faint";
const button = "h-9 rounded-lg border border-line px-3 text-sm transition-colors hover:border-faint disabled:opacity-40";
const lines = (s: string) => s.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);

/** What the agent may control outside DevSpace: its own browser window and approved Mac apps. You set this; the agent can't. */
export default function ComputerSettings() {
  const client = useLocalClient();
  const [status, setStatus] = useState<ComputerStatus | null>(null);
  const [apps, setApps] = useState<{ name: string; approved: boolean; blocked: boolean }[] | null>(null);
  const [activity, setActivity] = useState<Record<string, unknown>[]>([]);
  const [draft, setDraft] = useState<{ allow: string; block: string } | null>(null);
  const [note, setNote] = useState("");

  const refresh = useCallback(async () => {
    if (!client) return;
    try {
      const s = await client.computerStatus();
      setStatus(s);
      setDraft((d) => d ?? { allow: s.settings.browserAllow.join("\n"), block: s.settings.browserBlock.join("\n") });
      setActivity(await client.computerActivity(60));
      if (s.desktop.available) setApps(await client.desktopApps().catch((e: Error) => { setNote(e.message); return []; }));
    } catch (e) {
      setNote((e as Error).message);
    }
  }, [client]);

  useEffect(() => {
    let live = true;
    if (client) {
      client.computerStatus().then((s) => {
        if (!live) return;
        setStatus(s);
        setDraft({ allow: s.settings.browserAllow.join("\n"), block: s.settings.browserBlock.join("\n") });
        void client.computerActivity(60).then((a) => { if (live) setActivity(a); }, () => {});
        if (s.desktop.available) void client.desktopApps().then((a) => { if (live) setApps(a); }, (e: Error) => { if (live) setNote(e.message); });
      }, (e: Error) => { if (live) setNote(e.message); });
    }
    return () => { live = false; };
  }, [client]);

  if (!client) return <p className="text-sm text-muted">Connect the local service above to let the agent use a browser or apps on this computer.</p>;
  if (!status) return <p className="text-sm text-muted">{note || "Checking…"}</p>;

  const save = async (patch: Partial<Settings>) => {
    try {
      const settings = await client.computerSettings(patch);
      setStatus({ ...status, settings });
      setNote("Saved.");
    } catch (e) {
      setNote((e as Error).message);
    }
  };
  const toggleApp = (name: string, on: boolean) => {
    const next = on ? [...status.settings.desktopApps, name] : status.settings.desktopApps.filter((a) => a.toLowerCase() !== name.toLowerCase());
    setApps((list) => list?.map((a) => (a.name === name ? { ...a, approved: on } : a)) ?? null);
    void save({ desktopApps: next });
  };

  return (
    <div className="space-y-6">
      <section className="space-y-2">
        <div className="flex items-center gap-3">
          <h3 className="flex-1 font-medium">Browser</h3>
          <span className={`text-sm ${status.browser.running ? "text-nv-text" : "text-faint"}`}>{status.browser.running ? "Running" : status.browser.available ? "Starts when the agent needs it" : "Not available"}</span>
          <button className={button} onClick={() => void client.computerStop().then(refresh, (e: Error) => setNote(e.message))}>Stop</button>
        </div>
        <p className="text-sm text-muted">The agent gets its own visible browser window with an empty profile: none of your sign-ins, cookies or saved passwords. It never types into password fields, and anything that submits, sends, pays or deletes waits for your approval.</p>
        {draft && (
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-sm">
              <span className="text-muted">Only these sites (empty: any site)</span>
              <textarea className={box} rows={4} value={draft.allow} onChange={(e) => setDraft({ ...draft, allow: e.target.value })} placeholder={"example.com\n*.wikipedia.org"} aria-label="Allowed sites" />
            </label>
            <label className="space-y-1 text-sm">
              <span className="text-muted">Never these sites</span>
              <textarea className={box} rows={4} value={draft.block} onChange={(e) => setDraft({ ...draft, block: e.target.value })} placeholder="bank.example.com" aria-label="Blocked sites" />
            </label>
            <button className={`${button} sm:col-span-2 sm:justify-self-start`} onClick={() => void save({ browserAllow: lines(draft.allow), browserBlock: lines(draft.block) })}>Save sites</button>
          </div>
        )}
      </section>

      <section className="space-y-2">
        <h3 className="font-medium">Apps on this Mac</h3>
        {!status.desktop.available ? (
          <p className="text-sm text-muted">{status.desktop.reason ?? "Not available."}</p>
        ) : (
          <>
            <p className="text-sm text-muted">The agent can read the windows of apps you tick here and, with your approval for each action, press their buttons or fill their fields. System Settings, terminals, Finder and password apps are never allowed. macOS must allow the program running the service under Privacy &amp; Security › Accessibility.</p>
            {apps && apps.length === 0 && <p className="text-sm text-faint">No apps with windows are running.</p>}
            <ul className="divide-y divide-line rounded-xl border border-line">
              {apps?.map((a) => (
                <li key={a.name} className="flex items-center gap-3 px-3 py-2 text-sm">
                  <input type="checkbox" className="accent-nv" checked={a.approved} disabled={a.blocked} onChange={(e) => toggleApp(a.name, e.target.checked)} aria-label={`Allow the agent to use ${a.name}`} />
                  <span className="flex-1">{a.name}</span>
                  {a.blocked && <span className="text-xs text-faint">never allowed</span>}
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <section className="space-y-2">
        <div className="flex items-center">
          <h3 className="flex-1 font-medium">Activity</h3>
          <button className={button} onClick={() => void refresh()}>Refresh</button>
        </div>
        {activity.length === 0 ? <p className="text-sm text-faint">Nothing yet.</p> : (
          <ul className="max-h-64 overflow-y-auto font-mono text-xs">
            {activity.map((e, i) => (
              <li key={i} className="flex gap-2 py-0.5">
                <span className="shrink-0 text-faint">{new Date(String(e.at)).toLocaleTimeString()}</span>
                <span className="w-32 shrink-0 text-muted">{String(e.op)}</span>
                <span className="w-12 shrink-0 text-faint">{String(e.actor ?? "")}</span>
                <span className="min-w-0 flex-1 truncate">{String(e.url ?? e.element ?? e.control ?? e.app ?? e.what ?? "")}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      {note && <p role="status" className="text-sm text-muted">{note}</p>}
    </div>
  );
}
