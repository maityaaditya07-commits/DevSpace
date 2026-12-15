export type Line = { t: " " | "+" | "-"; text: string };

/**
 * Line diff via longest common subsequence. The unchanged start and end are matched first (in linear time), so an
 * edit in a large file is exact and fast; only a very large changed middle falls back to replace-all.
 */
export function diffLines(before: string, after: string): Line[] {
  const A = before ? before.split("\n") : [];
  const B = after.split("\n");
  let head = 0;
  while (head < A.length && head < B.length && A[head] === B[head]) head++;
  let tail = 0;
  while (tail < A.length - head && tail < B.length - head && A[A.length - 1 - tail] === B[B.length - 1 - tail]) tail++;
  const same = (lines: string[]) => lines.map((text) => ({ t: " " as const, text }));
  const start = same(A.slice(0, head));
  const end = same(A.slice(A.length - tail));
  return [...start, ...middle(A.slice(head, A.length - tail), B.slice(head, B.length - tail)), ...end];
}

function middle(a: string[], b: string[]): Line[] {
  const n = a.length;
  const m = b.length;
  if (n * m > 4_000_000) {
    return [...a.map((text) => ({ t: "-" as const, text })), ...b.map((text) => ({ t: "+" as const, text }))];
  }

  const lcs = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }

  const out: Line[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ t: " ", text: a[i] });
      i++;
      j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) out.push({ t: "-", text: a[i++] });
    else out.push({ t: "+", text: b[j++] });
  }
  while (i < n) out.push({ t: "-", text: a[i++] });
  while (j < m) out.push({ t: "+", text: b[j++] });
  return out;
}

export function diffStats(lines: Line[]) {
  let added = 0;
  let removed = 0;
  for (const l of lines) {
    if (l.t === "+") added++;
    else if (l.t === "-") removed++;
  }
  return { added, removed };
}
