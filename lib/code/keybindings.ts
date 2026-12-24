// Keyboard shortcuts for the IDE: defaults in VS Code's style (Cmd on macOS, Ctrl elsewhere), your own changes on top,
// chords ("mod+k z"), conflict detection and a warning for keys the browser or macOS keep for themselves.
// Key strings: parts joined by "+", modifiers first: "mod" (Cmd on macOS, Ctrl elsewhere), "ctrl", "alt", "shift",
// then one key ("p", "f12", "`", "pagedown", "\\"). A chord is two such strings separated by a space.

export type Bindings = Record<string, string>; // command id -> key string ("" = no shortcut)

/** The built-in shortcuts. Platform differences use "mac:" / "pc:" overrides. */
export const DEFAULT_BINDINGS: Record<string, string | { mac: string; pc: string }> = {
  save: "mod+s",
  saveAll: "mod+alt+s",
  quickOpen: "mod+p",
  palette: "mod+shift+p",
  goto: "ctrl+g",
  symbols: "mod+shift+o",
  find: "mod+f",
  replace: { mac: "mod+alt+f", pc: "ctrl+h" },
  searchFiles: "mod+shift+f",
  explorer: "mod+shift+e",
  scm: "ctrl+shift+g",
  problems: "mod+shift+m",
  sidebar: "mod+b",
  panel: "mod+j",
  terminal: "ctrl+`",
  format: "shift+alt+f",
  agent: { mac: "ctrl+mod+i", pc: "ctrl+alt+i" },
  lspDefinition: "f12",
  lspReferences: "shift+f12",
  peekDefinition: "alt+f12",
  implementation: "mod+f12",
  nextProblem: "f8",
  prevProblem: "shift+f8",
  lspRename: "f2",
  organizeImports: "shift+alt+o",
  quickFix: "mod+.",
  signature: "mod+shift+space",
  expand: { mac: "ctrl+shift+mod+arrowright", pc: "shift+alt+arrowright" },
  shrink: { mac: "ctrl+shift+mod+arrowleft", pc: "shift+alt+arrowleft" },
  joinLines: { mac: "ctrl+j", pc: "" },
  goBack: { mac: "ctrl+-", pc: "alt+arrowleft" },
  goForward: { mac: "ctrl+shift+-", pc: "alt+arrowright" },
  close: { mac: "ctrl+w", pc: "alt+w" },
  reopen: { mac: "ctrl+shift+t", pc: "alt+shift+t" }, // the browser keeps Cmd/Ctrl+Shift+T
  pin: "mod+k shift+enter",
  next: "ctrl+pagedown",
  prev: "ctrl+pageup",
  "ai-suggest": "alt+\\",
  run: "ctrl+alt+n",
  buildTask: "mod+shift+b",
  filePreview: "mod+shift+v",
  filePreviewSide: "mod+k v",
  zen: "mod+k z",
  editorSettings: "mod+,",
  themes: "mod+k mod+t",
  keyboardShortcuts: "mod+k mod+s",
  fontBigger: "mod+=",
  fontSmaller: "mod+-",
  wordWrap: "alt+z",
  splitRight: "mod+\\",
  splitDown: "mod+k mod+\\",
  focusGroup1: "mod+1",
  focusGroup2: "mod+2",
};

const MODS = ["mod", "ctrl", "alt", "shift"] as const;
type Mod = (typeof MODS)[number];
export type Combo = { mods: Set<Mod>; key: string };

const ALIASES: Record<string, string> = { esc: "escape", del: "delete", return: "enter", plus: "=", cmd: "mod", meta: "mod", option: "alt", opt: "alt", control: "ctrl" };

/** Parses "mod+shift+p" (one combo). Returns null for anything malformed. */
export function parseCombo(text: string): Combo | null {
  const parts = text.toLowerCase().trim().split("+").map((p) => ALIASES[p] ?? p);
  // "+" itself as the key ("mod++") leaves an empty last part.
  if (text.endsWith("++")) parts.splice(parts.length - 2, 2, "=");
  const key = parts.pop();
  if (!key || (MODS as readonly string[]).includes(key)) return null;
  const mods = new Set<Mod>();
  for (const m of parts) {
    if (!(MODS as readonly string[]).includes(m)) return null;
    mods.add(m as Mod);
  }
  return { mods, key };
}

export const parseKeys = (text: string): Combo[] | null => {
  const steps = text.trim().split(/\s+/).filter(Boolean);
  if (!steps.length || steps.length > 2) return null;
  const combos = steps.map(parseCombo);
  return combos.every(Boolean) ? (combos as Combo[]) : null;
};

/** The key a keyboard event stands for, in the same vocabulary (layout-independent for letters and digits). */
export function eventKey(e: Pick<KeyboardEvent, "key" | "code">): string {
  if (/^Key[A-Z]$/.test(e.code)) return e.code.slice(3).toLowerCase();
  if (/^Digit\d$/.test(e.code)) return e.code.slice(5);
  if (e.code === "Backquote") return "`";
  if (e.code === "Backslash") return "\\";
  if (e.code === "Equal") return "=";
  if (e.code === "Minus") return "-";
  if (e.code === "Comma") return ",";
  if (e.code === "Period") return ".";
  if (e.code === "Slash") return "/";
  if (e.key === " " || e.code === "Space") return "space";
  return e.key.toLowerCase();
}

type KeyEvent = Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;

/** Whether an event is this combo. On macOS "mod" is Cmd and "ctrl" is Control; elsewhere both are Ctrl. */
export function matches(e: KeyEvent, c: Combo, mac: boolean): boolean {
  const wantMeta = mac && c.mods.has("mod");
  const wantCtrl = mac ? c.mods.has("ctrl") : c.mods.has("ctrl") || c.mods.has("mod");
  return e.metaKey === wantMeta && e.ctrlKey === wantCtrl && e.altKey === c.mods.has("alt") && e.shiftKey === c.mods.has("shift") && eventKey(e) === c.key;
}

