// Colour themes for the IDE. A theme is a set of values for DevSpace's own colour tokens, applied to the IDE only, so
// every panel follows it. Themes made for VS Code can be imported (their colours, never code).
import { useMemo } from "react";
import { useExtensions } from "./extensions";
import { readUser, setUserString, useUserJson, useUserString, writeUser } from "../store";

export type IdeTheme = { id: string; name: string; dark: boolean; colors: Partial<Record<ColorToken, string>> };
export const COLOR_TOKENS = ["bg", "side", "surface", "surface-2", "raised", "line", "fg", "muted", "faint", "code-bg", "syn-kw", "syn-str", "syn-num", "syn-fn", "syn-type", "syn-attr"] as const;
export type ColorToken = (typeof COLOR_TOKENS)[number];

const theme = (id: string, name: string, dark: boolean, v: string): IdeTheme => ({ id, name, dark, colors: Object.fromEntries(v.trim().split(/\s+/).map((c, i) => [COLOR_TOKENS[i], c])) });

/** Order of the values: see COLOR_TOKENS. The first theme follows DevSpace's own light or dark look. */
export const THEMES: IdeTheme[] = [
  { id: "devspace", name: "DevSpace (follows the app)", dark: true, colors: {} },
  theme("midnight", "Midnight", true, "#0f1420 #0b0f19 #182033 #223049 #161d2e #27324a #e2e8f4 #a5b1c9 #8391ad #0b0f19 #8ab4ff #b8dd8f #f2b27a #7fd3e8 #d3a6f5 #9cc4d8"),
  theme("ember", "Ember", true, "#1b1714 #15110f #28211d #372e28 #231d19 #3d332c #f1e7dc #c0b1a2 #9d8d7e #15110f #ff9d6b #d9c26a #e58fb0 #8fc7b5 #a9b8f0 #d6b58c"),
  theme("forest", "Forest", true, "#101714 #0b110f #1a2520 #24342c #17211c #2a3b33 #e3eee7 #a6b8ad #84988c #0b110f #8fd694 #e6cf86 #f0a58a #86c9dc #c7b2ee #a3c9b5"),
  theme("contrast", "High contrast", true, "#000000 #000000 #1a1a1a #333333 #0d0d0d #8a8a8a #ffffff #e6e6e6 #c4c4c4 #000000 #a6ff4d #ffd866 #ffb38a #7fd8ff #dcb8ff #9be8f0"),
  theme("paper", "Paper", false, "#faf7f0 #f2eee4 #efeadf #e2dbcc #fffdf8 #dad2c1 #2b2620 #575046 #6d6558 #f2eee4 #8a3b12 #4a6410 #96400a #0d5a78 #6a3a92 #1b6157"),
  theme("daylight", "Daylight", false, "#ffffff #f5f7fa #eef1f6 #dfe5ee #ffffff #d5dce7 #1a2230 #47536a #5d6980 #f5f7fa #2450b8 #2c6a1d #9a4300 #0b6376 #7a36a6 #44546e"),
];

const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/** A stored or imported theme made safe: known tokens and plain hex colours only. */
export function cleanTheme(raw: unknown): IdeTheme | null {
  const t = raw as Partial<IdeTheme> | null;
  if (!t || typeof t !== "object" || typeof t.id !== "string" || typeof t.name !== "string" || !t.colors || typeof t.colors !== "object") return null;
  const colors: IdeTheme["colors"] = {};
  for (const k of COLOR_TOKENS) {
    const v = (t.colors as Record<string, unknown>)[k];
    if (typeof v === "string" && HEX.test(v)) colors[k] = v;
  }
  return { id: t.id.slice(0, 80), name: t.name.slice(0, 80), dark: t.dark !== false, colors };
}

const NONE: unknown[] = [];
const KEY = "ide-themes";
const cleanAll = (raw: unknown[]) => (Array.isArray(raw) ? raw.map(cleanTheme).filter((t): t is IdeTheme => !!t) : []);
export const readThemes = () => cleanAll(readUser<unknown[]>(KEY, NONE));
export const saveThemes = (list: IdeTheme[]) => writeUser(KEY, list);
export const chooseTheme = (id: string) => setUserString("ide-theme", id);

/** Every theme to choose from, and the one in use. */
export function useIdeThemes(): { themes: IdeTheme[]; mine: IdeTheme[]; current: IdeTheme } {
  const raw = useUserJson<unknown[]>(KEY, NONE);
  const id = useUserString("ide-theme");
  const extensions = useExtensions();
  return useMemo(() => {
    const mine = cleanAll(raw);
    const themes = [...THEMES, ...mine, ...extensions.filter((e) => e.enabled).flatMap((e) => cleanAll(e.themes ?? []))];
    return { themes, mine, current: themes.find((t) => t.id === id) ?? THEMES[0] };
  }, [raw, id, extensions]);
}

