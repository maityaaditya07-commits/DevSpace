<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

## Project context: DevSpace
- Fan-made workspace (Chat, Cowork, Code) for NVIDIA, Gemini and local models. The UI deliberately mirrors Claude's apps, with the NVIDIA logo and green (`#76b900`). Never use Claude or Anthropic names, logos or fonts.
- Keep code minimal, clean and fast. No new dependency unless it clearly earns its place.
- Styling: Tailwind with the semantic tokens in `app/globals.css` (`bg-bg`, `bg-surface`, `border-line`, `text-muted`, `text-faint`, `text-nv-text`). Never hardcode zinc or black/white; both themes depend on the tokens.
- One streaming path for every model (`lib/stream.ts`); modes call models through `lib/router.ts` (routing, budgets, fallback). Never report estimated tokens as usage or guess a model's limits: unknown stays null. Secrets stay server-side; user keys stay in the browser.
- Specialists (subagents) are optional and must never be required: everything works with one agent and one model. Roles, their tools and their limited context live in `lib/engine/agents.ts`; the engine (not the model) enforces tool limits, file ownership and the reviewer's verdict.
- Browser and desktop control run only in the local service (`local/computer.ts` decides per request: settings and approvals are the user's; the agent reads, and consequential actions need a single-use approval). The browser uses its own profile under ~/.devspace, never the user's. Page and app content given to models is marked untrusted. Never add coordinate-only desktop automation or credential access.
- Code checkpoints live in `Workspace.snapshots` (deduplicated, `lib/code/history.ts`); `Workspace.checkpoints` is the old format, migrated on load and kept empty. Every agent write goes through `agentWrote` and every user edit through `userEdited`, so rewinds can keep the user's own edits.
- The Code agent's project knowledge comes from `lib/code/project.ts` (bounded: names, samples, searches; never the whole tree). Paths in a session's `project.exclude` are invisible to every agent tool. A claim that tests or checks passed is only accepted when DevSpace ran them for that request.
- Tools are defined once in `lib/tools/catalog.ts` and executed through `ToolBox` (`lib/tools/registry.ts`); add a tool by defining it there and giving it an executor, and only add it to the modes that need it. Never offer a tool without an executor.
- Agents use text protocols, not native tool calling (see README). Do not switch without testing on small open models.
- Preview iframes must stay sandboxed without `allow-same-origin`. Never run model-written code in this origin. The one exception is the live preview of a real dev server: it loads a loopback URL on its own port (a different origin), and it is never framed when its origin equals DevSpace's.
- Data is localStorage, namespaced per user via `lib/store.ts`; Code workspaces and Cowork tasks live in IndexedDB (`lib/idb.ts`) behind synchronous memory copies (`lib/workspace.ts`, `lib/engine/store.ts`). Keep the function signatures in `lib/auth.ts`, `lib/chats.ts`, `lib/workspace.ts` stable so Supabase can replace them.
- Cowork's engine (`lib/engine/`) must stay free of React and of any provider: models come in as a `ModelPort`, tools through the `ToolRegistry`. A step or task is complete only when the engine's checks pass, never because the model says so. Never register a tool that pretends to work. The same holds for the Code engine (`lib/code/`): tool results come only from DevSpace, never from model text.
- Screens that stream (chat, cowork, code) are re-keyed by a separate "open" key. Never change the key of a mounted screen from inside its own send flow, or the stream is orphaned.
- When a model is not connected, keep the user's draft; never clear it before the send is allowed.
- Never return a value from a `useEffect` callback body (use braces).
- The landing page must keep the "unofficial fan-made project by Aditya Maity" disclaimer.
- The IDE (`components/code/ide/`) keeps open files in `lib/code/editors.ts` (one CodeMirror EditorState per tab, saved baselines, conflicts). Saves pass the version they were based on; never write a file from the editor without it.
- Real disk access goes only through the local service (`local/`, `npm run local`), a separate process that enforces approved roots, path and symlink checks and the agent's credential-file ban itself. Never add disk or process access to the Next.js server or the browser. Permission profiles and risk live in `local/policy.ts` and are enforced by the service for every agent command and file change; approvals are service records (`local/approvals.ts`). The browser may make a turn stricter (plan mode), never looser, and must not re-implement the decision. `local/` imports use explicit `.ts` extensions and `import type`, because Node runs it without a build step.
- Next: MCP, hooks, subagents, GitHub/Vercel/Supabase connections, real accounts with sync.
