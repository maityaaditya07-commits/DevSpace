import Link from "next/link";
import FadeReveal from "@/components/FadeReveal";
import HeroPreview from "@/components/HeroPreview";
import { Brand, Mark } from "@/components/Logo";
import ThemeToggle from "@/components/ThemeToggle";
import { APP_NAME, AUTHOR } from "@/lib/config";
import { delay } from "@/lib/ui";

const MODES = [
  { title: "Chat", text: "Projects with instructions and files, artifacts you can preview, memory, web search, voice and incognito chats." },
  { title: "Cowork", text: "Give a goal. It plans the steps, shows progress, and hands back finished files you can open and export." },
  { title: "Code", text: "A coding agent with diffs you approve, plan mode, checkpoints you can rewind, a browser terminal and a full IDE." },
];

const PATHS = [
  { title: "Free by default", text: "Gemini 3.5 Flash Lite answers the moment you sign in. No key and no setup." },
  { title: "NVIDIA models included", text: "Chat and code with NVIDIA Nemotron and catalog models out of the box—no API key setup required." },
  { title: "Run it locally", text: "Connect Ollama and chat with models like Qwen on your own machine. Nothing leaves your computer." },
];

const FEATURES = ["Projects", "Artifacts", "Memory", "Web search", "Voice dictation", "Incognito", "Light and dark themes", "Plan mode", "Slash commands", "@ file mentions", "Checkpoints and rewind", "Git", "Live preview", "Terminal"];

const ROADMAP = [
  { name: "Chat, Cowork and Code", status: "Available now", text: "Everything above, including the full IDE with editor, diffs, git, preview and terminal." },
  { name: "Accounts and sync", status: "Next", text: "Real sign-in with Google and GitHub, and your chats and projects synced across devices." },
  { name: "Extensions", status: "Planned", text: "MCP tools, hooks, subagents, and GitHub, Vercel and Supabase connections." },
];

const btn = "inline-flex h-11 items-center rounded-lg px-5 font-medium transition-colors";

