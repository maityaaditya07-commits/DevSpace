import Image from "next/image";
import { APP_NAME } from "@/lib/config";

export function Mark({ height = 24, className = "" }: { height?: number; className?: string }) {
  return <Image src="/nvidia-mark.png" alt="" width={Math.round(height * 1.5)} height={height} priority className={`h-auto shrink-0 ${className}`} />;
}

export function Brand({ size = 24, text = true }: { size?: number; text?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2.5">
      <Mark height={size} />
      {text && <span className="text-lg font-semibold tracking-tight">{APP_NAME}</span>}
    </span>
  );
}
