import type { Input } from "@/lib/code/vscode-files";

/** Asks for a value a task needs. */
export const askInput = (i: Input): string | null => {
  const answer = window.prompt(i.type === "pickString" ? `${i.description}\n(${i.options.join(", ")})` : i.description, i.default ?? i.options[0] ?? "");
  return answer !== null && i.type === "pickString" && !i.options.includes(answer) ? null : answer;
};