export default function Landing() {
  return (
    <div className="relative flex min-h-dvh flex-col overflow-x-clip">
      <noscript><style>{".reveal{opacity:1;transform:none}"}</style></noscript>
      <p className="border-b border-line px-6 py-2 text-center text-sm text-muted">Unofficial fan-made project. Not affiliated with NVIDIA.</p>

      <header className="relative z-10 mx-auto flex h-16 w-full max-w-6xl items-center justify-between px-6">
        <Link href="/" aria-label={`${APP_NAME} home`}><Brand /></Link>
        <nav className="flex items-center gap-1">
          <ThemeToggle />
          <Link href="/login" className="rounded-lg px-4 py-2 text-muted transition-colors hover:text-fg">Log in</Link>
          <Link href="/signup" className="rounded-lg bg-nv px-4 py-2 font-medium text-black transition-colors hover:bg-nv-hover">Sign up</Link>
        </nav>
      </header>

      <main className="relative flex-1">
        <div aria-hidden className="glow pointer-events-none absolute inset-x-0 top-0 h-[560px]" style={{ background: "radial-gradient(55% 60% at 50% 0%, var(--glow), transparent)" }} />

        <section className="relative mx-auto grid w-full max-w-6xl items-center gap-14 px-6 pb-24 pt-14 lg:grid-cols-2">
          <div>
            <h1 className="blur-in text-5xl font-semibold leading-[1.05] tracking-tight sm:text-6xl">Chat, cowork and code with open models.</h1>
            <p className="rise mt-6 max-w-lg text-lg text-muted" style={delay(150)}>
              One workspace for conversations, delegated tasks and a coding agent. Start on free Gemini, connect NVIDIA Nemotron, or run models on your own machine.
            </p>
            <div className="rise mt-8 flex flex-wrap gap-3" style={delay(280)}>
              <Link href="/signup" className={`${btn} bg-nv text-black hover:bg-nv-hover`}>Start chatting</Link>
              <a href="#modes" className={`${btn} border border-line hover:border-nv`}>How it works</a>
            </div>
          </div>
          <HeroPreview />
        </section>

        <section id="modes" className="border-t border-line">
          <div className="mx-auto w-full max-w-6xl px-6 py-20">
            <FadeReveal><h2 className="max-w-xl text-3xl font-semibold tracking-tight">Three ways to work, one place</h2></FadeReveal>
            <div className="mt-10 grid gap-x-10 gap-y-8 md:grid-cols-3">
              {MODES.map((m, i) => (
                <FadeReveal key={m.title} wait={i * 90}>
                  <div className="border-t border-nv pt-4">
                    <h3 className="text-xl font-medium">{m.title}</h3>
                    <p className="mt-2 text-muted">{m.text}</p>
                  </div>
                </FadeReveal>
              ))}
            </div>
            <FadeReveal wait={120}>
              <ul className="mt-12 flex flex-wrap gap-2">
                {FEATURES.map((f) => <li key={f} className="rounded-full border border-line px-3.5 py-1 text-sm text-muted">{f}</li>)}
              </ul>
            </FadeReveal>
          </div>
        </section>

        <section className="border-t border-line">
          <div className="mx-auto w-full max-w-6xl px-6 py-20">
            <FadeReveal><h2 className="max-w-xl text-3xl font-semibold tracking-tight">Pick your model, keep your workflow</h2></FadeReveal>
            <div className="mt-10 grid gap-x-10 gap-y-8 md:grid-cols-3">
              {PATHS.map((p, i) => (
                <FadeReveal key={p.title} wait={i * 90}>
                  <div className="border-t border-nv pt-4">
                    <h3 className="text-xl font-medium">{p.title}</h3>
                    <p className="mt-2 text-muted">{p.text}</p>
                  </div>
                </FadeReveal>
              ))}
            </div>
            <FadeReveal><p className="mt-10 max-w-2xl text-sm text-faint">Privacy note: on Google&apos;s free tier, prompts sent to the default Gemini model may be used to improve Google&apos;s products. Use your own key or a local model for anything private.</p></FadeReveal>
          </div>
        </section>

        <section className="border-t border-line">
          <div className="mx-auto w-full max-w-6xl px-6 py-20">
            <FadeReveal><h2 className="text-3xl font-semibold tracking-tight">What&apos;s here and what&apos;s coming</h2></FadeReveal>
            <dl className="mt-10 divide-y divide-line border-y border-line">
              {ROADMAP.map((r, i) => (
                <FadeReveal key={r.name} wait={i * 80}>
                  <div className="grid gap-1 py-5 md:grid-cols-[14rem_10rem_1fr] md:gap-6">
                    <dt className="text-lg font-medium">{r.name}</dt>
                    <dd className={r.status === "Available now" ? "text-nv-text" : "text-faint"}>{r.status}</dd>
                    <dd className="text-muted">{r.text}</dd>
                  </div>
                </FadeReveal>
              ))}
            </dl>
          </div>
        </section>
      </main>

      <footer className="border-t border-line">
        <div className="mx-auto flex w-full max-w-6xl items-start gap-4 px-6 py-10">
          <Mark height={28} />
          <div className="max-w-3xl space-y-2 text-sm text-faint">
            <p className="font-medium text-muted">Disclaimer</p>
            <p>{APP_NAME} is not an official NVIDIA product. It is a fan-made project by {AUTHOR}, a first-year student, and is not affiliated with, endorsed by, or sponsored by NVIDIA Corporation.</p>
            <p>NVIDIA, the NVIDIA logo and Nemotron are trademarks or registered trademarks of NVIDIA Corporation. Gemini is a trademark of Google LLC. All other trademarks belong to their owners.</p>
          </div>
        </div>
      </footer>
    </div>
  );
}
