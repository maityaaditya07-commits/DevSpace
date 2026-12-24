// What changed between two versions of a file, for the side-by-side view and the marks beside the line numbers.
import { diffLines, type Line } from "../diff";

export type SideRow = { left: { n: number; text: string } | null; right: { n: number; text: string } | null; changed: boolean };

/** Pairs removed and added lines so both versions line up. */
export function sideRows(lines: Line[]): SideRow[] {
  const out: SideRow[] = [];
  let l = 0;
  let r = 0;
  let gone: SideRow["left"][] = [];
  let come: SideRow["right"][] = [];
  const flush = () => {
    for (let i = 0; i < Math.max(gone.length, come.length); i++) out.push({ left: gone[i] ?? null, right: come[i] ?? null, changed: true });
    gone = [];
    come = [];
  };
  for (const { t, text } of lines) {
    if (t === "-") gone.push({ n: ++l, text });
    else if (t === "+") come.push({ n: ++r, text });
    else {
      flush();
      out.push({ left: { n: ++l, text }, right: { n: ++r, text }, changed: false });
    }
  }
  flush();
  return out;
}

/** Only the changed rows with some lines around them; a number stands for that many unchanged rows left out. */
export function foldRows<T>(rows: T[], changed: (row: T) => boolean, around = 3): (T | number)[] {
  const keep = new Uint8Array(rows.length);
  rows.forEach((row, i) => { if (changed(row)) keep.fill(1, Math.max(0, i - around), i + around + 1); });
  const out: (T | number)[] = [];
  for (let i = 0; i < rows.length; i++) {
    if (keep[i]) out.push(rows[i]);
    else {
      let end = i;
      while (end < rows.length && !keep[end]) end++;
      out.push(end - i);
      i = end - 1;
    }
  }
  return out;
}

/** The part of a changed line that differs, as [start, end) in each version. */
export function changedPart(a: string, b: string): { a: [number, number]; b: [number, number] } {
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  return { a: [s, a.length - e], b: [s, b.length - e] };
}

export type LineMark = "added" | "changed" | "deleted";

/** Marks for the lines of `after` (from 1). "deleted" sits on the line above the missing ones (0: at the very top). */
export function lineMarks(before: string, after: string): Map<number, LineMark> {
  const marks = new Map<number, LineMark>();
  if (before === after) return marks;
  let n = 0;
  let gone = 0;
  let come: number[] = [];
  const flush = () => {
    if (come.length) come.forEach((line, i) => marks.set(line, i < gone ? "changed" : "added"));
    else if (gone && !marks.has(n)) marks.set(n, "deleted");
    gone = 0;
    come = [];
  };
  for (const { t } of diffLines(before, after)) {
    if (t === " ") {
      flush();
      n++;
    } else if (t === "-") gone++;
    else come.push(++n);
  }
  flush();
  return marks;
}

/** The older text with only some of the changed rows taken over from the newer one. */
export function takeRows(rows: SideRow[], take: (row: SideRow, index: number) => boolean): string {
  return rows.flatMap((r, i) => {
    const side = !r.changed || !take(r, i) ? r.left : r.right;
    return side ? [side.text] : [];
  }).join("\n");
}

/** For each row, which block of changes it is in (from 0); -1 for an unchanged row. */
export function blocksOf(rows: SideRow[]): number[] {
  let n = -1;
  return rows.map((r, i) => (!r.changed ? -1 : i && rows[i - 1].changed ? n : ++n));
}

/** The changed rows a selection of lines in the newer version covers. Deleted lines count with the line above them. */
export function rowsAt(rows: SideRow[], from: number, to: number): Set<number> {
  const out = new Set<number>();
  let line = 0;
  rows.forEach((r, i) => {
    if (r.right) line = r.right.n;
    if (r.changed && Math.max(line, 1) >= from && line <= to) out.add(i);
  });
  return out;
}
