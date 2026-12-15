// Chat's tools: optional research only (approved integrations will be added here when they exist).
import { webSearchTool } from "../engine/tools-web";
import { logExecution, readToolGrants } from "./log";
import { ToolBox } from "./registry";

export function chatToolBox(fetcher?: typeof fetch): ToolBox {
  const web = webSearchTool(fetcher);
  return new ToolBox({ mode: "chat", implementations: { web_search: { run: (input, ctx) => web.run(input, ctx) } }, grants: () => readToolGrants().chat ?? null, log: logExecution });
}
