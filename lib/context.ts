import { ARTIFACT_PROMPT } from "./artifacts";
import { APP_NAME } from "./config";
import { memoryContext, memoryProtocol, type Memory } from "./memory-core";
import { POWER_PROMPT, type Power } from "./models";
import type { Project } from "./projects";
import { todayLine } from "./today";

/** How replies should read: shown as rendered Markdown with KaTeX math. */
export const STYLE_PROMPT =
  "Write clear, well-organized answers. For simple questions, answer directly. For math, logic, analysis or coding problems, work through the reasoning step by step before you commit to an answer, check the result (substitute it back, test edge cases, or verify with a second method), then state the final answer clearly at the end. Use short paragraphs, headings only when the answer has several parts, and bullet or numbered lists for steps and options; use a table for comparisons. Bold only a few key terms. Write math in LaTeX: $...$ inline and $$...$$ on its own line for display equations (never put a formula in a code block or leave it as plain text). Keep code in fenced blocks with a language. Do not repeat the question or pad with filler.";

/** `memories` are the ones already selected for this conversation (see selectMemories); `useMemory` is false when off or incognito. */
type Options = { memories: Memory[]; useMemory: boolean; project?: Project; web: string; power: Power; incognito: boolean; name?: string };

/** The system prompt for Chat mode: identity, memory, project knowledge, web results and artifact rules. */
export function chatSystem({ memories, useMemory, project, web, power, incognito, name }: Options): string {
  const parts = [
    `You are ${APP_NAME}'s assistant. Be helpful, honest and clear. Use markdown for structure and fenced code blocks for code.`,
    todayLine(),
    STYLE_PROMPT,
    POWER_PROMPT[power],
    ARTIFACT_PROMPT,
  ];
  if (useMemory && !incognito) {
    parts.push(memoryContext(memories), memoryProtocol(name?.trim().split(/\s+/)[0] || "The user"));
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
