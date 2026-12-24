// The IDE's editor settings, saved per account. Values are checked and clamped, so a bad stored value can't break the editor.
import { useMemo } from "react";
import { readUser, useUserJson, writeUser } from "../store";

export type EditorSettings = {
  fontFamily: string; // CSS font list
  fontSize: number; // px
  lineHeight: number; // multiple of the font size
  tabSize: "auto" | 2 | 4 | 8; // auto: detected from each file
  wordWrap: boolean;
  whitespace: boolean; // show spaces and tabs
  lineNumbers: boolean;
  stickyScroll: boolean; // keep the headings of the blocks you are in at the top
  bracketColors: boolean;
  indentGuides: boolean;
  autoSpacing: boolean; // spaces around signs in a line you finish with Enter
  formatOnSave: boolean;
  trimOnSave: boolean; // spaces at the ends of lines
  finalNewline: boolean; // end saved files with a line break
};

export const EDITOR_DEFAULTS: EditorSettings = {
  fontFamily: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace',
  fontSize: 13.5,
  lineHeight: 1.6,
  tabSize: "auto",
  wordWrap: false,
  whitespace: false,
  lineNumbers: true,
  stickyScroll: true,
  bracketColors: true,
  indentGuides: true,
  autoSpacing: true,
  formatOnSave: false,
  trimOnSave: false,
  finalNewline: false,
};

const KEY = "ide-editor";
const NONE = {};

/** Stored values made safe: unknown fields dropped, numbers clamped, a font list without anything that could escape CSS. */
export function cleanSettings(raw: unknown): EditorSettings {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const num = (v: unknown, min: number, max: number, d: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : d);
  const font = typeof r.fontFamily === "string" && /^[\w\s"',.-]{1,200}$/.test(r.fontFamily) ? r.fontFamily : EDITOR_DEFAULTS.fontFamily;
  return {
    fontFamily: font,
    fontSize: Math.round(num(r.fontSize, 8, 32, EDITOR_DEFAULTS.fontSize) * 2) / 2,
    lineHeight: Math.round(num(r.lineHeight, 1, 2.5, EDITOR_DEFAULTS.lineHeight) * 10) / 10,
    tabSize: r.tabSize === 2 || r.tabSize === 4 || r.tabSize === 8 ? r.tabSize : "auto",
    wordWrap: r.wordWrap === true,
    whitespace: r.whitespace === true,
    lineNumbers: r.lineNumbers !== false,
    stickyScroll: r.stickyScroll !== false,
    bracketColors: r.bracketColors !== false,
    indentGuides: r.indentGuides !== false,
    autoSpacing: r.autoSpacing !== false,
    formatOnSave: r.formatOnSave === true,
    trimOnSave: r.trimOnSave === true,
    finalNewline: r.finalNewline === true,
  };
}

export function useEditorSettings(): EditorSettings {
  const raw = useUserJson<Record<string, unknown>>(KEY, NONE);
  return useMemo(() => cleanSettings(raw), [raw]);
}
export const readEditorSettings = () => cleanSettings(readUser<Record<string, unknown>>(KEY, {}));
export function setEditorSettings(patch: Partial<EditorSettings>) {
  writeUser(KEY, cleanSettings({ ...readEditorSettings(), ...patch }));
}
