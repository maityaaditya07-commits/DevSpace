import { useMemo, useState } from "react";
import { buildPreview, openInTab, type Files } from "@/lib/files";

const action = "rounded-lg px-3 py-1.5 text-sm text-muted transition-colors hover:bg-surface hover:text-fg";

/** Live preview of index.html in a sandboxed iframe (no access to this site's storage). */
export default function Preview({ files }: { files: Files }) {
  const html = useMemo(() => buildPreview(files), [files]);
  const [reload, setReload] = useState(0);

  if (html === null) {
    return <div className="grid flex-1 place-items-center p-6 text-center text-faint">Nothing to preview yet. Ask the agent to build something, or add an index.html file.</div>;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex justify-end gap-1 border-b border-line px-3 py-1.5">
        <button onClick={() => setReload((n) => n + 1)} className={action}>Refresh</button>
        <button onClick={() => openInTab(html)} className={action}>Open in new tab</button>
      </div>
      <iframe key={reload} title="Preview" sandbox="allow-scripts allow-modals allow-forms" srcDoc={html} className="min-h-0 flex-1 bg-white" />
    </div>
  );
}
