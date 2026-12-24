"use client";
import { useState } from "react";
import { Icon } from "@/components/Icons";
import { checkPrivacy, MEMORY_KINDS, type Proposal } from "@/lib/memory-core";

export type ProposalAction = { id: string; action: "save" | "replace" | "dismiss" | "undo"; text: string; projectOnly: boolean };
type Props = { proposals: Proposal[]; projectName?: string; onDecide: (a: ProposalAction) => string | null };

const kindLabel = (k: Proposal["kind"]) => MEMORY_KINDS.find((x) => x.id === k)?.label ?? k;

/** Memories suggested in a reply. Nothing is stored until the user chooses Save. */
export default function MemoryProposals({ proposals, projectName, onDecide }: Props) {
  return (
    <div className="space-y-2">
      {proposals.map((p) => (
        <Card key={p.id} p={p} projectName={projectName} onDecide={onDecide} />
      ))}
    </div>
  );
}

function Card({ p, projectName, onDecide }: { p: Proposal; projectName?: string; onDecide: Props["onDecide"] }) {
  const [text, setText] = useState(p.text);
  const [editing, setEditing] = useState(false);
  const [projectOnly, setProjectOnly] = useState(!!projectName && p.kind === "project");
  const [problem, setProblem] = useState<string | null>(null);

  if (p.status === "saved" || p.status === "dismissed") {
    return (
      <p className="flex min-w-0 items-center gap-2 text-sm text-faint" title={p.text}>
        <Icon name={p.status === "saved" ? "brain" : "x"} className="size-4 shrink-0" />
        <span className="shrink-0">{p.status === "saved" ? (p.previous ? "Memory updated" : "Memory saved") : "Not saved"}</span>
        <span className="min-w-0 truncate">· {p.text}</span>
        {p.status === "saved" && p.memoryId && (
          <button onClick={() => onDecide({ id: p.id, action: "undo", text: p.text, projectOnly: false })} className="shrink-0 underline-offset-2 hover:text-fg hover:underline">Undo</button>
        )}
      </p>
    );
  }
  if (p.status === "blocked") {
    return (
      <p className="flex items-center gap-2 rounded-xl border border-line px-3 py-2 text-sm text-muted">
        <Icon name="brain" className="size-4" /> A memory suggestion was blocked because it looked like {p.reasons?.join(" and ") ?? "sensitive data"}. It was not saved.
      </p>
    );
  }

  const privacy = checkPrivacy(text);
  const act = (action: ProposalAction["action"]) => setProblem(onDecide({ id: p.id, action, text, projectOnly }));

  return (
    <div className="rounded-xl border border-line p-3 text-sm">
      <p className="mb-2 flex items-center gap-2 text-muted">
        <Icon name="brain" className="size-4 text-nv-text" /> Remember this? <span className="rounded-full bg-surface px-2 py-0.5 text-xs">{kindLabel(p.kind)}</span>
        {p.from === "detected" && <span className="text-xs text-faint">from your message</span>}
      </p>
      {editing ? (
        <input value={text} onChange={(e) => setText(e.target.value)} aria-label="Memory text" className="mb-2 h-9 w-full rounded-lg border border-line bg-bg px-3 outline-none focus:border-nv" />
      ) : (
        <p className="mb-2 break-words text-[15px] text-fg">{text}</p>
      )}
      {privacy.level !== "ok" && (
        <p role="alert" className="mb-2 text-danger">
          {privacy.level === "secret" ? `Contains ${privacy.reasons.join(" and ")}. It can't be saved.` : `Looks like ${privacy.reasons.join(" and ")}. Only save it if you are comfortable with models seeing it.`}
        </p>
      )}
      {p.conflictWith && <p className="mb-2 text-muted">May contradict: <span className="text-fg">“{p.conflictWith.text}”</span></p>}
      {projectName && (
        <label className="mb-2 flex items-center gap-2 text-muted">
          <input type="checkbox" checked={projectOnly} onChange={(e) => setProjectOnly(e.target.checked)} className="accent-nv" /> Only in project {projectName}
        </label>
      )}
      {problem && <p className="mb-2 text-muted">{problem}</p>}
      <div className="flex flex-wrap gap-2">
        {p.conflictWith ? (
          <>
            <button disabled={privacy.level === "secret"} onClick={() => act("replace")} className="rounded-lg bg-nv px-3 py-1 font-medium text-on-nv transition-colors hover:bg-nv-hover disabled:opacity-40">Replace old</button>
            <button disabled={privacy.level === "secret"} onClick={() => act("save")} className="rounded-lg border border-line px-3 py-1 transition-colors hover:border-faint disabled:opacity-40">Keep both</button>
          </>
        ) : (
          <button disabled={privacy.level === "secret"} onClick={() => act("save")} className="rounded-lg bg-nv px-3 py-1 font-medium text-on-nv transition-colors hover:bg-nv-hover disabled:opacity-40">Save</button>
        )}
        <button onClick={() => setEditing((e) => !e)} className="rounded-lg border border-line px-3 py-1 transition-colors hover:border-faint">{editing ? "Done" : "Edit"}</button>
        <button onClick={() => act("dismiss")} className="rounded-lg px-3 py-1 text-faint transition-colors hover:text-fg">Dismiss</button>
      </div>
    </div>
  );
}
