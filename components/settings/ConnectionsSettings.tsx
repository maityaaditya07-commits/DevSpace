"use client";
import { useState } from "react";
import { Icon } from "@/components/Icons";
import { forgetEndpoint } from "@/lib/availability";
import { cleanUrl, endpointId, listedModels, MODEL_NAME, PRESETS, type Endpoint } from "@/lib/connections";
import type { Model } from "@/lib/models";
import { useServerInfo } from "@/lib/server-info";
import { useConnections, type Connections } from "@/lib/settings";
import { streamChat } from "@/lib/stream";

const input = "h-10 w-full rounded-lg border border-line bg-bg px-3 text-[15px] outline-none transition-colors focus:border-nv";
const button = "h-9 rounded-lg border border-line px-4 text-sm font-medium transition-colors hover:border-faint disabled:opacity-40";
const Label = ({ children, htmlFor }: { children: React.ReactNode; htmlFor?: string }) => <label htmlFor={htmlFor} className="block text-sm text-muted">{children}</label>;

/** Sends one tiny message and stops at the first word: proves the model answers, not only that the URL exists. */
async function test(model: Model, conn: Connections): Promise<string> {
  const ctrl = new AbortController();
  try {
    for await (const chunk of streamChat({ model, conn, signal: ctrl.signal, messages: [{ role: "user", content: "Reply with the word: ok" }] })) {
      void chunk;
      ctrl.abort();
      return "Connected.";
    }
    return "Connected (empty reply).";
  } catch (e) {
    return ctrl.signal.aborted ? "Connected." : (e as Error).message;
  }
}

