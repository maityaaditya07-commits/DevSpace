"use client";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState } from "react";
import { Icon, type IconName } from "./Icons";
import Modal from "./Modal";
import UserAvatar from "./UserAvatar";
import { deleteAccount, resizeAvatar, signOut, updateProfile, useUser } from "@/lib/auth";
import { addMemory, removeMemory, setMemoryBudget, updateMemory, useMemories, useMemoryBudget, type Memory, type MemoryKind } from "@/lib/memory";
import { MEMORY_KINDS, memoryIssues } from "@/lib/memory-core";
import { useProjects, type Project } from "@/lib/projects";
import ModelsSettings from "@/components/settings/ModelsSettings";
import ConnectionsSettings from "@/components/settings/ConnectionsSettings";
import ToolsSettings from "@/components/settings/ToolsSettings";
import ComputerSettings from "@/components/settings/ComputerSettings";
import { OFFLINE } from "@/lib/local/client";
import { detectOllamaModels, useConnections, useLocalClient } from "@/lib/settings";
import type { RootInfo } from "@/local/protocol";
import { writeUser } from "@/lib/store";
import { ACCENT_PRESETS, DEFAULT_ACCENT, useTheme } from "@/lib/theme";
import { useUserJson } from "@/lib/store";

export type SettingsTab = "account" | "appearance" | "memory" | "connections" | "models" | "tools" | "local";
const TABS: { id: SettingsTab; label: string; icon: IconName }[] = [
  { id: "account", label: "Account", icon: "user" },
  { id: "appearance", label: "Appearance", icon: "sun" },
  { id: "memory", label: "Memory", icon: "brain" },
  { id: "connections", label: "Connections", icon: "plug" },
  { id: "models", label: "Models", icon: "layers" },
  { id: "tools", label: "Tools", icon: "sliders" },
  { id: "local", label: "This computer", icon: "cpu" },
];

const input = "h-10 w-full rounded-lg border border-line bg-bg px-3 text-[15px] outline-none transition-colors focus:border-nv";
const button = "h-9 rounded-lg border border-line px-4 text-sm font-medium transition-colors hover:border-nv";
const Label = ({ children }: { children: React.ReactNode }) => <label className="block text-sm text-muted">{children}</label>;

function Account({ onClose }: { onClose: () => void }) {
  const user = useUser();
  const router = useRouter();
  const file = useRef<HTMLInputElement>(null);
  const [confirm, setConfirm] = useState("");
  if (!user) return null;

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-4">
        <UserAvatar user={user} size={64} />
        <div className="flex gap-2">
          <button className={button} onClick={() => file.current?.click()}>Upload photo</button>
          {user.avatar && <button className={button} onClick={() => updateProfile({ avatar: undefined })}>Remove</button>}
          <input
            ref={file}
            type="file"
            accept="image/*"
            hidden
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (f) updateProfile({ avatar: await resizeAvatar(f) });
              e.target.value = "";
            }}
          />
        </div>
      </div>
      <div className="space-y-1.5">
        <Label>Display name</Label>
        <input className={input} defaultValue={user.name} onBlur={(e) => e.target.value.trim() && updateProfile({ name: e.target.value.trim() })} aria-label="Display name" />
      </div>
      <p className="text-sm text-faint">Signed in as {user.email}</p>
      <div className="flex gap-2">
        <button className={button} onClick={() => { signOut(); onClose(); router.replace("/login"); }}>Sign in to another account</button>
        <button className={button} onClick={() => { signOut(); onClose(); router.replace("/"); }}>Log out</button>
      </div>
      <div className="space-y-3 rounded-xl border border-red-500/40 p-4">
        <p className="font-medium text-red-500">Delete account</p>
        <p className="text-sm text-muted">Removes your chats, projects, artifacts, memory and code sessions from this browser. Type <b>delete</b> to confirm.</p>
        <div className="flex gap-2">
          <input className={input} value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder="delete" aria-label="Type delete to confirm" />
          <button
            disabled={confirm !== "delete"}
            onClick={() => { onClose(); deleteAccount(); router.replace("/"); }}
            className="h-10 rounded-lg bg-red-600 px-4 text-sm font-medium text-white transition-opacity disabled:opacity-40"
          >
            Delete
          </button>
        </div>
      </div>
    </div>
  );
}

