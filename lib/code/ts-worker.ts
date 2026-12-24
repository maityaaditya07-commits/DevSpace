// The worker behind ts-browser.ts: TypeScript is large and thinks for a while, so it stays off the page's own thread.
import ts from "typescript";
import { TsProject, type TsQuestion } from "./ts-project";

const project = new TsProject(ts);
self.onmessage = async (e: MessageEvent<{ id: number; files: Record<string, string | null>; ask: TsQuestion }>) => {
  const { id, files, ask } = e.data;
  try {
    project.update(files);
    self.postMessage({ id, answer: await project.ask(ask) });
  } catch (x) {
    self.postMessage({ id, error: (x as Error).message });
  }
};
