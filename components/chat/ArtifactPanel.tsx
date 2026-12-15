"use client";
import { useMemo, useState } from "react";
import { Icon } from "@/components/Icons";
import { artifactDocument, artifactFileName, type Artifact } from "@/lib/artifacts";
import { download } from "@/lib/ui";
import { Markdown } from "./Message";

type Props = { artifact: Pick<Artifact, "title" | "type" | "language" | "content">; onClose: () => void; className?: string };

const tab = (on: boolean) => `rounded-lg px-3 py-1 text-sm font-medium transition-colors ${on ? "bg-surface-2 text-fg" : "text-muted hover:text-fg"}`;
const iconButton = "grid size-8 place-items-center rounded-lg text-muted transition-colors hover:bg-surface hover:text-fg";

/** Side panel for an artifact: live preview, source, copy and export. */
export default function ArtifactPanel({ artifact, onClose, className = "" }: Props) {
  const doc = useMemo(() => artifactDocument(artifact), [artifact]);
  const hasPreview = doc !== null || artifact.type === "markdown";
  const [view, setView] = useState<"preview" | "code">("preview");
  const [copied, setCopied] = useState(false);
  const shown = hasPreview ? view : "code";

  return (
    <aside className={`panel-in flex min-h-0 flex-col bg-bg ${className}`} aria-label={`Artifact: ${artifact.title}`}>
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">{artifact.title}</p>
          <p className="text-xs capitalize text-faint">{artifact.type}</p>
        </div>
        {hasPreview && (
          <div className="flex gap-1">
            <button onClick={() => setView("preview")} className={tab(shown === "preview")}>Preview</button>
            <button onClick={() => setView("code")} className={tab(shown === "code")}>Code</button>
          </div>
        )}
        <button
          onClick={async () => {
            await navigator.clipboard.writeText(artifact.content);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
          aria-label="Copy"
          title="Copy"
          className={iconButton}
        >
          <Icon name={copied ? "check" : "copy"} className="size-[17px]" />
        </button>
        <button onClick={() => download(artifactFileName(artifact), artifact.content)} aria-label="Export" title="Export" className={iconButton}>
          <Icon name="download" className="size-[17px]" />
        </button>
        <button onClick={onClose} aria-label="Close artifact" className={iconButton}>
          <Icon name="x" className="size-[17px]" />
        </button>
      </div>

      {shown === "preview" && doc !== null && (
        <iframe title="Artifact preview" sandbox="allow-scripts allow-modals allow-forms" srcDoc={doc} className="min-h-0 flex-1 bg-white" />
      )}
      {shown === "preview" && doc === null && <div className="min-h-0 flex-1 overflow-y-auto p-6"><Markdown text={artifact.content} /></div>}
      {shown === "code" && <pre className="min-h-0 flex-1 overflow-auto bg-code p-4 font-mono text-sm leading-6">{artifact.content}</pre>}
    </aside>
  );
}
