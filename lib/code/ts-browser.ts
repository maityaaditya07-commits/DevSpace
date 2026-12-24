// Code help for JavaScript and TypeScript in a browser session, with the same questions the local service answers for a real
// folder. TypeScript loads the first time a file of its kind is open.
import type { LocalClient } from "../local/client";
import { TS_FILE, type TsQuestion } from "./ts-project";

type Files = Record<string, string>;
export type CodeHelp = Pick<LocalClient, "lspDiagnostics" | "lspHover" | "lspComplete" | "lspSignature" | "lspDefinition" | "lspReferences" | "lspRename" | "lspOrganizeImports">;
const COUNTS = (path: string, text: string) => (TS_FILE.test(path) || /\.json$/i.test(path)) && text.length < 500_000;

export class BrowserTs implements CodeHelp {
  private worker: Worker | null = null;
  private sent: Files = {};
  private waiting = new Map<number, { ok: (v: never) => void; no: (e: Error) => void }>();
  private next = 0;
  private files: Files = {};
  /** The project as it was last saved. */
  setFiles(files: Files) {
    this.files = files;
  }

  private ask<T>(ask: TsQuestion, unsaved: Files = {}): Promise<T> {
    if (!this.worker) {
      const w = (this.worker = new Worker(new URL("./ts-worker.ts", import.meta.url), { type: "module" }));
      w.onmessage = (e: MessageEvent<{ id: number; answer?: never; error?: string }>) => {
        const p = this.waiting.get(e.data.id);
        this.waiting.delete(e.data.id);
        if (e.data.error) p?.no(new Error(e.data.error));
        else p?.ok(e.data.answer as never);
      };
      w.onerror = () => this.stop(); // the editor's own syntax check takes over; the next question tries again
    }
    const now = { ...this.files, ...unsaved };
    const files: Record<string, string | null> = {};
    for (const [path, text] of Object.entries(now)) if (COUNTS(path, text) && this.sent[path] !== text) files[path] = this.sent[path] = text;
    for (const path of Object.keys(this.sent)) if (!(path in now)) { files[path] = null; delete this.sent[path]; }
    return new Promise<T>((ok, no) => {
      const id = ++this.next;
      this.waiting.set(id, { ok, no });
      this.worker!.postMessage({ id, files, ask });
    });
  }

  stop() {
    this.worker?.terminate();
    this.worker = null;
    this.sent = {};
    for (const p of this.waiting.values()) p.no(new Error("Code help stopped."));
    this.waiting.clear();
  }

  lspDiagnostics: CodeHelp["lspDiagnostics"] = (at) => this.ask({ op: "diagnostics", path: at.path }, at.unsaved);
  lspHover: CodeHelp["lspHover"] = (at) => this.ask({ op: "hover", ...where(at) }, at.unsaved);
  lspComplete: CodeHelp["lspComplete"] = (at) => this.ask({ op: "complete", ...where(at) }, at.unsaved);
  lspSignature: CodeHelp["lspSignature"] = (at) => this.ask({ op: "signature", ...where(at) }, at.unsaved);
  lspDefinition: CodeHelp["lspDefinition"] = (at, kind = "definition") => this.ask({ op: "definition", ...where(at), kind }, at.unsaved);
  lspReferences: CodeHelp["lspReferences"] = (at) => this.ask({ op: "references", ...where(at) }, at.unsaved);
  lspRename: CodeHelp["lspRename"] = (at, newName) => this.ask({ op: "rename", ...where(at), newName }, at.unsaved);
  lspOrganizeImports: CodeHelp["lspOrganizeImports"] = (at) => this.ask({ op: "organizeImports", path: at.path }, at.unsaved);
}
const where = (at: { path: string; line?: number; col?: number }) => ({ path: at.path, line: at.line ?? 1, col: at.col ?? 1 });
