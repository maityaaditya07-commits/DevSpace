"use client";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Icon } from "@/components/Icons";
import { deleteProject, saveProject, useProjects, type Project } from "@/lib/projects";
import { newChat, openChat, useChats } from "@/lib/chats";
import { uid } from "@/lib/ui";

const field = "w-full rounded-lg border border-line bg-bg px-3 py-2 outline-none transition-colors focus:border-nv";

export default function ProjectsView() {
  const projects = useProjects();
  const [selected, setSelected] = useState<string | null>(null);
  const project = projects.find((p) => p.id === selected);

  if (project) return <ProjectPage project={project} onBack={() => setSelected(null)} />;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-4xl px-6 py-8">
        <div className="flex items-center justify-between">
          <h1 className="font-serif text-4xl tracking-[-0.015em]">Projects</h1>
          <button
            onClick={() => {
              const p: Project = { id: uid(), name: "Untitled project", instructions: "", files: [], updated: Date.now() };
              saveProject(p);
              setSelected(p.id);
            }}
            className="flex h-10 items-center gap-2 rounded-lg bg-nv px-4 font-medium text-on-nv transition-colors hover:bg-nv-hover"
          >
            <Icon name="plus" className="size-[18px]" /> New project
          </button>
        </div>
        <p className="mt-2 text-muted">Keep related chats together with shared instructions and knowledge files.</p>

        {projects.length === 0 ? (
          <div className="rise mt-16 text-center text-muted">
            <Icon name="briefcase" className="mx-auto size-10 text-faint" />
            <p className="mt-4">No projects yet. Create one to give the assistant standing context.</p>
          </div>
        ) : (
          <ul className="mt-8 grid gap-4 sm:grid-cols-2">
            {projects.map((p, i) => (
              <li key={p.id} className="rise" style={{ "--d": `${i * 50}ms` } as React.CSSProperties}>
                <button onClick={() => setSelected(p.id)} className="block h-full w-full rounded-2xl border border-line bg-raised p-5 text-left shadow-card transition-colors hover:border-faint">
                  <p className="truncate text-lg font-medium">{p.name}</p>
                  <p className="mt-1 line-clamp-2 text-sm text-muted">{p.instructions || "No instructions yet."}</p>
                  <p className="mt-4 text-xs text-faint">{p.files.length} file{p.files.length === 1 ? "" : "s"} · Updated {new Date(p.updated).toLocaleDateString()}</p>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function ProjectPage({ project, onBack }: { project: Project; onBack: () => void }) {
  const router = useRouter();
  const chats = useChats().filter((c) => c.projectId === project.id);
  const picker = useRef<HTMLInputElement>(null);
  const [confirm, setConfirm] = useState(false);
  const patch = (change: Partial<Project>) => saveProject({ ...project, ...change });

  async function addFiles(list: FileList | null) {
    const added = [];
    for (const f of Array.from(list ?? [])) {
      if (f.size <= 200_000 && project.files.length + added.length < 20) added.push({ name: f.name, text: await f.text() });
    }
    if (added.length) patch({ files: [...project.files, ...added] });
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-3xl space-y-8 px-6 py-8">
        <div>
          <button onClick={onBack} className="mb-3 flex items-center gap-1 text-sm text-muted transition-colors hover:text-fg">
            <Icon name="chevronRight" className="size-4 rotate-180" /> All projects
          </button>
          <input value={project.name} onChange={(e) => patch({ name: e.target.value })} aria-label="Project name" className="w-full bg-transparent font-serif text-4xl tracking-[-0.015em] outline-none" />
        </div>

        <section className="space-y-2">
          <h2 className="font-medium">Instructions</h2>
          <textarea value={project.instructions} onChange={(e) => patch({ instructions: e.target.value })} rows={5} placeholder="How should the assistant behave in this project? Tone, format, rules…" aria-label="Project instructions" className={`${field} resize-y`} />
        </section>

        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-medium">Knowledge</h2>
            <button onClick={() => picker.current?.click()} className="flex h-9 items-center gap-2 rounded-lg border border-line px-3 text-sm transition-colors hover:border-faint"><Icon name="plus" className="size-4" /> Add files</button>
            <input ref={picker} type="file" multiple hidden accept=".txt,.md,.json,.csv,.js,.ts,.tsx,.jsx,.py,.html,.css" onChange={(e) => { void addFiles(e.target.files); e.target.value = ""; }} />
          </div>
          {project.files.length === 0 && <p className="text-sm text-faint">Add text or code files the assistant should always know about.</p>}
          <ul className="space-y-2">
            {project.files.map((f, i) => (
              <li key={f.name + i} className="flex items-center gap-3 rounded-xl border border-line px-4 py-2.5">
                <Icon name="file" className="size-[18px] text-faint" />
                <span className="min-w-0 flex-1 truncate">{f.name}</span>
                <span className="text-xs text-faint">{Math.ceil(f.text.length / 1000)} KB</span>
                <button onClick={() => patch({ files: project.files.filter((_, j) => j !== i) })} aria-label={`Remove ${f.name}`} className="text-faint hover:text-fg"><Icon name="x" className="size-4" /></button>
              </li>
            ))}
          </ul>
        </section>

        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-medium">Chats</h2>
            <button onClick={() => { newChat(project.id); router.push("/chat"); }} className="flex h-9 items-center gap-2 rounded-lg bg-nv px-3 text-sm font-medium text-on-nv transition-colors hover:bg-nv-hover">
              <Icon name="chat" className="size-4" /> Start a chat
            </button>
          </div>
          {chats.length === 0 && <p className="text-sm text-faint">No chats in this project yet.</p>}
          <ul className="space-y-2">
            {chats.map((c) => (
              <li key={c.id}>
                <button onClick={() => { openChat(c.id); router.push("/chat"); }} className="w-full truncate rounded-xl border border-line px-4 py-2.5 text-left transition-colors hover:border-faint">{c.title}</button>
              </li>
            ))}
          </ul>
        </section>

        <section className="border-t border-line pt-6">
          {confirm ? (
            <div className="flex items-center gap-3 text-sm">
              <span className="text-muted">Delete this project? Its chats stay in your history.</span>
              <button onClick={() => { deleteProject(project.id); onBack(); }} className="rounded-lg bg-danger-fill px-3 py-1.5 font-medium text-on-danger">Delete</button>
              <button onClick={() => setConfirm(false)} className="text-muted hover:text-fg">Cancel</button>
            </div>
          ) : (
            <button onClick={() => setConfirm(true)} className="text-sm text-muted transition-colors hover:text-danger">Delete project</button>
          )}
        </section>
      </div>
    </div>
  );
}
