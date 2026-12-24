import { fileBadge } from "@/lib/code/file-icons";
import { useUserString } from "@/lib/store";

export type IconStyle = "color" | "plain" | "none";
export const useIconStyle = (): IconStyle => {
  const v = useUserString("code:file-icons");
  return v === "plain" || v === "none" ? v : "color";
};

/** A file's badge, in the style chosen in Preferences. */
export default function FileIcon({ path, className = "w-[22px] pl-0.5" }: { path: string; className?: string }) {
  const style = useIconStyle();
  if (style === "none") return null;
  const { text, tone } = fileBadge(path);
  return <span aria-hidden className={`shrink-0 text-center text-[9px] font-bold ${style === "plain" ? "text-nv-text" : tone} ${className}`}>{text}</span>;
}