/** Lists the models an OpenAI-compatible endpoint offers. From the browser, like every call to it. */
async function findModels(url: string, key: string): Promise<string[]> {
  let res: Response;
  try {
    res = await fetch(`${url}/models`, { headers: key ? { Authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(8000) });
  } catch {
    throw new Error("Can't reach it from the browser. It may be offline, or block requests from web pages (CORS).");
  }
  if (res.status === 401 || res.status === 403) throw new Error("The key was refused.");
  if (!res.ok) throw new Error(`It answered ${res.status}. You can still type model names below.`);
  const models = listedModels(await res.json().catch(() => null));
  if (!models.length) throw new Error("It listed no models. Type the model names below.");
  return models;
}

export default function ConnectionsSettings() {
  const [conn, update] = useConnections();
  const server = useServerInfo();
  const [status, setStatus] = useState<Record<string, string>>({});
  const run = async (name: string, model: Model) => {
    setStatus((s) => ({ ...s, [name]: "Testing…" }));
    const result = await test(model, conn);
    setStatus((s) => ({ ...s, [name]: result }));
  };
  const note = (name: string) => status[name] && <span role="status" className={`text-sm ${status[name] === "Connected." ? "text-nv-text" : "text-muted"}`}>{status[name]}</span>;
  const nvidiaCount = server?.nvidiaModels.length ?? 0;

  return (
    <div className="space-y-8">
      <section className="space-y-2">
        <h3 className="font-medium">NVIDIA</h3>
        {server === null ? (
          <p className="text-sm text-muted">Checking this server…</p>
        ) : server.nvidia ? (
          <p className="text-sm text-muted">
            Ready, nothing to set up: NVIDIA models run on this DevSpace server&apos;s key.{nvidiaCount ? ` ${nvidiaCount} chat models from NVIDIA's catalog are in the model menu.` : ""} Models NVIDIA can&apos;t serve right now are dimmed there.
          </p>
        ) : (
          <p className="text-sm text-muted">This DevSpace server has no NVIDIA key, so NVIDIA models are dimmed. Whoever runs the server can add <code className="font-mono">NVIDIA_API_KEY</code> to its environment.</p>
        )}
      </section>

      <section className="space-y-3">
        <h3 className="font-medium">Gemini (optional)</h3>
        <p className="text-sm text-muted">The free default works without this. Add your own key to use your own quota instead of the shared one.</p>
        <div className="space-y-1.5">
          <Label htmlFor="gemini-key">Your Gemini key</Label>
          <input id="gemini-key" className={input} type="password" placeholder="AIza…" value={conn.geminiKey} onChange={(e) => update({ geminiKey: e.target.value })} />
        </div>
        <div className="flex items-center gap-3">
          <button className={button} onClick={() => run("gemini", { id: "gemini-3.5-flash-lite", label: "", provider: "gemini", note: "" })}>Test connection</button>
          {note("gemini")}
        </div>
      </section>

      <section className="space-y-3">
        <h3 className="font-medium">Your own models</h3>
        <p className="text-sm text-muted">
          Any service or program that speaks the OpenAI chat format: cloud services (OpenRouter, Groq, Together AI and others) or a server on this computer (LM Studio, llama.cpp, vLLM). Its models join the model menu in Chat, Cowork and Code. Calls go straight from this browser, so keys stay here and the service must allow requests from web pages (CORS).
        </p>
        {conn.endpoints.length > 0 && (
          <ul className="space-y-2">
            {conn.endpoints.map((e) => (
              <EndpointRow
                key={e.id}
                e={e}
                status={note(e.id)}
                onTest={() => e.models[0] && run(e.id, { id: e.models[0], label: "", provider: "custom", note: "", endpoint: e.id })}
                onChange={(next) => { forgetEndpoint(e.id); update({ endpoints: conn.endpoints.map((x) => (x.id === e.id ? next : x)) }); }}
                onRemove={() => { forgetEndpoint(e.id); update({ endpoints: conn.endpoints.filter((x) => x.id !== e.id) }); }}
              />
            ))}
          </ul>
        )}
        <AddEndpoint taken={conn.endpoints.map((e) => e.id)} onAdd={(e) => update({ endpoints: [...conn.endpoints, e] })} />
      </section>
    </div>
  );
}

function EndpointRow({ e, status, onTest, onChange, onRemove }: { e: Endpoint; status: React.ReactNode; onTest: () => void; onChange: (e: Endpoint) => void; onRemove: () => void }) {
  const [editing, setEditing] = useState(false);
  return (
    <li className="space-y-2 rounded-xl border border-line p-3">
      <div className="flex items-center gap-2">
        <Icon name="plug" className="size-4 text-nv-text" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] font-medium">{e.name}</span>
          <span className="block truncate font-mono text-xs text-faint">{e.url}</span>
        </span>
        <span className="text-xs text-muted">{e.models.length} model{e.models.length === 1 ? "" : "s"}</span>
        <button className="h-8 rounded-lg px-2 text-sm text-muted hover:text-fg" onClick={() => setEditing((v) => !v)} aria-expanded={editing}>{editing ? "Done" : "Edit"}</button>
        <button className="h-8 rounded-lg px-2 text-sm text-muted hover:text-danger" onClick={onRemove} aria-label={`Remove ${e.name}`}>Remove</button>
      </div>
      {editing && <ModelChooser url={e.url} keyValue={e.key} chosen={e.models} onChosen={(models) => onChange({ ...e, models })} />}
      <div className="flex items-center gap-3">
        <button className={button} onClick={onTest} disabled={!e.models.length}>Test connection</button>
        {status}
      </div>
    </li>
  );
}

