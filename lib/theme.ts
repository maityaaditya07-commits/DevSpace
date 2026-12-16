import { useEffect } from "react";
import { setStored, useStored } from "./store";

export type Theme = "dark" | "light";

export type AccentPreset = {
  id: string;
  label: string;
  color: string;
  hover: string;
  lightText: string;
};

export const ACCENT_PRESETS: AccentPreset[] = [
  { id: "nvidia", label: "NVIDIA Green", color: "#76b900", hover: "#8ad400", lightText: "#3d6200" },
  { id: "cyan", label: "Cyan", color: "#06b6d4", hover: "#22d3ee", lightText: "#0e7490" },
  { id: "blue", label: "Blue", color: "#3b82f6", hover: "#60a5fa", lightText: "#1d4ed8" },
  { id: "violet", label: "Violet", color: "#8b5cf6", hover: "#a78bfa", lightText: "#6d28d9" },
  { id: "amber", label: "Amber", color: "#f59e0b", hover: "#fbbf24", lightText: "#b45309" },
  { id: "rose", label: "Rose", color: "#f43f5e", hover: "#fb7185", lightText: "#be123c" },
];

export const DEFAULT_ACCENT = ACCENT_PRESETS[0].color;

function hexToRgb(hex: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function adjustHex(hex: string, factor: number): string {
  const rgb = hexToRgb(hex);
  if (!rgb) return hex;
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  const [r, g, b] = rgb.map((c) => (factor >= 1 ? clamp(c + (255 - c) * (factor - 1)) : clamp(c * factor)));
  return `#${((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1)}`;
}

export function cleanAccent(raw: string | null | undefined): string {
  return raw && /^#[0-9a-f]{6}$/i.test(raw.trim()) ? raw.trim().toLowerCase() : DEFAULT_ACCENT;
}

export function applyAccent(accent: string, theme: Theme) {
  if (typeof document === "undefined") return;
  const s = document.documentElement.style;
  const clean = cleanAccent(accent);
  if (clean === DEFAULT_ACCENT) {
    s.removeProperty("--nv");
    s.removeProperty("--nv-hover");
    s.removeProperty("--nv-text");
    s.removeProperty("--syn-kw");
    s.removeProperty("--glow");
    return;
  }
  const preset = ACCENT_PRESETS.find((p) => p.color === clean);
  const hover = preset ? preset.hover : adjustHex(clean, 1.18);
  const lightText = preset ? preset.lightText : adjustHex(clean, 0.58);
  const rgb = hexToRgb(clean);
  s.setProperty("--nv", clean);
  s.setProperty("--nv-hover", hover);
  s.setProperty("--nv-text", theme === "light" ? lightText : clean);
  s.setProperty("--syn-kw", theme === "light" ? lightText : clean);
  if (rgb) s.setProperty("--glow", `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${theme === "light" ? 0.2 : 0.16})`);
}

type ViewTransitionDoc = Document & { startViewTransition?: (update: () => void) => unknown };

/** Switches the theme with a short crossfade where the browser supports it (and the user allows motion). */
function switchTheme(value: Theme, accent: string) {
  const apply = () => {
    document.documentElement.dataset.theme = value;
    applyAccent(accent, value);
    setStored("theme_mode", value);
  };
  const doc = document as ViewTransitionDoc;
  if (!doc.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) return apply();
  doc.startViewTransition(apply);
}

/** Device-wide theme and accent colour. An inline script in layout.tsx applies them before first paint. */
export function useTheme() {
  const raw = useStored("theme_mode");
  const rawAccent = useStored("accent_color");
  const theme: Theme = raw === "light" ? "light" : "dark";
  const accent = cleanAccent(rawAccent);

  useEffect(() => {
    if (raw !== undefined) document.documentElement.dataset.theme = theme;
  }, [raw, theme]);

  useEffect(() => {
    applyAccent(accent, theme);
  }, [accent, theme]);

  return {
    theme,
    setTheme: (value: Theme) => switchTheme(value, accent),
    accent,
    setAccent: (value: string) => setStored("accent_color", cleanAccent(value)),
  };
}
