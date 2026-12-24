// Moving from problem to problem, through every open file, like F8 in VS Code.
export type Problem = { path: string; line: number; col: number; message: string; severity: string };

/** The problem after (or before) a place, going around at the ends. `list` is grouped by file, in tab order. */
export function nextProblem(list: Problem[], at: { path: string; line: number; col: number } | null, step: 1 | -1): Problem | null {
  if (!list.length) return null;
  const files = [...new Set(list.map((p) => p.path))];
  const rank = (p: { path: string; line: number; col: number }) => [files.indexOf(p.path), p.line, p.col];
  const order = (a: number[], b: number[]) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
  const sorted = [...list].sort((a, b) => order(rank(a), rank(b)));
  if (!at || !files.includes(at.path)) return step === 1 ? sorted[0] : sorted[sorted.length - 1];
  const here = rank(at);
  return step === 1 ? (sorted.find((p) => order(rank(p), here) > 0) ?? sorted[0]) : (sorted.findLast((p) => order(rank(p), here) < 0) ?? sorted[sorted.length - 1]);
}