function Appearance() {
  const { theme, setTheme, accent, setAccent } = useTheme();
  const swatch = (dark: boolean) => (
    <span className={`mb-3 flex h-20 items-end gap-1.5 rounded-lg border p-2 ${dark ? "border-neutral-800 bg-black" : "border-neutral-200 bg-white"}`}>
      <span className={`h-full w-5 rounded ${dark ? "bg-neutral-800" : "bg-neutral-200"}`} />
      <span className="flex-1 space-y-1.5 pb-1">
        <span className={`block h-2 w-3/4 rounded ${dark ? "bg-neutral-700" : "bg-neutral-300"}`} />
        <span className="block h-2 w-1/2 rounded bg-nv" />
      </span>
    </span>
  );
  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2">
        {(["dark", "light"] as const).map((t) => (
          <button key={t} onClick={() => setTheme(t)} aria-pressed={theme === t} className={`rounded-xl border p-3 text-left transition-colors ${theme === t ? "border-nv" : "border-line hover:border-faint"}`}>
            {swatch(t === "dark")}
            <span className="font-medium">{t === "dark" ? "Dark theme" : "White theme"}</span>
            <span className="block text-sm text-faint">{t === "dark" ? "Dark surfaces with accent highlights" : "Clean white with accent highlights"}</span>
          </button>
        ))}
      </div>
      <div className="rounded-xl border border-line p-4">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div>
            <p className="font-medium">Accent colour</p>
            <p className="text-xs text-faint">Drives buttons, active indicators and keyword highlights</p>
          </div>
          {accent !== DEFAULT_ACCENT && (
            <button onClick={() => setAccent(DEFAULT_ACCENT)} className="text-xs text-muted hover:text-fg">Reset to NVIDIA green</button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {ACCENT_PRESETS.map((p) => (
            <button
              key={p.id}
              onClick={() => setAccent(p.color)}
              aria-pressed={accent === p.color}
              className={`flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs transition-colors ${accent === p.color ? "border-nv bg-surface-2 text-fg" : "border-line text-muted hover:text-fg"}`}
            >
              <span className="size-3 rounded-full" style={{ backgroundColor: p.color }} />
              {p.label}
            </button>
          ))}
          <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-line px-2.5 py-1.5 text-xs text-muted hover:text-fg">
            <input type="color" value={accent} onChange={(e) => setAccent(e.target.value)} aria-label="Custom accent colour" className="size-4 cursor-pointer border-0 bg-transparent p-0" />
            Custom
          </label>
        </div>
      </div>
    </div>
  );
}

function MemoryRow({ m, projects, issue, now }: { m: Memory; projects: Project[]; issue?: string; now: number }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(m.text);
  const [kind, setKind] = useState<MemoryKind>(m.kind);
  const [scope, setScope] = useState(m.projectId ?? "");
  const [problem, setProblem] = useState<{ reason: string; personal?: boolean } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const project = projects.find((p) => p.id === m.projectId);
  const days = m.expires ? Math.max(0, Math.ceil((m.expires - now) / 86_400_000)) : null;

  const saveEdit = (allowPersonal = false) => {
    const result = updateMemory(m.id, { text, kind, projectId: scope, allowPersonal });
    if (result.ok) {
      setEditing(false);
      setProblem(null);
    } else setProblem({ reason: result.reason, personal: !!result.personal });
  };

  if (editing) {
    return (
      <li className="space-y-2 rounded-xl border border-nv px-4 py-3">
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} aria-label="Memory text" className="w-full resize-y rounded-lg border border-line bg-bg px-3 py-2 text-[15px] outline-none focus:border-nv" />
        <div className="flex flex-wrap gap-2">
          <KindSelect value={kind} onChange={setKind} />
          <ScopeSelect value={scope} onChange={setScope} projects={projects} />
          <button onClick={() => saveEdit()} className="h-10 rounded-lg bg-nv px-4 text-sm font-medium text-black hover:bg-nv-hover">Save</button>
          <button onClick={() => { setEditing(false); setText(m.text); setKind(m.kind); setScope(m.projectId ?? ""); setProblem(null); }} className={button}>Cancel</button>
        </div>
        {problem && <Problem problem={problem} onConfirm={() => saveEdit(true)} />}
      </li>
    );
  }

  return (
    <li className="flex items-start gap-3 rounded-xl border border-line px-4 py-3">
      <div className="min-w-0 flex-1 space-y-1.5">
        <p className="break-words">{m.text}</p>
        <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
          <span className="rounded-full bg-surface px-2 py-0.5">{MEMORY_KINDS.find((k) => k.id === m.kind)?.label}</span>
          <span className="rounded-full bg-surface px-2 py-0.5">{project ? `Project: ${project.name}` : m.projectId ? "Deleted project" : "All chats"}</span>
          {days !== null && <span className="rounded-full bg-surface px-2 py-0.5">Expires in {days} day{days === 1 ? "" : "s"}</span>}
          {m.source === "assistant" && <span className="text-faint">suggested in chat</span>}
          {issue && <span className="rounded-full border border-red-500/40 px-2 py-0.5 text-red-500">{issue}</span>}
        </p>
      </div>
      <button onClick={() => updateMemory(m.id, { pinned: !m.pinned })} aria-pressed={m.pinned} aria-label={m.pinned ? "Unpin memory" : "Pin memory"} title={m.pinned ? "Pinned: always used when it fits the budget" : "Pin: always use this memory"} className={`transition-colors ${m.pinned ? "text-nv-text" : "text-faint hover:text-fg"}`}>
        <Icon name="pin" className="size-[18px]" />
      </button>
      <button onClick={() => setEditing(true)} aria-label="Edit memory" className="text-faint transition-colors hover:text-fg">
        <Icon name="pencil" className="size-[18px]" />
      </button>
      {confirmDelete ? (
        <span className="flex items-center gap-2 text-sm">
          <button onClick={() => removeMemory(m.id)} className="font-medium text-red-500">Delete</button>
          <button onClick={() => setConfirmDelete(false)} className="text-faint hover:text-fg">Keep</button>
        </span>
      ) : (
        <button onClick={() => setConfirmDelete(true)} aria-label="Delete memory" className="text-faint transition-colors hover:text-fg">
          <Icon name="trash" className="size-[18px]" />
        </button>
      )}
    </li>
  );
}

