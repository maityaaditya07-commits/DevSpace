"use client";
import { memoryFs } from "@/lib/code/fs";
import { codeImplementations } from "@/lib/code/tools";
import { CATALOG, grantsFor, MODE_TOOLS } from "@/lib/tools/catalog";
import { coworkBaseImplementations } from "@/lib/tools/cowork";
import { setToolGrants, useToolGrants, useToolLog } from "@/lib/tools/log";
import type { ToolMode } from "@/lib/tools/types";

// Tools that have an executor somewhere (derived from the executors, not listed by hand).
const BUILT = new Set([...Object.keys(codeImplementations({ fs: memoryFs(() => ({})) })), ...Object.keys(coworkBaseImplementations()), "list_files", "read_file", "search"]);
const RISK: Record<string, string> = { read: "reads", write: "changes things", destructive: "can delete", external: "acts outside DevSpace" };
const NEEDS: Record<string, string> = { "local-service": "the local service", network: "the network", "browser-automation": "browser automation" };
const MODES: { id: ToolMode; label: string; hint: string }[] = [
  { id: "chat", label: "Chat", hint: "Optional research only." },
  { id: "cowork", label: "Cowork", hint: "Research, documents, and the files of a folder you attach to a task." },
  { id: "code", label: "Code", hint: "Files, terminal, Git, project inspection and tests." },
];

/** Which tools each mode's agent gets (never more than the mode allows), and what ran recently. */
export default function ToolsSettings() {
  const grants = useToolGrants();
  const log = useToolLog();
  return (
    <div className="space-y-8">
      {MODES.map((m) => {
        const on = new Set(grantsFor(m.id, grants[m.id] ?? null));
        return (
          <section key={m.id} className="space-y-2">
            <h3 className="font-medium">{m.label}</h3>
            <p className="text-sm text-muted">{m.hint} Turn tools off here; a mode never gets tools outside its list.</p>
            <ul className="divide-y divide-line rounded-xl border border-line">
              {MODE_TOOLS[m.id].allowed.map((name) => {
                const def = CATALOG.find((d) => d.name === name)!;
                return (
                  <li key={name} className="flex items-start gap-3 px-3 py-2 text-sm">
                    <input
                      type="checkbox"
                      className="mt-1 accent-nv"
                      aria-label={`${name} in ${m.label}`}
                      checked={on.has(name)}
                      onChange={(e) => setToolGrants(m.id, [...on].filter((x) => x !== name).concat(e.target.checked ? [name] : []))}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="font-mono text-[13px]">{name}</span>
                      {!BUILT.has(name) && <span className="ml-2 text-xs text-faint">not built yet: never offered to the agent</span>}
                      <span className="block text-xs text-muted">{def.description}</span>
                      <span className="block text-xs text-faint">{RISK[def.risk]} · stops after {Math.round(def.timeoutMs / 1000)} s{def.requires.length ? ` · needs ${def.requires.map((r) => NEEDS[r]).join(", ")}` : ""}</span>
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
      <section className="space-y-2">
        <h3 className="font-medium">Recent tool runs</h3>
        {log.length === 0 && <p className="text-sm text-faint">Nothing yet.</p>}
        <ul className="max-h-72 overflow-y-auto font-mono text-xs">
          {log.slice(0, 150).map((r) => (
            <li key={r.id} className="flex gap-2 py-0.5">
              <span className="shrink-0 text-faint">{new Date(r.startedAt).toLocaleTimeString()}</span>
              <span className="w-14 shrink-0 text-muted">{r.mode}</span>
              <span className="w-32 shrink-0 truncate">{r.tool}</span>
              <span className={`w-20 shrink-0 ${r.status === "ok" ? "text-nv-text" : "text-red-500"}`}>{r.status}</span>
              <span className="w-14 shrink-0 text-faint">{r.durationMs} ms</span>
              <span className="min-w-0 flex-1 truncate text-muted" title={r.error ?? r.input}>{r.error ?? r.input}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
