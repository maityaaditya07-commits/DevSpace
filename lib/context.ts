import { ARTIFACT_PROMPT } from "./artifacts";
import { APP_NAME } from "./config";
import { MEMORY_PROTOCOL, memoryContext, type Memory } from "./memory-core";
import { POWER_PROMPT, type Power } from "./models";
import type { Project } from "./projects";

/** `memories` are the ones already selected for this conversation (see selectMemories); `useMemory` is false when off or incognito. */
type Options = { memories: Memory[]; useMemory: boolean; project?: Project; web: string; power: Power; incognito: boolean };

/** The system prompt for Chat mode: identity, memory, project knowledge, web results and artifact rules. */
export function chatSystem({ memories, useMemory, project, web, power, incognito }: Options): string {
  const parts = [
    `You are ${APP_NAME}'s assistant. Be helpful, honest and clear. Use markdown for structure and fenced code blocks for code.`,
    POWER_PROMPT[power],
    ARTIFACT_PROMPT,
  ];
  if (useMemory && !incognito) {
    parts.push(memoryContext(memories), MEMORY_PROTOCOL);
  }
  if (project) {
    let budget = 30_000;
    const knowledge = project.files
      .map((f) => {
        const text = f.text.slice(0, Math.max(0, budget));
        budget -= text.length;
        return `<knowledge name="${f.name}">\n${text}\n</knowledge>`;
      })
      .join("\n");
    parts.push(`Project "${project.name}".\nProject instructions:\n${project.instructions || "(none)"}\n${knowledge}`);
  }
  if (web) parts.push(web);
  return parts.filter(Boolean).join("\n\n");
}
