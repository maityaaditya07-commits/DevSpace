// Editor groups for the IDE's split view. Group 0 is the editor model's own tab list (every open file); extra
// groups (1, 2, ...), side by side or stacked, show the files split or dragged into them. Closing a tab in an extra
// group only removes it from there; closing in group 0 closes the file everywhere.
// Pure functions: the IDE keeps the state and the tests check every rule.

export type Split = { tabs: string[]; active: string | null };
export type Groups = { splits: Split[]; focus: number; dir: "row" | "column" };
export const NO_SPLIT: Groups = { splits: [], focus: 0, dir: "row" };

/** Opens a new split group (or adds to the focused split group when `newGroup` is false) with this file, and focuses it. */
export function split(g: Groups, path: string | null, dir: Groups["dir"] = g.dir, newGroup = false): Groups {
  if (!path) return g;
  if (newGroup || g.splits.length === 0) {
    const splits = [...g.splits, { tabs: [path], active: path }];
    return { splits, focus: splits.length, dir };
  }
  const idx = g.focus >= 1 && g.focus <= g.splits.length ? g.focus - 1 : 0;
  const target = g.splits[idx];
  const tabs = target.tabs.includes(path) ? target.tabs : [...target.tabs, path];
  const splits = g.splits.map((s, i) => (i === idx ? { tabs, active: path } : s));
  return { splits, focus: idx + 1, dir };
}

/** Always opens a brand-new editor group with this file. */
export const splitNew = (g: Groups, path: string | null, dir: Groups["dir"] = g.dir): Groups => split(g, path, dir, true);

/** Shows a file in the focused group (group 0 needs nothing: the editor model shows it). */
export function openInFocused(g: Groups, path: string): Groups {
  if (g.focus < 1 || g.focus > g.splits.length) return g;
  return split(g, path, g.dir, false);
}

/** Closes a tab in group `groupIdx` (>= 1); the group goes away with its last tab. */
export function closeInGroup(g: Groups, groupIdx: number, path: string): Groups {
  const s = g.splits[groupIdx - 1];
  if (!s || !s.tabs.includes(path)) return g;
  const i = s.tabs.indexOf(path);
  const tabs = s.tabs.filter((p) => p !== path);
  if (!tabs.length) return closeGroup(g, groupIdx);
  const active = s.active === path ? tabs[Math.min(i, tabs.length - 1)] : s.active;
  const splits = g.splits.map((x, idx) => (idx === groupIdx - 1 ? { tabs, active } : x));
  return { ...g, splits };
}

export function activateInGroup(g: Groups, groupIdx: number, path: string): Groups {
  const s = g.splits[groupIdx - 1];
  if (!s || !s.tabs.includes(path)) return g;
  const splits = g.splits.map((x, idx) => (idx === groupIdx - 1 ? { ...x, active: path } : x));
  return { ...g, splits, focus: groupIdx };
}

/** Moves a tab from `fromGroup` to `toGroup` (0 = primary, 1+ = split groups). */
export function moveTab(g: Groups, fromGroup: number, toGroup: number, path: string): Groups {
  if (fromGroup === toGroup || toGroup < 0 || toGroup > g.splits.length) return g;
  let next = g;
  if (toGroup >= 1) {
    const target = next.splits[toGroup - 1];
    const tabs = target.tabs.includes(path) ? target.tabs : [...target.tabs, path];
    next = {
      ...next,
      splits: next.splits.map((x, idx) => (idx === toGroup - 1 ? { tabs, active: path } : x)),
      focus: toGroup,
    };
  } else {
    next = { ...next, focus: 0 };
  }
  if (fromGroup >= 1) {
    const adjustedFrom = fromGroup;
    const prevFocus = next.focus;
    next = closeInGroup(next, adjustedFrom, path);
    // Keep focus on the destination group if it still exists
    if (toGroup === 0) next = { ...next, focus: 0 };
    else if (prevFocus >= 1 && next.splits.length > 0) {
      const destShift = fromGroup < toGroup && next.splits.length < g.splits.length ? toGroup - 1 : toGroup;
      next = { ...next, focus: Math.min(destShift, next.splits.length) };
    }
  }
  return next;
}

export const focus = (g: Groups, n: number): Groups => ({ ...g, focus: Math.max(0, Math.min(n, g.splits.length)) });

export function closeGroup(g: Groups, n: number): Groups {
  if (n < 1 || n > g.splits.length) return g;
  const splits = g.splits.filter((_, i) => i !== n - 1);
  const nextFocus = g.focus === n ? Math.min(n - 1, splits.length) : g.focus > n ? g.focus - 1 : g.focus;
  return { ...g, splits, focus: nextFocus };
}

/** Keeps split groups in step with the open files: closed or deleted files leave them, renames follow. */
export function reconcile(g: Groups, open: string[], renamed?: { from: string; to: string }): Groups {
  if (!g.splits.length) return g;
  const map = (p: string) => (renamed && (p === renamed.from || p.startsWith(`${renamed.from}/`)) ? renamed.to + p.slice(renamed.from.length) : p);
  const set = new Set(open);
  let changed = false;
  const splits: Split[] = [];
  for (const s of g.splits) {
    const tabs = s.tabs.map(map).filter((p) => set.has(p));
    if (!tabs.length) {
      changed = true;
      continue;
    }
    const active = s.active && set.has(map(s.active)) ? map(s.active) : tabs[0];
    if (tabs.length !== s.tabs.length || tabs.some((p, i) => p !== s.tabs[i]) || active !== s.active) changed = true;
    splits.push({ tabs, active });
  }
  const nextFocus = Math.min(g.focus, splits.length);
  if (!changed && nextFocus === g.focus) return g;
  return { ...g, splits, focus: nextFocus };
}

/** The file the focused group shows: what save, find, format and the breadcrumbs act on. */
export const focusedPath = (g: Groups, firstActive: string | null) =>
  g.focus >= 1 && g.splits[g.focus - 1] ? g.splits[g.focus - 1].active : firstActive;
