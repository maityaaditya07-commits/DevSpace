import Link from "next/link";
import { Brand, Mark } from "@/components/Logo";
import ModelsFigure from "@/components/ModelsFigure";
import ProductView from "@/components/ProductView";
import ThemeToggle from "@/components/ThemeToggle";
import { APP_NAME, AUTHOR } from "@/lib/config";

const PATHS = [
  { title: "Free by default", text: "Gemini 3.5 Flash Lite answers the moment you sign in. No key and no setup." },
  { title: "NVIDIA models included", text: "Chat and code with NVIDIA Nemotron and catalog models. No API key needed." },
  { title: "Run it locally", text: "Connect Ollama and chat with models like Qwen on your own machine. Nothing leaves your computer." },
];

const FEATURES = [
  { where: "In every chat", items: "Projects, artifacts, memory, web search, voice dictation and incognito" },
  { where: "In every coding session", items: "Plan mode, slash commands, @ file mentions, checkpoints and rewind, Git, live preview and a terminal" },
  { where: "Everywhere", items: "Light and dark themes" },
];

const ROADMAP = [
  { name: "Chat, Cowork and Code", status: "Available now", text: "Everything above, including the full IDE with editor, diffs, git, preview and terminal." },
  { name: "Accounts and sync", status: "Next", text: "Real sign-in with Google and GitHub, and your chats and projects synced across devices." },
  { name: "Extensions", status: "Planned", text: "MCP tools, hooks, subagents, and GitHub, Vercel and Supabase connections." },
];

const wrap = "mx-auto w-full max-w-[1200px] px-5 sm:px-8";
const btn = "inline-flex h-12 items-center rounded-[10px] px-5 font-medium transition-colors";
const h2 = "text-4xl font-medium leading-[1.08] tracking-[-0.02em] sm:text-5xl";

export default function Landing() {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className={`${wrap} flex h-16 items-center justify-between`}>
        <Link href="/" aria-label={`${APP_NAME} home`}><Brand /></Link>
        <p className="ml-6 mr-auto text-sm text-faint max-md:hidden">Unofficial fan-made project, not affiliated with NVIDIA</p>
        <nav className="flex items-center gap-1 text-[15px]">
          <ThemeToggle />
          <Link href="/login" className="whitespace-nowrap rounded-lg px-3 py-2 text-muted transition-colors hover:text-fg">Log in</Link>
          <Link href="/signup" className="whitespace-nowrap rounded-lg border border-line bg-surface px-3.5 py-1.5 font-medium shadow-edge transition-colors hover:bg-surface-2">Sign up</Link>
        </nav>
      </header>

      <main className="flex-1">
        <section className={`${wrap} pb-24 pt-10 sm:pt-16 lg:pb-32`}>
          <div className="rise mb-10 grid items-end gap-x-12 gap-y-6 sm:mb-14 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
            <h1 className="text-[2.6rem] font-medium leading-[1.02] tracking-[-0.03em] sm:text-6xl lg:text-7xl">Chat, cowork and code with open models</h1>
            <div>
              <p className="max-w-md text-lg leading-7 text-muted">One workspace for conversations, delegated tasks and a coding agent. Start on free Gemini, connect NVIDIA Nemotron, or run models on your own machine.</p>
              <div className="mt-6 flex flex-wrap gap-3">
                <Link href="/signup" className={`${btn} bg-nv text-on-nv hover:bg-nv-hover`}>Start chatting</Link>
                <a href="#modes" className={`${btn} text-muted hover:text-fg`}>How it works</a>
              </div>
            </div>
          </div>
          <ProductView />
        </section>

        <section className="border-t border-line">
          <div className={`${wrap} grid items-center gap-x-16 gap-y-12 py-24 lg:grid-cols-2 lg:py-32`}>
            <div>
              <h2 className={h2}>Pick your model, keep your workflow</h2>
              <dl className="mt-10 space-y-7">
                {PATHS.map((p) => (
                  <div key={p.title}>
                    <dt className="text-lg font-medium">{p.title}</dt>
                    <dd className="mt-1 max-w-md text-muted">{p.text}</dd>
                  </div>
                ))}
              </dl>
            </div>
            <ModelsFigure />
            <p className="max-w-2xl text-sm leading-6 text-faint lg:col-span-2">On Google&apos;s free tier, prompts sent to the default Gemini model may be used to improve Google&apos;s products. Use your own key or a local model for anything private.</p>
          </div>
        </section>

        <section className="border-t border-line bg-side">
          <div className={`${wrap} py-24 lg:py-32`}>
            <h2 className={h2}>What comes with it</h2>
            <dl className="mt-12 space-y-10">
              {FEATURES.map((f) => (
                <div key={f.where} className="grid gap-x-12 gap-y-2 md:grid-cols-[14rem_1fr]">
                  <dt className="pt-1 text-muted">{f.where}</dt>
                  <dd className="max-w-3xl text-2xl leading-9 tracking-[-0.01em] text-pretty">{f.items}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <section className="border-t border-line">
          <div className={`${wrap} py-24 lg:py-32`}>
            <h2 className={h2}>What&apos;s here and what&apos;s coming</h2>
            <dl className="mt-12 divide-y divide-line border-y border-line">
              {ROADMAP.map((r) => (
                <div key={r.name} className="grid gap-1 py-6 md:grid-cols-[14rem_10rem_1fr] md:gap-6">
                  <dt className="text-lg font-medium">{r.name}</dt>
                  <dd className={r.status === "Available now" ? "text-nv-text" : "text-faint"}>{r.status}</dd>
                  <dd className="text-muted">{r.text}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>
      </main>

      <footer className="border-t border-line">
        <div className={`${wrap} flex flex-col items-start gap-6 py-12 sm:flex-row sm:gap-10`}>
          <Mark height={40} />
          <div className="max-w-3xl space-y-2 text-sm leading-6 text-faint">
            <p className="font-medium text-muted">Unofficial fan-made project</p>
            <p>{APP_NAME} is not an official NVIDIA product. It is a fan-made project by {AUTHOR}, a first-year student, and is not affiliated with, endorsed by, or sponsored by NVIDIA Corporation.</p>
            <p>NVIDIA and Nemotron are trademarks or registered trademarks of NVIDIA Corporation. Gemini is a trademark of Google LLC. All other trademarks belong to their owners.</p>
          </div>
        </div>
      </footer>
    </div>
  );
}
