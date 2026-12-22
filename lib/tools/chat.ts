// Chat's tools: optional research only (approved integrations will be added here when they exist).
import { webSearchTool } from "../engine/tools-web";
import { webReadImplementation } from "./computer";
import { logExecution, readToolGrants } from "./log";
import { ToolBox } from "./registry";

export function chatToolBox(fetcher?: typeof fetch): ToolBox {
  const web = webSearchTool(fetcher, true);
  return new ToolBox({ mode: "chat", implementations: { web_search: { run: (input, ctx) => web.run(input, ctx) }, web_read: webReadImplementation(fetcher, true) }, grants: () => readToolGrants().chat ?? null, log: logExecution });
}