const select = "h-10 rounded-lg border border-line bg-bg px-3 text-[15px]";
function KindSelect({ value, onChange }: { value: MemoryKind; onChange: (k: MemoryKind) => void }) {
  return (
    <select aria-label="Memory type" value={value} onChange={(e) => onChange(e.target.value as MemoryKind)} className={select}>
      {MEMORY_KINDS.map((k) => <option key={k.id} value={k.id} title={k.hint}>{k.label}</option>)}
    </select>
  );
}
function ScopeSelect({ value, onChange, projects }: { value: string; onChange: (id: string) => void; projects: Project[] }) {
  return (
    <select aria-label="Where to use it" value={value} onChange={(e) => onChange(e.target.value)} className={select}>
      <option value="">All chats</option>
      {projects.map((p) => <option key={p.id} value={p.id}>Project: {p.name}</option>)}
    </select>
  );
}
function Problem({ problem, onConfirm }: { problem: { reason: string; personal?: boolean }; onConfirm: () => void }) {
  return (
    <p role="alert" className="flex flex-wrap items-center gap-3 text-sm text-red-500">
      {problem.reason}
      {problem.personal && <button type="button" onClick={onConfirm} className="rounded-lg border border-red-500/40 px-3 py-1 font-medium">Save anyway</button>}
    </p>
  );
}