/** A key string recorded from an event (for the shortcut editor), or null for a lone modifier. */
export function recordEvent(e: KeyEvent, mac: boolean): string | null {
  const key = eventKey(e);
  if (["meta", "control", "alt", "shift", "os"].includes(key)) return null;
  const mods: string[] = [];
  if (mac ? e.metaKey : e.ctrlKey) mods.push("mod");
  if (mac && e.ctrlKey) mods.push("ctrl");
  if (e.altKey) mods.push("alt");
  if (e.shiftKey) mods.push("shift");
  return [...mods, key].join("+");
}

const MAC_SYMBOL: Record<string, string> = { mod: "⌘", ctrl: "⌃", alt: "⌥", shift: "⇧" };
const KEY_LABEL: Record<string, string> = { pagedown: "PageDown", pageup: "PageUp", escape: "Esc", enter: "Enter", arrowup: "↑", arrowdown: "↓", arrowleft: "←", arrowright: "→", space: "Space", "\\": "\\" };

/** "⇧⌘P" on macOS, "Ctrl+Shift+P" elsewhere; chords separated by a space. */
export function formatKeys(text: string, mac: boolean): string {
  const combos = parseKeys(text);
  if (!combos) return text;
  return combos.map((c) => {
    const key = KEY_LABEL[c.key] ?? (c.key.length === 1 ? c.key.toUpperCase() : c.key.replace(/^f(\d+)$/, "F$1"));
    if (mac) return ["ctrl", "alt", "shift", "mod"].filter((m) => c.mods.has(m as Mod)).map((m) => MAC_SYMBOL[m]).join("") + key;
    const order: Mod[] = ["ctrl", "mod", "alt", "shift"];
    const names = [...new Set(order.filter((m) => c.mods.has(m)).map((m) => (m === "mod" ? "Ctrl" : m === "ctrl" ? "Ctrl" : m === "alt" ? "Alt" : "Shift")))];
    return [...names, key].join("+");
  }).join(" ");
}

/** The shortcuts in effect: the defaults for this platform with your changes on top ("" removes one). */
export function resolveBindings(mine: Bindings | null | undefined, mac: boolean): Bindings {
  const out: Bindings = {};
  for (const [id, v] of Object.entries(DEFAULT_BINDINGS)) out[id] = typeof v === "string" ? v : mac ? v.mac : v.pc;
  for (const [id, v] of Object.entries(mine ?? {})) if (typeof v === "string" && (v === "" || parseKeys(v))) out[id] = v.trim().toLowerCase();
  return out;
}

/** Keys used by more than one command: key -> commands. */
export function conflicts(bindings: Bindings, mac: boolean): Map<string, string[]> {
  const byKey = new Map<string, string[]>();
  for (const [id, keys] of Object.entries(bindings)) {
    if (!keys) continue;
    const norm = formatKeys(keys, mac);
    byKey.set(norm, [...(byKey.get(norm) ?? []), id]);
  }
  return new Map([...byKey].filter(([, ids]) => ids.length > 1));
}

// Keys the browser or macOS act on before (or instead of) the page: binding them won't work reliably.
const RESERVED_MAC = ["mod+q", "mod+w", "mod+t", "mod+n", "mod+shift+n", "mod+h", "mod+m", "mod+tab", "mod+space", "mod+l", "mod+r", "mod+shift+t"];
const RESERVED_PC = ["ctrl+w", "ctrl+t", "ctrl+n", "ctrl+shift+n", "ctrl+tab", "ctrl+l", "ctrl+r", "alt+f4", "ctrl+shift+t"];

export function reservedReason(keys: string, mac: boolean): string | null {
  const first = keys.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  const pc = first.replace(/^mod\+/, "ctrl+");
  if ((mac ? RESERVED_MAC : RESERVED_PC).includes(mac ? first : pc)) return mac ? "macOS or the browser uses this shortcut, so it may never reach DevSpace." : "The browser uses this shortcut, so it may never reach DevSpace.";
  return null;
}

/**
 * Matches key presses against the bindings, including two-step chords. Returns the command to run, "pending" after the
 * first half of a chord, or null.
 */
export class KeyMatcher {
  private pending: { combos: [string, Combo[]][]; at: number } | null = null;
  private bindings: [string, Combo[]][] = [];
  private mac: boolean;
  private now: () => number;
  constructor(bindings: Bindings, mac: boolean, now: () => number = Date.now) {
    this.mac = mac;
    this.now = now;
    this.set(bindings);
  }
  set(bindings: Bindings) {
    this.bindings = Object.entries(bindings).flatMap(([id, k]) => {
      const c = k ? parseKeys(k) : null;
      return c ? [[id, c] as [string, Combo[]]] : [];
    });
    this.pending = null;
  }
  press(e: KeyEvent): string | "pending" | null {
    if (["meta", "control", "alt", "shift", "os"].includes(e.key.toLowerCase())) return null; // a lone modifier
    if (this.pending && this.now() - this.pending.at < 1500) {
      const hit = this.pending.combos.find(([, c]) => matches(e, c[1], this.mac));
      this.pending = null;
      return hit ? hit[0] : null;
    }
    this.pending = null;
    const single = this.bindings.find(([, c]) => c.length === 1 && matches(e, c[0], this.mac));
    if (single) return single[0];
    const chords = this.bindings.filter(([, c]) => c.length === 2 && matches(e, c[0], this.mac));
    if (chords.length) {
      this.pending = { combos: chords, at: this.now() };
      return "pending";
    }
    return null;
  }
}
