// Models don't know what day it is: without this they answer as if it were still their training time.

/** Today's date for a system prompt, in the user's own time zone (the prompt is built in the browser). */
export function todayLine(now = new Date()): string {
  const date = now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  return `Today is ${date}. Your training data ends earlier, so newer versions, prices, people in office and events may be missing from your memory. Never treat a date up to today as "in the future", and never deny that something exists only because you don't know it.`;
}
