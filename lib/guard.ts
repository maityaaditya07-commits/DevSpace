import { userIdOf } from "./server-auth";
import { supabaseConfigured } from "./supabase";

// Server-only protection for the routes that spend DevSpace's own keys: a same-site check and per-caller limits.
// Callers are told apart by IP until real accounts exist (then by user id). Counts live in this server's memory,
// so on a host that runs several copies each copy counts on its own: a floor, not a guarantee (a shared store
// such as the database replaces this when accounts arrive).

export type Kind = "chat" | "image" | "speech" | "video" | "transcribe" | "extract" | "search" | "read" | "models" | "health";
type Window = { ms: number; max: number; label: string };

const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000;
const w = (ms: number, max: number, label: string): Window => ({ ms, max, label });

/** Per caller. Generous for one person working normally; stops one caller from draining the shared free quotas. */
export const LIMITS: Record<Kind, Window[]> = {
  chat: [w(MIN, 20, "minute"), w(DAY, 400, "day")],
  image: [w(MIN, 3, "minute"), w(DAY, 40, "day")],
  speech: [w(MIN, 5, "minute"), w(DAY, 80, "day")],
  video: [w(HOUR, 3, "hour"), w(DAY, 8, "day")],
  transcribe: [w(MIN, 10, "minute"), w(DAY, 200, "day")],
  extract: [w(MIN, 6, "minute"), w(DAY, 100, "day")],
  search: [w(MIN, 20, "minute"), w(DAY, 200, "day")], // one deep research in Chat makes up to 7
  read: [w(MIN, 40, "minute"), w(DAY, 400, "day")],
  models: [w(MIN, 30, "minute")],
  health: [w(MIN, 10, "minute"), w(DAY, 500, "day")],
};

/** Marks a refusal as DevSpace's own limit, so clients don't treat it as the model being busy. */
export const LIMIT_HEADER = "X-DevSpace-Limit";

const MAX_CALLERS = 20_000; // bounds memory; the oldest callers are forgotten first
const hits = new Map<string, number[]>();

/** The caller's address. Hosts like Vercel overwrite these headers, so a client can't pick its own; locally there is none. */
export function callerOf(req: Request): string {
  const h = req.headers;
  return h.get("x-real-ip")?.trim() || h.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
}

/** A browser on another site calling these routes (a page embedding DevSpace's free models) is refused. */
export function crossSite(req: Request): boolean {
  if (req.headers.get("sec-fetch-site") === "cross-site") return true;
  const origin = req.headers.get("origin");
  if (!origin) return false; // same-origin GETs and non-browser callers send none; the limits still apply
  try {
    return new URL(origin).host !== (req.headers.get("x-forwarded-host") ?? req.headers.get("host"));
  } catch {
    return true;
  }
}

/** Counts one call; returns the window that is full (and when it frees up), or null when the call may go ahead. */
export function take(kind: Kind, caller: string, now = Date.now()): { label: string; retryAfterMs: number } | null {
  const key = `${kind}:${caller}`;
  const windows = LIMITS[kind];
  const longest = Math.max(...windows.map((x) => x.ms));
  const list = (hits.get(key) ?? []).filter((t) => now - t < longest);
  for (const win of windows) {
    const inWin = list.filter((t) => now - t < win.ms);
    if (inWin.length >= win.max) {
      hits.set(key, list);
      return { label: win.label, retryAfterMs: Math.max(1000, inWin[0] + win.ms - now) };
    }
  }
  list.push(now);
  hits.delete(key); // re-insert, so Map order stays oldest-first for eviction
  hits.set(key, list);
  if (hits.size > MAX_CALLERS) hits.delete(hits.keys().next().value!);
  return null;
}

export const resetGuard = () => hits.clear();

const NOUN: Record<Kind, string> = { chat: "messages", image: "images", speech: "speech", video: "videos", transcribe: "dictation", extract: "file reads", search: "web searches", read: "page reads", models: "model lists", health: "model checks" };

function wait(ms: number) {
  const m = Math.ceil(ms / MIN);
  if (m < 2) return "a minute";
  if (m < 120) return `${m} minutes`;
  return `${Math.ceil(m / 60)} hours`;
}

/** null when the call may go ahead; otherwise the response to send (403 cross-site, 429 over the limit). */
export function guard(req: Request, kind: Kind, now = Date.now()): Response | null {
  if (crossSite(req)) return new Response("Requests from other sites are not allowed.", { status: 403 });
  const full = take(kind, callerOf(req), now);
  return full ? limited(kind, full) : null;
}

function limited(kind: Kind, full: { label: string; retryAfterMs: number }): Response {
  return new Response(
    `You've reached DevSpace's limit for ${NOUN[kind]} this ${full.label}. Try again in ${wait(full.retryAfterMs)}.`,
    { status: 429, headers: { "Retry-After": String(Math.ceil(full.retryAfterMs / 1000)), [LIMIT_HEADER]: kind } },
  );
}

/** Marks a refusal because nobody is signed in, so clients can ask the user to sign in again. */
export const AUTH_HEADER = "X-DevSpace-Auth";

/**
 * The full check for a route that spends DevSpace's keys. With accounts set up (Supabase), the caller must be
 * signed in and is limited per account; without them (local use), per address as before.
 */
export async function protect(req: Request, kind: Kind, o: { now?: number; userId?: (req: Request) => Promise<string | null>; accounts?: boolean } = {}): Promise<Response | null> {
  if (crossSite(req)) return new Response("Requests from other sites are not allowed.", { status: 403 });
  if (!(o.accounts ?? supabaseConfigured())) return guard(req, kind, o.now);
  const id = await (o.userId ?? userIdOf)(req);
  if (!id) return new Response("Sign in to use DevSpace. If you are signed in, your session may have expired: sign in again.", { status: 401, headers: { [AUTH_HEADER]: "signin" } });
  const full = take(kind, `user:${id}`, o.now);
  return full ? limited(kind, full) : null;
}