function MemorySettings() {
  const memories = useMemories();
  const projects = useProjects();
  const budget = useMemoryBudget();
  const [text, setText] = useState("");
  const [kind, setKind] = useState<MemoryKind>("global");
  const [scope, setScope] = useState("");
  const [filter, setFilter] = useState<"all" | MemoryKind>("all");
  const [problem, setProblem] = useState<{ reason: string; personal?: boolean } | null>(null);
  const issues = useMemo(() => memoryIssues(memories), [memories]);
  const [now] = useState(() => Date.now());
  const shown = [...memories].filter((m) => filter === "all" || m.kind === filter).sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updated - a.updated);

  const add = (allowPersonal = false) => {
    const result = addMemory(kind, text, { projectId: scope, allowPersonal });
    if (result.ok) {
      setText("");
      setProblem(null);
    } else setProblem({ reason: result.reason, personal: !!result.personal });
  };

  return (
    <div className="space-y-5">
      <p className="text-sm text-muted">
        What the assistant may remember. Only memories relevant to a conversation are sent, pinned ones first, within the budget below. Suggestions from chats are saved only when you approve them. Incognito chats, and chats with memory switched off, never read or save memory.
      </p>
      <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); add(); }}>
        <input className={input} value={text} onChange={(e) => { setText(e.target.value); setProblem(null); }} placeholder="e.g. I prefer TypeScript and short answers" aria-label="New memory" />
        <div className="flex flex-wrap gap-2">
          <KindSelect value={kind} onChange={setKind} />
          <ScopeSelect value={scope} onChange={setScope} projects={projects} />
          <button className="h-10 rounded-lg bg-nv px-4 text-sm font-medium text-black hover:bg-nv-hover">Add</button>
        </div>
        {problem && <Problem problem={problem} onConfirm={() => add(true)} />}
      </form>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1" role="group" aria-label="Filter memories">
          {(["all", ...MEMORY_KINDS.map((k) => k.id)] as const).map((f) => (
            <button key={f} onClick={() => setFilter(f)} aria-pressed={filter === f} className={`h-8 rounded-lg px-3 text-sm transition-colors ${filter === f ? "bg-surface-2 text-fg" : "text-muted hover:text-fg"}`}>
              {f === "all" ? `All ${memories.length}` : MEMORY_KINDS.find((k) => k.id === f)?.label}
            </button>
          ))}
        </div>
        <label className="flex items-center gap-2 text-sm text-muted">
          Budget
          <input type="number" min={0} max={4000} step={50} value={budget} onChange={(e) => setMemoryBudget(Number(e.target.value))} aria-label="Memory token budget" className="h-8 w-20 rounded-lg border border-line bg-bg px-2 text-[15px]" />
          tokens
        </label>
      </div>
      <ul className="space-y-2">
        {shown.length === 0 && <li className="text-sm text-faint">{memories.length ? "No memories of this type." : "Nothing saved yet."}</li>}
        {shown.map((m) => <MemoryRow key={`${m.id}:${m.updated}`} m={m} projects={projects} issue={issues.get(m.id)} now={now} />)}
      </ul>
    </div>
  );
}

