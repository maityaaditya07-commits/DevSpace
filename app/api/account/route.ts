import { crossSite } from "@/lib/guard";
import { userIdOf } from "@/lib/server-auth";
import { SUPABASE_URL } from "@/lib/supabase";

/**
 * Deletes the signed-in user's own account. Needs Supabase's secret key (SUPABASE_SECRET_KEY, server-only: it can
 * manage every account, so it never reaches the browser). Without it the account stays and this says so.
 */
export async function DELETE(req: Request) {
  if (crossSite(req)) return new Response("Requests from other sites are not allowed.", { status: 403 });
  const id = await userIdOf(req);
  if (!id) return new Response("Sign in first.", { status: 401 });
  const secret = process.env.SUPABASE_SECRET_KEY?.trim();
  if (!secret) return new Response("Deleting accounts isn't set up on this server yet.", { status: 501 });
  const res = await fetch(`${SUPABASE_URL.replace(/\/$/, "")}/auth/v1/admin/users/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: { apikey: secret, Authorization: `Bearer ${secret}` },
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  return res?.ok ? new Response(null, { status: 204 }) : new Response("Couldn't delete the account. Try again later.", { status: 502 });
}
