// Cowork's tools, bound for the browser: research, documents, and the files of a folder attached to a task.
import { codeImplementations } from "../code/tools";
import { localFs } from "../code/fs";
import type { RawDeliverable } from "../engine/observe";
import type { TaskStore } from "../engine/store";
import { webSearchTool } from "../engine/tools-web";
import { LocalClient } from "../local/client";
import { readUser } from "../store";
import type { Connections } from "../settings";
import { readToolGrants, logExecution } from "./log";
import { ToolBox } from "./registry";
import { computerImplementations, webReadImplementation } from "./computer";
import type { Implementation } from "./types";

const TYPES = ["markdown", "html", "csv", "json", "code", "text"] as const;

/** Tools that don't depend on where Cowork runs: web research and documents. */
export function coworkBaseImplementations(fetcher?: typeof fetch): Record<string, Implementation> {
  const web = webSearchTool(fetcher);
  return {
    web_search: { run: (input, ctx) => web.run(input, ctx) },
    // The document goes through the same validation as any deliverable (in the runner) and can be exported.
    create_document: {
      async run(input) {
        const type = TYPES.find((t) => t === input.type) ?? "text";
        const deliverable: RawDeliverable = { name: String(input.name), type, content: String(input.content), complete: true };
        return { ok: true, text: `Created ${deliverable.name} (${type}, ${deliverable.content.length.toLocaleString()} characters).`, data: { deliverable: { name: deliverable.name, type, content: deliverable.content } } };
      },
    },
  };
}

/** File tools for the folder attached to a task (read-only for Cowork), through the local service as the agent. */
export function folderImplementations(store: TaskStore, client: () => LocalClient | null): Record<string, Implementation> {
  const code = (taskId: string) => {
    const folder = store.get(taskId)?.folder;
    const c = client();
    if (!folder || !c) return null;
    return codeImplementations({ fs: localFs(c.asAgent(), folder.rootId) });
  };
  const bind = (name: "list_files" | "read_file" | "search"): Implementation => ({
    unavailable: () => (client() ? null : "Connect the DevSpace local service to use folders."),
    run: async (input, ctx) => {
      const impl = code(ctx.taskId);
      if (!impl) return { ok: false, text: "No folder is attached to this task.", error: { code: "no_folder", message: "No folder attached", recoverable: false } };
      return impl[name].run(input, ctx);
    },
  });
  return { list_files: bind("list_files"), read_file: bind("read_file"), search: bind("search") };
}

export function coworkToolBox(store: TaskStore): ToolBox {
  const client = () => {
    const conn = readUser<Partial<Connections>>("connections", {});
    return conn.serviceToken ? new LocalClient(conn.serviceUrl || "http://127.0.0.1:4317", conn.serviceToken) : null;
  };
  return new ToolBox({
    mode: "cowork",
    implementations: { ...coworkBaseImplementations(), ...folderImplementations(store, client), web_read: webReadImplementation(), ...computerImplementations(() => client()?.asAgent() ?? null) },
    grants: () => readToolGrants().cowork ?? null,
    log: logExecution,
  });
}
