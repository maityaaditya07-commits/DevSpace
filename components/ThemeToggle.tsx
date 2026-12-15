"use client";
import { useTheme } from "@/lib/theme";
import { Icon } from "./Icons";

export default function ThemeToggle({ className = "" }: { className?: string }) {
  const { theme, setTheme } = useTheme();
  const next = theme === "dark" ? "light" : "dark";
  return (
    <button
      onClick={() => setTheme(next)}
      aria-label={`Switch to ${next} theme`}
      className={`grid size-9 place-items-center rounded-lg text-muted transition-colors hover:bg-surface hover:text-fg ${className}`}
    >
      <Icon name={theme === "dark" ? "sun" : "moon"} className="size-[18px]" />
    </button>
  );
}
