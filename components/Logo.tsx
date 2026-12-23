import { APP_NAME } from "@/lib/config";

/** The DevSpace mark: an open, rounded D. Also in app/icon.png, app/apple-icon.png and public/logo.svg. */
export function Mark({ height = 24, className = "" }: { height?: number; className?: string }) {
  return (
    <svg viewBox="8 7 47 50" width={Math.round(height * 0.94)} height={height} aria-hidden="true" className={`shrink-0 fill-nv ${className}`}>
      <path fillRule="evenodd" d="M15 7h15a25 25 0 0 1 0 50H15a7 7 0 0 1-7-7V14a7 7 0 0 1 7-7zM25 21a3 3 0 0 0-3 3v16a3 3 0 0 0 3 3h5a11 11 0 0 0 0-22z" />
    </svg>
  );
}

export function Brand({ size = 24, text = true }: { size?: number; text?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2.5">
      <Mark height={size} />
      {text && <span className="text-lg font-semibold tracking-tight">{APP_NAME}</span>}
    </span>
  );
}
