import { useMemo, useState } from "react";
import { buildPreview, openInTab, type Files } from "@/lib/files";

const action = "rounded-lg px-3 py-1.5 text-sm text-muted transition-colors hover:bg-surface hover:text-fg";

/** Live preview of a page (index.html unless another is given) in a sandboxed iframe (no access to this site's storage). */
export default function Preview({ files, page = "index.html" }: { files: Files; page?: string }) {
  const html = useMemo(() => buildPreview(files, page), [files, page]);
  const [reload, setReload] = useState(0);

  if (html === null) {
    return <div className="grid flex-1 place-items-center p-6 text-center text-faint">Nothing to preview yet. Add an index.html file, or ask the agent to build something.</div>;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-end gap-1 border-b border-line px-3 py-1.5">
        <span className="min-w-0 flex-1 truncate text-xs text-faint">{page}</span>
        <button onClick={() => setReload((n) => n + 1)} className={action}>Refresh</button>
        <button onClick={() => openInTab(html)} className={action}>Open in new tab</button>
      </div>
      <iframe key={reload} title="Preview" sandbox="allow-scripts allow-modals allow-forms" srcDoc={html} className="min-h-0 flex-1 bg-white" />
    </div>
  );
}