function AddEndpoint({ taken, onAdd }: { taken: string[]; onAdd: (e: Endpoint) => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [key, setKey] = useState("");
  const [models, setModels] = useState<string[]>([]);
  const clean = cleanUrl(url);
  const reset = () => { setOpen(false); setName(""); setUrl(""); setKey(""); setModels([]); };

  if (!open) return <button className={button} onClick={() => setOpen(true)}>Add a connection</button>;
  return (
    <div className="space-y-3 rounded-xl border border-line p-3">
      <div className="space-y-1.5">
        <p className="text-sm text-muted">Start from</p>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Presets">
          {PRESETS.map((p) => (
            <button key={p.name} onClick={() => { setName(p.name); setUrl(p.url); setModels([]); }} aria-pressed={url === p.url} className={`h-8 rounded-lg border px-2.5 text-sm transition-colors ${url === p.url ? "border-nv text-fg" : "border-line text-muted hover:text-fg"}`}>
              {p.name}{p.local ? " (this computer)" : ""}
            </button>
          ))}
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="ep-name">Name</Label>
          <input id="ep-name" className={input} value={name} onChange={(e) => setName(e.target.value)} placeholder="My server" maxLength={60} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="ep-url">Base URL</Label>
          <input id="ep-url" className={`${input} font-mono text-sm`} value={url} onChange={(e) => { setUrl(e.target.value); setModels([]); }} placeholder="https://example.com/v1" />
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="ep-key">Key (if the service needs one)</Label>
        <input id="ep-key" className={input} type="password" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" />
      </div>
      {url && !clean && <p className="text-sm text-danger">Enter an address starting with http:// or https://.</p>}
      {clean && <ModelChooser key={clean} url={clean} keyValue={key} chosen={models} onChosen={setModels} />}
      <div className="flex gap-2">
        <button className="h-9 rounded-lg bg-nv px-4 text-sm font-medium text-on-nv disabled:opacity-40" disabled={!clean || !models.length} onClick={() => { onAdd({ id: endpointId(name || "endpoint", taken), name: name.trim() || new URL(clean).host, url: clean, key: key.trim(), models }); reset(); }}>
          Add {models.length ? `${models.length} model${models.length === 1 ? "" : "s"}` : ""}
        </button>
        <button className={button} onClick={reset}>Cancel</button>
      </div>
    </div>
  );
}

/** Find the endpoint's models and tick the ones you want, or type names when it can't list them. */
function ModelChooser({ url, keyValue, chosen, onChosen }: { url: string; keyValue: string; chosen: string[]; onChosen: (m: string[]) => void }) {
  const [found, setFound] = useState<string[] | null>(null);
  const [msg, setMsg] = useState("");
  const [query, setQuery] = useState("");
  const [typed, setTyped] = useState("");
  const q = query.trim().toLowerCase();
  const list = (found ?? []).filter((m) => !q || m.toLowerCase().includes(q));
  const toggle = (m: string) => onChosen(chosen.includes(m) ? chosen.filter((x) => x !== m) : [...chosen, m]);
  const addTyped = () => {
    const names = typed.split(",").map((s) => s.trim()).filter((s) => MODEL_NAME.test(s));
    onChosen([...new Set([...chosen, ...names])]);
    setTyped("");
  };
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-3">
        <button className={button} onClick={async () => { setMsg("Asking for its models…"); try { const m = await findModels(url, keyValue.trim()); setFound(m); setMsg(`${m.length} models found. Tick the ones to show in the model menu.`); } catch (e) { setFound(null); setMsg((e as Error).message); } }}>Find models</button>
        {msg && <span role="status" className="text-sm text-muted">{msg}</span>}
      </div>
      {found && found.length > 8 && <input className={`${input} h-9 text-sm`} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={`Filter ${found.length} models`} aria-label="Filter found models" />}
      {found && (
        <ul className="max-h-48 space-y-0.5 overflow-y-auto rounded-lg border border-line p-1" aria-label="Models this connection offers">
          {list.map((m) => (
            <li key={m}>
              <label className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-sm hover:bg-surface">
                <input type="checkbox" checked={chosen.includes(m)} onChange={() => toggle(m)} className="accent-[var(--color-nv)]" />
                <span className="truncate font-mono text-[13px]">{m}</span>
              </label>
            </li>
          ))}
          {!list.length && <li className="px-2 py-1 text-sm text-faint">No model matches.</li>}
        </ul>
      )}
      <div className="flex gap-2">
        <input className={`${input} h-9 font-mono text-sm`} value={typed} onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addTyped()} placeholder="Or type model names, comma separated" aria-label="Model names" />
        <button className={button} onClick={addTyped} disabled={!typed.trim()}>Add</button>
      </div>
      {chosen.length > 0 && (
        <div className="flex flex-wrap gap-1.5" aria-label="Chosen models">
          {chosen.map((m) => (
            <span key={m} className="flex items-center gap-1 rounded-md bg-surface px-2 py-0.5 font-mono text-[12px]">
              {m}
              <button onClick={() => toggle(m)} aria-label={`Remove ${m}`} className="text-faint hover:text-fg"><Icon name="x" className="size-3" /></button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
