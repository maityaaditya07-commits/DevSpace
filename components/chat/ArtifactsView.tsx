"use client";
import { useState } from "react";
import { Icon } from "@/components/Icons";
import { deleteArtifact, useArtifacts } from "@/lib/artifacts";
import ArtifactPanel from "./ArtifactPanel";

export default function ArtifactsView() {
  const artifacts = useArtifacts();
  const [selected, setSelected] = useState<string | null>(null);
  const current = artifacts.find((a) => a.id === selected);

  if (current) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <button onClick={() => setSelected(null)} className="flex items-center gap-1 px-5 py-2 text-sm text-muted transition-colors hover:text-fg">
          <Icon name="chevronRight" className="size-4 rotate-180" /> All artifacts
        </button>
        <ArtifactPanel artifact={current} onClose={() => setSelected(null)} className="flex-1 border-t border-line" />
      </div>
    );
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-4xl px-6 py-8">
        <h1 className="font-serif text-4xl tracking-[-0.015em]">Artifacts</h1>
        <p className="mt-2 text-muted">Apps, pages, diagrams and documents created in your chats.</p>
        {artifacts.length === 0 ? (
          <div className="rise mt-16 text-center text-muted">
            <Icon name="layers" className="mx-auto size-10 text-faint" />
            <p className="mt-4">Nothing here yet. Ask for a web page, a game or a chart in a chat.</p>
          </div>
        ) : (
          <ul className="mt-8 grid gap-4 sm:grid-cols-2">
            {artifacts.map((a, i) => (
              <li key={a.id} className="group rise relative" style={{ "--d": `${i * 40}ms` } as React.CSSProperties}>
                <button onClick={() => setSelected(a.id)} className="block w-full rounded-2xl border border-line bg-raised p-5 text-left shadow-card transition-colors hover:border-faint">
                  <p className="truncate text-lg font-medium">{a.title}</p>
                  <p className="mt-1 text-sm capitalize text-muted">{a.type}</p>
                  <p className="mt-4 text-xs text-faint">{new Date(a.updated).toLocaleString()}</p>
                </button>
                <button onClick={() => deleteArtifact(a.id)} aria-label={`Delete ${a.title}`} className="absolute right-3 top-3 grid size-8 place-items-center rounded-lg text-faint opacity-0 transition-opacity hover:text-fg focus-visible:opacity-100 group-hover:opacity-100">
                  <Icon name="trash" className="size-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
