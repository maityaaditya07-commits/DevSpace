import { useEffect, useRef, useState } from "react";
import { importRepo, parseRepo, type Imported } from "@/lib/code/github";
import { Icon } from "../Icons";
import Modal from "../Modal";

/** Asks for a public GitHub repository and opens it. */
export default function ImportRepo({ onClose, onDone }: { onClose: () => void; onDone: (r: Imported) => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const stop = useRef<AbortController | null>(null);
  useEffect(() => () => { stop.current?.abort(); }, []);

  async function go() {
    const ref = parseRepo(text);
    if (!ref) return setError("Write it as owner/name, or paste the address of a GitHub repository.");
    const ctrl = (stop.current = new AbortController());
    setError("");
    setBusy("Starting…");
    try {
      const r = await importRepo(ref, setBusy, ctrl.signal);
      if (!ctrl.signal.aborted) onDone(r);
    } catch (e) {
      if (!ctrl.signal.aborted) setError((e as Error).message);
    }
    setBusy("");
  }

  return (
    <Modal title="Import from GitHub" onClose={onClose}>
      <div className="flex items-center justify-between border-b border-line px-4 py-3">
        <h2 className="font-medium">Import from GitHub</h2>
        <button onClick={onClose} aria-label="Close" className="text-muted hover:text-fg"><Icon name="x" className="size-4" /></button>
      </div>
      <form onSubmit={(e) => { e.preventDefault(); void go(); }} className="space-y-3 p-4 text-sm">
        <label className="block text-muted">Public repository
          <input autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="owner/name or https://github.com/..." spellCheck={false} className="mt-1.5 block w-full rounded-lg border border-line bg-bg px-3 py-2 text-fg outline-none focus:border-nv" />
        </label>
        <p className="text-xs text-faint">Text and code files are copied into this browser. Images, build folders and lock files are left out. The repository itself is never changed.</p>
        {error && <p role="alert" className="text-danger">{error}</p>}
        <button disabled={!!busy || !text.trim()} className="rounded-lg bg-nv px-4 py-2 font-medium text-on-nv transition-colors hover:bg-nv-hover disabled:opacity-40">{busy || "Open"}</button>
      </form>
    </Modal>
  );
}
