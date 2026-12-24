"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Brand } from "./Logo";
import LoginFigure from "./LoginFigure";
import ThemeToggle from "./ThemeToggle";
import { signInEmail, signInOAuth, signUpEmail, type OAuthProvider } from "@/lib/auth";
import { oauthProviders, supabaseConfigured } from "@/lib/supabase";

const GoogleIcon = () => (
  <svg viewBox="0 0 48 48" className="size-5" aria-hidden>
    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
  </svg>
);

const GitHubIcon = () => (
  <svg viewBox="0 0 16 16" fill="currentColor" className="size-5" aria-hidden>
    <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
  </svg>
);

const OAUTH: { id: OAuthProvider; label: string; Icon: () => React.JSX.Element }[] = [
  { id: "google", label: "Continue with Google", Icon: GoogleIcon },
  { id: "github", label: "Continue with GitHub", Icon: GitHubIcon },
];

// Without real accounts (local use) both buttons work as before; with Supabase, only the providers turned on there.
const oauth = supabaseConfigured() ? OAUTH.filter((o) => oauthProviders().includes(o.id)) : OAUTH;

const field = "mt-1.5 h-11 w-full rounded-[10px] border border-line bg-raised px-3 text-fg outline-none transition-colors focus:border-nv";

export default function AuthForm({ mode }: { mode: "login" | "signup" }) {
  const router = useRouter();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const signup = mode === "signup";

  async function run(action: () => Promise<unknown>) {
    setError("");
    setBusy(true);
    try {
      await action();
      router.push("/chat");
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const email = String(form.get("email")).trim();
    const password = String(form.get("password"));
    run(() => (signup ? signUpEmail(email, password) : signInEmail(email, password)));
  }

  return (
    <main className="relative grid min-h-dvh lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <ThemeToggle className="absolute right-4 top-4 z-10" />
      <div className="rise mx-auto flex w-full max-w-sm flex-col justify-center px-6 py-10 sm:px-0">
        <Link href="/" className="mb-12 w-fit" aria-label="Home">
          <Brand size={26} />
        </Link>

        <h1 className="text-4xl font-medium tracking-[-0.02em]">
          {signup ? "Create your account" : "Welcome back"}
        </h1>

        {oauth.length > 0 && <div className="mt-8 space-y-3">
          {oauth.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              disabled={busy}
              onClick={() => run(() => signInOAuth(id))}
              className="flex h-11 w-full items-center justify-center gap-3 rounded-[10px] border border-line bg-surface font-medium shadow-edge transition-colors hover:bg-surface-2 disabled:opacity-60"
            >
              <Icon />
              {label}
            </button>
          ))}
        </div>}

        {oauth.length > 0 ? (
          <div className="my-6 flex items-center gap-4 text-sm text-faint">
            <span className="h-px flex-1 bg-line" />
            or use email
            <span className="h-px flex-1 bg-line" />
          </div>
        ) : (
          <div className="h-8" />
        )}

        <form onSubmit={onSubmit} className="space-y-4" noValidate>
          <label className="block text-sm text-muted">
            Email
            <input name="email" type="email" autoComplete="email" required className={field} />
          </label>
          <label className="block text-sm text-muted">
            Password
            <input
              name="password"
              type="password"
              autoComplete={signup ? "new-password" : "current-password"}
              required
              minLength={8}
              className={field}
            />
          </label>
          {signup && <p className="text-sm text-faint">Use at least 8 characters.</p>}
          {error && (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          )}
          <button
            type="submit"
            disabled={busy}
            className="h-11 w-full rounded-[10px] bg-nv font-medium text-on-nv transition-colors hover:bg-nv-hover disabled:opacity-60"
          >
            {signup ? "Create account" : "Log in"}
          </button>
        </form>

        <p className="mt-6 text-muted">
          {signup ? "Already have an account? " : "New here? "}
          <Link href={signup ? "/login" : "/signup"} className="text-nv-text underline underline-offset-4">
            {signup ? "Log in" : "Create an account"}
          </Link>
        </p>
        <p className="mt-12 text-xs text-faint">Unofficial fan project. Not affiliated with NVIDIA.</p>
      </div>
      <div aria-hidden className="hidden items-center overflow-hidden border-l border-line bg-side lg:flex">
        <div className="login-figure figure mx-auto w-full max-w-2xl p-10"><LoginFigure /></div>
      </div>
    </main>
  );
}
