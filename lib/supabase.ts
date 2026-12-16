// The browser's Supabase client. Its URL and publishable key are public by design (they only identify the project;
// what a user may do is decided by Supabase per signed-in user). The session lives in cookies, so the DevSpace
// server can check who is calling (lib/server-auth.ts).
import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";

export const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? "";
export const SUPABASE_KEY = (process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY)?.trim() ?? "";

/** True when this deployment has real accounts. Without it DevSpace keeps its local, browser-only accounts. */
export const supabaseConfigured = () => /^https:\/\/[\w-]+\.supabase\.co\/?$/.test(SUPABASE_URL) && SUPABASE_KEY.length > 20;

let client: SupabaseClient | null = null;
export function supabase(): SupabaseClient {
  if (!supabaseConfigured()) throw new Error("Accounts aren't set up on this server.");
  client ??= createBrowserClient(SUPABASE_URL, SUPABASE_KEY);
  return client;
}

/** Sign-in providers turned on in the Supabase dashboard, listed in NEXT_PUBLIC_AUTH_PROVIDERS ("google,github"). */
export const oauthProviders = (): ("google" | "github")[] =>
  (process.env.NEXT_PUBLIC_AUTH_PROVIDERS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s): s is "google" | "github" => s === "google" || s === "github");
