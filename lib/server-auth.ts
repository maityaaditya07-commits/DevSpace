// Server-only: who is calling, from the Supabase session cookie the browser sends with every request.
// The token is verified (getClaims checks its signature against the project's published keys), never just decoded.
import { createServerClient } from "@supabase/ssr";
import { SUPABASE_KEY, SUPABASE_URL, supabaseConfigured } from "./supabase";

function cookiesOf(req: Request): { name: string; value: string }[] {
  return (req.headers.get("cookie") ?? "")
    .split(";")
    .map((part) => {
      const i = part.indexOf("=");
      return i > 0 ? { name: part.slice(0, i).trim(), value: decodeURIComponent(part.slice(i + 1).trim()) } : null;
    })
    .filter((c): c is { name: string; value: string } => c !== null);
}

/** The signed-in user's id, or null when there is no valid session. */
export async function userIdOf(req: Request): Promise<string | null> {
  if (!supabaseConfigured()) return null;
  const client = createServerClient(SUPABASE_URL, SUPABASE_KEY, {
    cookies: { getAll: () => cookiesOf(req), setAll: () => {} }, // read-only here: the browser refreshes its own session
  });
  try {
    const { data, error } = await client.auth.getClaims();
    const sub = data?.claims?.sub;
    return !error && typeof sub === "string" && sub ? sub : null;
  } catch {
    return null;
  }
}