function LocalService() {
  const [conn, update] = useConnections();
  const client = useLocalClient();
  const [status, setStatus] = useState("");
  const [roots, setRoots] = useState<RootInfo[] | null>(null);
  async function check() {
    setStatus("Checking…");
    setRoots(null);
    if (!client) return setStatus("Add the access token first.");
    if (!(await client.health())) return setStatus(OFFLINE);
    try {
      setRoots(await client.roots());
      setStatus("Connected.");
    } catch (e) {
      setStatus((e as Error).message);
    }
  }
  return (
    <section className="space-y-4">
      <h3 className="font-medium">DevSpace local service</h3>
      <p className="text-sm text-muted">
        Lets Code open real project folders on this computer. Run <code className="rounded bg-surface px-1.5 py-0.5">npm run local</code> in the DevSpace folder and paste the token it prints.
        It only touches folders you approve, refuses credential files to the agent, and moves deleted files to a trash you can restore from.
      </p>
      <div className="space-y-1.5">
        <Label>Service address</Label>
        <input className={input} value={conn.serviceUrl} onChange={(e) => update({ serviceUrl: e.target.value })} aria-label="Service address" />
      </div>
      <div className="space-y-1.5">
        <Label>Access token</Label>
        <input className={input} type="password" value={conn.serviceToken} onChange={(e) => update({ serviceToken: e.target.value.trim() })} aria-label="Access token" placeholder="Printed by npm run local" />
      </div>
      <div className="flex items-center gap-3">
        <button className={button} onClick={check}>Check connection</button>
        <span className={`text-sm ${status === "Connected." ? "text-nv-text" : "text-muted"}`}>{status}</span>
      </div>
      {roots && (
        <div className="space-y-2">
          <Label>Approved folders</Label>
          {roots.length === 0 && <p className="text-sm text-faint">None yet. Open a folder from Code.</p>}
          <ul className="space-y-1.5">
            {roots.map((r) => (
              <li key={r.id} className="flex items-center gap-3 rounded-lg border border-line px-3 py-2 text-sm">
                <span className="min-w-0 flex-1 truncate font-mono" title={r.path}>{r.path}</span>
                {!r.watching && <span className="text-xs text-faint" title={r.watchError}>re-checks for changes</span>}
                <button onClick={async () => { await client?.forget(r.id).catch(() => {}); setRoots((x) => x?.filter((y) => y.id !== r.id) ?? null); }} className="text-faint hover:text-fg">Remove</button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

function Local() {
  const [conn, update] = useConnections();
  const detected = useUserJson<string[]>("ollama-models", []);
  const [status, setStatus] = useState("");
  return (
    <div className="space-y-8">
    <LocalService />
    <ComputerSettings />
    <section className="space-y-4">
      <h3 className="font-medium">Local models (Ollama)</h3>
      <p className="text-sm text-muted">Run models on this computer with Ollama. Start it with <code className="rounded bg-surface px-1.5 py-0.5">OLLAMA_ORIGINS=* ollama serve</code> so the browser is allowed to talk to it.</p>
      <div className="space-y-1.5">
        <Label>Server address</Label>
        <input className={input} value={conn.localUrl} onChange={(e) => update({ localUrl: e.target.value })} aria-label="Server address" />
      </div>
      <div className="flex items-center gap-3">
        <button
          className={button}
          onClick={async () => {
            setStatus("Looking…");
            try {
              const found = await detectOllamaModels(conn.localUrl);
              writeUser("ollama-models", found);
              setStatus(found.length ? `Found ${found.length} model${found.length > 1 ? "s" : ""}.` : "Connected, but no models are installed (try ollama pull qwen3:4b).");
            } catch {
              setStatus("Couldn't reach Ollama. Is it running with OLLAMA_ORIGINS set?");
            }
          }}
        >
          Detect models
        </button>
        <span className="text-sm text-muted">{status}</span>
      </div>
      <ul className="flex flex-wrap gap-2">
        {detected.map((m) => <li key={m} className="rounded-full border border-line px-3 py-1 text-sm">{m}</li>)}
      </ul>
    </section>
    </div>
  );
}

export default function SettingsModal({ initial, onClose }: { initial: SettingsTab; onClose: () => void }) {
  const [tab, setTab] = useState<SettingsTab>(initial);
  return (
    <Modal title="Settings" onClose={onClose} wide>
      <div className="flex items-center justify-between border-b border-line px-5 py-3">
        <h2 className="font-serif text-2xl">Settings</h2>
        <button onClick={onClose} aria-label="Close settings" className="grid size-8 place-items-center rounded-lg text-muted hover:bg-surface hover:text-fg">
          <Icon name="x" className="size-[18px]" />
        </button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
        <nav aria-label="Settings sections" className="flex shrink-0 gap-1 overflow-x-auto border-b border-line p-2 sm:w-52 sm:flex-col sm:border-b-0 sm:border-r">
          {TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              aria-current={tab === t.id}
              className={`flex items-center gap-2.5 whitespace-nowrap rounded-lg px-3 py-2 text-[15px] transition-colors ${tab === t.id ? "bg-surface-2 text-fg" : "text-muted hover:bg-surface hover:text-fg"}`}
            >
              <Icon name={t.icon} className="size-[18px]" /> {t.label}
            </button>
          ))}
        </nav>
        <div className="min-h-0 flex-1 overflow-y-auto p-5 sm:min-h-[26rem]">
          {tab === "account" && <Account onClose={onClose} />}
          {tab === "appearance" && <Appearance />}
          {tab === "memory" && <MemorySettings />}
          {tab === "connections" && <ConnectionsSettings />}
          {tab === "models" && <ModelsSettings />}
          {tab === "tools" && <ToolsSettings />}
          {tab === "local" && <Local />}
        </div>
      </div>
    </Modal>
  );
}
