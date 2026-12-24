"use client";
import { useEffect, useRef, useState } from "react";
import { useShell } from "@/components/AppShell";
import { Icon } from "@/components/Icons";
import Modal from "@/components/Modal";
import { offline, serviceCommand } from "@/lib/local/client";
import { useLocalClient } from "@/lib/settings";
import { createWorkspace, importFolder, openWorkspace, updateWorkspace, useWorkspaces, readWorkspace } from "@/lib/workspace";
import type { RootInfo } from "@/local/protocol";
import { recordRecent } from "@/lib/code/folders";

/** Opens a real folder through the local service, or imports a copy into the browser as before. */
/** One session per folder: reopens the folder's session if it exists, so conversations don't split. */
export function openRootSession(root: RootInfo, sessions: { id: string }[]) {
  const existing = sessions.find((s) => readWorkspace(s.id)?.local?.rootId === root.id);
  if (existing) openWorkspace(existing.id);
  else {
    const id = createWorkspace(root.name, {});
    updateWorkspace(id, (w) => ({ ...w, local: { rootId: root.id, name: root.name, path: root.path } }));
    openWorkspace(id);
  }
  recordRecent({ rootId: root.id, name: root.name, path: root.path });
}

export default function OpenFolder({ onClose, onNote, onPick }: { onClose: () => void; onNote: (note: string) => void; onPick?: (root: RootInfo) => void }) {
  const client = useLocalClient();
  const { openSettings } = useShell();
  const sessions = useWorkspaces();
  const [path, setPath] = useState("");
  const [roots, setRoots] = useState<RootInfo[]>([]);
  const [status, setStatus] = useState(client ? "Connecting…" : "");
  const [busy, setBusy] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!client) return;
    let live = true;
    client.roots().then(
      (r) => { if (live) { setRoots(r); setStatus(""); } },
      (e: Error) => { if (live) setStatus(e.message); },
    );
    return () => { live = false; };
  }, [client]);

  function open(root: RootInfo) {
    if (onPick) {
      onPick(root); // "Add Folder to Workspace": the caller adds it to the current session
      onClose();
      return;
    }
    openRootSession(root, sessions);
    onNote(`Opened ${root.path}. Changes are saved to the folder on your computer.`);
    onClose();
  }

  async function approve() {
    if (!client || !path.trim()) return;
    setBusy(true);
    try {
      open(await client.approve(path.trim()));
    } catch (e) {
      setStatus((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={onPick ? "Add a folder to this workspace" : "Open a folder"} onClose={onClose}>
      <div className="space-y-4 p-5">
        <div className="flex items-center justify-between">
          <h2 className="font-medium">{onPick ? "Add a folder to this workspace" : "Open a folder"}</h2>
          <button onClick={onClose} aria-label="Close" className="grid size-8 place-items-center rounded-lg text-muted hover:bg-surface"><Icon name="x" className="size-4" /></button>
        </div>
        {!client ? (
          <div className="space-y-2 text-sm text-muted">
            <p>To work on real files, run this in the DevSpace folder on this computer:</p>
            <pre className="rounded-lg bg-code px-3 py-2 font-mono text-[13px] whitespace-pre-wrap break-all">{serviceCommand()}</pre>
            <p>Then paste the token it prints into Settings.</p>
            <button onClick={() => { onClose(); openSettings("local"); }} className="rounded-lg border border-line px-3 py-1.5 text-fg hover:border-faint">Open Settings</button>
          </div>
        ) : (
          <>
            <div className="space-y-1.5">
              <label className="text-sm text-muted" htmlFor="folder-path">Folder on this computer</label>
              <div className="flex gap-2">
                <input id="folder-path" value={path} onChange={(e) => setPath(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void approve()} placeholder="/Users/you/projects/app" className="h-9 min-w-0 flex-1 rounded-lg border border-line bg-bg px-3 font-mono text-sm outline-none focus:border-nv" />
                <button onClick={() => void approve()} disabled={busy || !path.trim()} className="rounded-lg bg-nv px-3 text-sm font-medium text-on-nv disabled:opacity-40">Open</button>
              </div>
              <p className="text-xs text-faint">DevSpace can then read and change files in this folder only. Credential files (.env, keys) are kept from the agent.</p>
            </div>
            {status && <p role="status" className={`text-sm ${status === offline() || status.includes("token") ? "text-danger" : "text-muted"}`}>{status}</p>}
            {roots.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-sm text-muted">Approved folders</p>
                <ul className="max-h-48 space-y-1 overflow-y-auto">
                  {roots.map((r) => (
                    <li key={r.id}>
                      <button onClick={() => open(r)} className="flex w-full items-center gap-2 rounded-lg border border-line px-3 py-2 text-left text-sm transition-colors hover:border-faint">
                        <Icon name="folder" className="size-4 text-nv-text" />
                        <span className="min-w-0 flex-1 truncate font-mono" title={r.path}>{r.path}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
        {!onPick && <div className="border-t border-line pt-3 text-sm text-muted">
          <button onClick={() => picker.current?.click()} className="hover:text-fg hover:underline">Or import a copy into the browser</button>
          <span className="text-faint"> (no service needed; changes stay in DevSpace)</span>
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            {...({ webkitdirectory: "" } as object)}
            onChange={async (e) => {
              const list = e.target.files;
              if (list?.length) {
                const { title, files, skipped } = await importFolder(list);
                openWorkspace(createWorkspace(title, files));
                onNote(`Imported a copy of ${title}: ${Object.keys(files).length} files${skipped ? `, ${skipped} skipped (binary, large or ignored)` : ""}.`);
                onClose();
              }
              e.target.value = "";
            }}
          />
        </div>}
      </div>
    </Modal>
  );
}
