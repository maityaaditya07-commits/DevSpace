import type { Line } from "@/lib/diff";

/** Unified diff showing only the changed lines plus two lines of context. */
export default function DiffView({ lines, tall = false }: { lines: Line[]; tall?: boolean }) {
  const rows: React.ReactNode[] = [];
  let gap = false;

  lines.forEach((line, i) => {
    const near = lines.slice(Math.max(0, i - 2), i + 3).some((l) => l.t !== " ");
    if (!near) {
      if (!gap) rows.push(<div key={`gap${i}`} className="px-3 text-faint">⋯</div>);
      gap = true;
      return;
    }
    gap = false;
    rows.push(
      <div key={i} className={`whitespace-pre px-3 ${line.t === "+" ? "diff-add" : line.t === "-" ? "diff-del" : "text-faint"}`}>
        {line.t} {line.text}
      </div>,
    );
  });

  return <div className={`${tall ? "max-h-[60dvh]" : "max-h-72"} overflow-auto border-t border-line bg-code py-2 font-mono text-[13px] leading-5`}>{rows}</div>;
}
