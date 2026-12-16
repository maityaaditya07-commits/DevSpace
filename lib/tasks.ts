// What each model is suited to. Pure, so both the server and the browser use it.
import type { Task } from "./models";


const TAGS: [Task, RegExp][] = [
  ["coding", /coder|code|devstral|codestral|starcoder|laguna|qwq|kimi|deepseek-v|glm|minimax/i],
  ["reasoning", /ultra|r1\b|-r1|reason|think|qwq|o\d-|large|pro\b|-pro|405b|235b|480b|550b|1t-|step-|kimi|deepseek/i],
  ["vision", /-vl|vision|omni|gemma-3|gemma-4|llava|pixtral|scout|maverick|gemini/i],
  ["fast", /flash|lite|mini|nano|lightning|instant|bolt|8b|7b|4b|3b|1b|small|haiku/i],
];

/**
 * Tasks a model is suited to, from its name (and context size when known). A guide for the menu and for Auto, not a
 * measurement: names say what the maker built it for (a "coder", a "vision" model), which is what's known.
 */
export function tasksOf(id: string, contextTokens: number | null = null): Task[] {
  const t = TAGS.filter(([, re]) => re.test(id)).map(([task]) => task);
  if (contextTokens && contextTokens >= 400_000) t.push("long");
  return t;
}
