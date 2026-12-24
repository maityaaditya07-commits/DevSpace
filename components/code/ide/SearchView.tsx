"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import DiffView from "../DiffView";
import { Icon } from "@/components/Icons";
import { displayPath, splitKey } from "@/lib/code/folders";
import { queryRegex, replacementFor, type FindQuery } from "@/lib/code/text";
import { diffLines } from "@/lib/diff";

export type SearchFn = (pattern: string, opts: { caseSensitive: boolean; include: string; exclude: string }) => Promise<{ hits: string[]; truncated: boolean }>;
export type ReplaceChange = { path: string; before: string; after: string; count: number };
type Hit = { path: string; line: number; text: string };

/** Search and replace across project files (Cmd/Ctrl+Shift+F). Real folders are searched by the local service, skipping ignored folders. */
export default function SearchView({ search, readFile, onReplaceAll, onOpen, focusSeq }: {
  search: SearchFn;
  readFile?: (path: string) => Promise<string | null>;
  onReplaceAll?: (changes: ReplaceChange[]) => Promise<{ saved: number; conflicts: string[]; errors: string[] }>;
  onOpen: (path: string, line: number) => void;
  focusSeq: number;
}) {
  const [q, setQ] = useState<FindQuery>({ text: "" });
  const [include, setInclude] = useState("");
  const [exclude, setExclude] = useState("");
  const [showReplace, setShowReplace] = useState(false);
  const [replaceText, setReplaceText] = useState("");
  const [result, setResult] = useState<{ hits: Hit[]; truncated: boolean; error?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<ReplaceChange[] | null>(null);
  const [applying, setApplying] = useState(false);
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [focusSeq]);

  const runSearch = useMemo(() => ({ q, include, exclude }), [q, include, exclude]);
  const [refreshTick, setRefreshTick] = useState(0);

  useEffect(() => {
    const re = queryRegex(runSearch.q);
    if (re === null) return;
    let live = true;
    const t = setTimeout(async () => {
      if (typeof re === "string") {
        if (live) setResult({ hits: [], truncated: false, error: re });
        return;
      }
      setBusy(true);
      try {
        const r = await search(re.source, { caseSensitive: !!runSearch.q.caseSensitive, include: runSearch.include, exclude: runSearch.exclude });
        const hits = r.hits.map((h) => {
          const m = /^(.*?):(\d+): (.*)$/.exec(h);
          return m ? { path: m[1], line: Number(m[2]), text: m[3] } : { path: h, line: 1, text: "" };
        });
        if (live) setResult({ hits, truncated: r.truncated });
      } catch (e) {
        if (live) setResult({ hits: [], truncated: false, error: (e as Error).message });
      } finally {
        if (live) setBusy(false);
      }
    }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [runSearch, search, refreshTick]);

  const groups = useMemo(() => {
    const map = new Map<string, Hit[]>();
    for (const h of result?.hits ?? []) map.set(h.path, [...(map.get(h.path) ?? []), h]);
    return [...map];
  }, [result]);
  const re = queryRegex({ ...q, text: q.text });

  async function prepareReplaceAll() {
    if (!readFile || !(re instanceof RegExp) || !groups.length) return;
    setBusy(true);
    try {
      const globalRe = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
      const changes: ReplaceChange[] = [];
      for (const [path] of groups) {
        const before = await readFile(path);
        if (before === null) continue;
        let count = 0;
        const after = before.replace(globalRe, (m) => { count++; return replacementFor(m, q, replaceText); });
        if (count > 0 && after !== before) changes.push({ path, before, after, count });
      }
      if (changes.length) setPreview(changes);
    } finally {
      setBusy(false);
    }
  }

  async function confirmReplaceAll() {
    if (!preview || !onReplaceAll) return;
    setApplying(true);
    try {
      await onReplaceAll(preview);
      setPreview(null);
      setRefreshTick((n) => n + 1);
    } finally {
      setApplying(false);
    }
  }

  const toggle = (k: "caseSensitive" | "wholeWord" | "regex", label: string, title: string) => (
    <button onClick={() => setQ((x) => ({ ...x, [k]: !x[k] }))} aria-pressed={!!q[k]} title={title} className={`grid h-5 min-w-5 place-items-center rounded px-0.5 font-mono text-[11px] ${q[k] ? "bg-nv/30 text-fg outline outline-1 outline-nv" : "text-muted hover:bg-surface-2"}`}>{label}</button>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col text-[13px]">
      <div className="space-y-1.5 px-3 pb-2">
        <div className="flex items-center gap-1">
          {readFile && onReplaceAll && (
            <button onClick={() => setShowReplace((v) => !v)} aria-expanded={showReplace} title="Toggle Replace" className="grid size-6 shrink-0 place-items-center rounded text-muted hover:bg-surface-2 hover:text-fg">
              <Icon name="chevronRight" className={`size-3.5 transition-transform ${showReplace ? "rotate-90" : ""}`} />
            </button>
          )}
          <div className="flex h-7 min-w-0 flex-1 items-center rounded border border-line bg-bg pr-1 focus-within:border-nv">
            <input ref={input} value={q.text} onChange={(e) => { const v = e.target.value; setQ((x) => ({ ...x, text: v })); if (!v) setResult(null); }} placeholder="Search" aria-label="Search in files" className="min-w-0 flex-1 bg-transparent px-2 outline-none" />
            {toggle("caseSensitive", "Aa", "Match Case")}
            {toggle("wholeWord", "ab", "Match Whole Word")}
            {toggle("regex", ".*", "Use Regular Expression")}
          </div>
        </div>
        {showReplace && (
          <div className="flex items-center gap-1 pl-7">
            <input value={replaceText} onChange={(e) => setReplaceText(e.target.value)} placeholder="Replace" aria-label="Replace in files" className="h-7 min-w-0 flex-1 rounded border border-line bg-bg px-2 outline-none focus:border-nv" />
            <button
              onClick={() => void prepareReplaceAll()}
              disabled={busy || !groups.length || !(re instanceof RegExp)}
              title="Preview and replace across files"
              className="h-7 shrink-0 rounded border border-line px-2 text-xs text-fg hover:border-nv disabled:opacity-40"
            >
              Replace All…
            </button>
          </div>
        )}
        <input value={include} onChange={(e) => setInclude(e.target.value)} placeholder="Files to include, e.g. src, *.ts" aria-label="Files to include" className="h-6 w-full rounded border border-line bg-bg px-2 text-xs outline-none focus:border-nv" />
        <input value={exclude} onChange={(e) => setExclude(e.target.value)} placeholder="Files to exclude, e.g. *.test.ts, dist" aria-label="Files to exclude" className="h-6 w-full rounded border border-line bg-bg px-2 text-xs outline-none focus:border-nv" />
        {result && (
          <p className={`text-xs ${result.error ? "text-danger" : "text-muted"}`}>
            {result.error ?? (busy ? "Searching…" : `${result.hits.length}${result.truncated ? "+" : ""} result${result.hits.length === 1 ? "" : "s"} in ${groups.length} file${groups.length === 1 ? "" : "s"}${result.truncated ? " (refine the search to see all)" : ""}`)}
          </p>
        )}
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto pb-2">
        {groups.map(([path, hits]) => {
          const shown = displayPath(path);
          const extra = splitKey(path);
          const fileName = shown.split("/").pop();
          const dir = shown.includes("/") ? shown.slice(0, shown.lastIndexOf("/")) : "";
          return (
            <li key={path}>
              <button onClick={() => setClosed((c) => { const n = new Set(c); if (n.has(path)) n.delete(path); else n.add(path); return n; })} className="flex w-full items-center gap-1 px-2 py-0.5 text-left hover:bg-surface">
                <Icon name="chevronRight" className={`size-3.5 shrink-0 transition-transform ${closed.has(path) ? "" : "rotate-90"}`} />
                <span className="shrink-0 text-fg">{fileName}</span>
                {extra && <span className="shrink-0 rounded bg-surface-2 px-1 text-[10px] text-nv-text">{extra.name}</span>}
                <span className="truncate text-xs text-faint">{extra ? (extra.rel.includes("/") ? extra.rel.slice(0, extra.rel.lastIndexOf("/")) : "") : dir}</span>
                <span className="ml-auto shrink-0 rounded-full bg-surface-2 px-1.5 text-[11px] text-muted">{hits.length}</span>
              </button>
              {!closed.has(path) && (
                <ul>
                  {hits.map((h, i) => (
                    <li key={i}>
                      <button onClick={() => onOpen(h.path, h.line)} title={`${shown}:${h.line}`} className="block w-full truncate py-0.5 pl-8 pr-2 text-left text-muted hover:bg-surface hover:text-fg">
                        <Highlighted text={h.text} re={re instanceof RegExp ? re : null} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      {preview && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4" onMouseDown={(e) => e.target === e.currentTarget && !applying && setPreview(null)}>
          <div role="dialog" aria-label="Review Replace All" className="popover flex max-h-[80vh] w-[min(760px,95vw)] flex-col overflow-hidden rounded-lg border border-line bg-surface shadow-2xl">
            <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
              <div>
                <h2 className="text-sm font-semibold text-fg">Review Replace All</h2>
                <p className="text-xs text-faint">{preview.reduce((n, c) => n + c.count, 0)} replacement(s) across {preview.length} file(s)</p>
              </div>
              <button onClick={() => !applying && setPreview(null)} aria-label="Cancel" className="text-muted hover:text-fg"><Icon name="x" className="size-4" /></button>
            </div>
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
              {preview.map((c) => (
                <div key={c.path} className="overflow-hidden rounded border border-line">
                  <div className="flex items-center justify-between bg-surface-2 px-3 py-1 text-xs">
                    <span className="font-mono text-fg">{displayPath(c.path)}</span>
                    <span className="text-faint">{c.count} match{c.count === 1 ? "" : "es"}</span>
                  </div>
                  <div className="max-h-56 overflow-auto bg-bg">
                    <DiffView lines={diffLines(c.before, c.after).filter((l) => l.t !== " ")} />
                  </div>
                </div>
              ))}
            </div>
            <div className="flex justify-end gap-2 border-t border-line px-4 py-2.5">
              <button onClick={() => setPreview(null)} disabled={applying} className="h-8 rounded-md border border-line px-3 text-xs text-muted hover:text-fg disabled:opacity-40">Cancel</button>
              <button onClick={() => void confirmReplaceAll()} disabled={applying} className="h-8 rounded-md bg-nv px-3 text-xs font-medium text-on-nv disabled:opacity-40">
                {applying ? "Applying…" : `Replace in ${preview.length} file${preview.length === 1 ? "" : "s"}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Highlighted({ text, re }: { text: string; re: RegExp | null }) {
  if (!re) return <>{text}</>;
  const parts: React.ReactNode[] = [];
  let last = 0;
  const g = new RegExp(re.source, re.flags);
  for (let m = g.exec(text); m && parts.length < 40; m = g.exec(text)) {
    if (!m[0]) { g.lastIndex++; continue; }
    parts.push(text.slice(last, m.index), <mark key={m.index} className="rounded-sm bg-warn/30 text-fg">{m[0]}</mark>);
    last = m.index + m[0].length;
  }
  parts.push(text.slice(last));
  return <>{parts}</>;
}