/** The theme as CSS variables for the IDE's outer element. */
export function themeStyle(t: IdeTheme): Record<string, string> {
  if (!Object.keys(t.colors).length) return {};
  const vars = Object.fromEntries(Object.entries(t.colors).map(([k, v]) => [`--${k}`, v]));
  return { ...vars, colorScheme: t.dark ? "dark" : "light", background: "var(--bg)", color: "var(--fg)", ...(t.dark ? {} : { "--nv-text": "#3d6200" }) };
}

// ---------------------------------------------------------------- colour maths and VS Code themes

type Rgb = [number, number, number];
export function rgb(hex: string): Rgb {
  const h = hex.slice(1);
  const full = h.length < 6 ? [...h.slice(0, 3)].map((c) => c + c).join("") : h.slice(0, 6);
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as Rgb;
}
const toHex = (c: number[]) => `#${c.map((n) => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, "0")).join("")}`;
/** `part` of b mixed into a. */
export const mix = (a: string, b: string, part: number) => toHex(rgb(a).map((n, i) => n + (rgb(b)[i] - n) * part));
const luminance = (hex: string) => {
  const [r, g, b] = rgb(hex).map((n) => (n / 255 <= 0.03928 ? n / 255 / 12.92 : ((n / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
/** WCAG contrast, 1 to 21. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
/** Moves a colour towards the text colour until it can be read on the background. */
const readable = (color: string, bg: string, fg: string, min: number) => {
  for (let part = 0; part <= 1; part += 0.1) if (contrast(mix(color, fg, part), bg) >= min) return mix(color, fg, part);
  return fg;
};

const SCOPES: [ColorToken, string[]][] = [
  ["syn-kw", ["keyword.control", "keyword", "storage.type", "storage"]],
  ["syn-str", ["string.quoted", "string"]],
  ["syn-num", ["constant.numeric", "constant.language", "constant"]],
  ["syn-fn", ["entity.name.function", "support.function"]],
  ["syn-type", ["entity.name.type", "entity.name.class", "support.class", "entity.name.tag", "support.type"]],
  ["syn-attr", ["entity.other.attribute-name", "variable.other.property", "meta.object-literal.key", "variable"]],
  ["faint", ["comment"]],
];

/** A VS Code colour theme file as an IDE theme. Colours it leaves out are worked out from its background and text. */
export function themeFromVsCode(file: unknown, name?: string): IdeTheme {
  const f = file as { name?: unknown; type?: unknown; colors?: Record<string, unknown>; tokenColors?: { scope?: string | string[]; settings?: { foreground?: string } }[] } | null;
  const hex = (v: unknown) => (typeof v === "string" && HEX.test(v) ? toHex(rgb(v)) : null);
  const of = (...keys: string[]) => keys.map((k) => hex(f?.colors?.[k])).find(Boolean) ?? null;
  const bg = of("editor.background");
  if (!f || typeof f !== "object" || !bg) throw new Error("That is not a VS Code colour theme: it has no editor.background colour.");
  const dark = luminance(bg) < 0.4;
  const fg = of("editor.foreground", "foreground") ?? (dark ? "#e6e6e6" : "#1f1f1f");
  const step = (part: number) => mix(bg, fg, part);
  const colors: IdeTheme["colors"] = {
    bg, fg: readable(fg, bg, dark ? "#ffffff" : "#000000", 7),
    side: of("sideBar.background", "activityBar.background") ?? bg,
    surface: step(0.06), "surface-2": step(0.13), raised: of("editorWidget.background", "dropdown.background") ?? step(0.05),
    line: step(0.16), muted: step(0.72), faint: step(0.55), "code-bg": of("terminal.background", "panel.background") ?? bg,
  };
  const rules = (Array.isArray(f.tokenColors) ? f.tokenColors : []).flatMap((r) => {
    const color = hex(r?.settings?.foreground);
    const scopes = Array.isArray(r?.scope) ? r.scope : typeof r?.scope === "string" ? r.scope.split(",") : [];
    return color ? scopes.map((s) => [String(s).trim(), color] as const) : [];
  });
  for (const [token, wanted] of SCOPES) {
    const hit = wanted.map((w) => rules.findLast(([s]) => s === w) ?? rules.findLast(([s]) => s.startsWith(`${w}.`))).find(Boolean);
    if (hit) colors[token] = hit[1];
    else colors[token] ??= colors.fg;
  }
  for (const k of ["muted", "faint", "syn-kw", "syn-str", "syn-num", "syn-fn", "syn-type", "syn-attr"] as const) colors[k] = readable(colors[k]!, bg, colors.fg!, k === "faint" ? 3.5 : 4.5);
  const title = (name ?? (typeof f.name === "string" ? f.name : "")).trim() || "Imported theme";
  return cleanTheme({ id: `vs-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`, name: title, dark, colors })!;
}
