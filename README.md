<img src="public/logo.svg" alt="DevSpace logo" width="72" />

# DevSpace

An AI workspace with three modes (Chat, Cowork and Code) that runs NVIDIA, Gemini, your own cloud models and local models.

> **Unofficial fan-made project by Aditya Maity.** It is not affiliated with or endorsed by NVIDIA or Google.

---

## What's inside

### Chat
- Streaming replies with markdown, plus artifacts (HTML, React, SVG, code) with a live, sandboxed preview and export.
- Projects with their own instructions and knowledge files.
- Memory you can edit, web search, file and image attachments, and voice dictation.
- Incognito chats, starred chats and searchable history.

### Cowork
- Give it a goal. The engine plans the steps, runs them with real tools, checks each result, retries or re-plans when something fails, and verifies the final deliverables.
- You can pause, resume, cancel or duplicate a task. Tasks survive a page reload.
- Risky actions always ask for your approval first.

### Code
- A coding agent that inspects, edits, runs, tests and fixes code in a loop.
- You review its changes as diffs. Checkpoints let you rewind its work without losing your own edits.
- Permission modes: ask, plan or auto.
- **Run button** for more than 25 languages. JavaScript, TypeScript and Python run in your browser. In a real folder, files run with the tools on your computer. Without them, C, C++, Java, Go, Rust, PHP and others can run on free public services (wandbox.org, play.golang.org, play.rust-lang.org): DevSpace asks before it sends a file there.
- **Go Live** shows a web page and refreshes it as you work.
- **Packages just work when you run a file in the browser:** npm packages load from esm.sh, and Python packages from Pyodide or PyPI (those that have a version for browsers).
- **Import from GitHub** opens a public repository. **Share** makes a link that holds the project itself (nothing is uploaded), or a ZIP file.
- **Point** at a part of the page in the preview and say what to change.
- **Work report:** what a request changed and which checks DevSpace really ran, ready to paste into a pull request.
- In the IDE you watch the agent's code appear in the editor as it writes.
- A full IDE view:
  - **Editing:** tabs, split editors, sticky headings, coloured brackets, line tools, find and replace, a command palette, and keyboard shortcuts you can change.
  - **Navigation:** outline, peek, symbols across the project, implementations, and jumping from problem to problem.
  - **Languages:** syntax colours for 140+ languages. Full help for JavaScript and TypeScript, including the types of npm packages (from jsDelivr), and for HTML, CSS and JSON with Emmet. Help for `package.json` and `tsconfig.json` loads their descriptions from schemastore.org.
  - **Built-in libraries:** suggestions from the standard libraries of 22 more languages (Python, Java, C, C++, C#, Go, Rust, Kotlin, Swift, PHP, Ruby and others) and 57 modules of popular Python packages. Choosing one adds its import.
  - **Language servers:** in a real folder, the ones installed on your computer are used (clangd, gopls, rust-analyzer, pyright, sourcekit-lsp and others), so every library you have installed is known too.
  - **Spacing and formatting:** Enter tidies the line you finished (Settings turns it off). Format uses Prettier, gofmt, ruff, clang-format, shfmt and others, all in the browser.
  - **Files:** an explorer that can open several folders at once and lists recent projects.
  - **Development tools:** a real terminal with search, Git (staging by line, merge, rebase, tags, file history), a Node.js debugger with conditional breakpoints and log points, tasks and tests.
  - **Project files:** reads `.vscode/settings.json`, `tasks.json`, `launch.json` and `.code-workspace` files. Markdown, SVG, images, sound and video have a preview.
  - **AI help:** inline suggestions, plus Fix, Improve and Optimize actions.
  - **Extensions:** themes, snippets and keymaps made for VS Code, from Open VSX or a `.vsix` file. Their code is never run, so extensions that need it (language packs, linters) don't work.

### Models
- **NVIDIA:** every chat model in NVIDIA's catalog runs on the server's key, so users don't enter one.
- **Gemini:** the free default runs on the server's key. Users can add their own key to use their own quota.
- **Your own models:** any OpenAI-compatible service, either in the cloud (OpenRouter, Groq, Together AI, Mistral, DeepSeek, OpenAI) or on your computer (LM Studio, llama.cpp, vLLM). Their models appear in every model menu.
- **Ollama:** local models on your computer.
- **Live availability:** models that answer a health check are shown in **bold**. Ones that can't run right now are dimmed, with the reason.
- **Auto routing:** a light model handles quick jobs and the strongest one handles planning. If a model is rate-limited or fails, another one takes over.

---

## Quick start

1. Install the dependencies:
   ```bash
   npm install
   ```
2. Create `.env.local` with your server keys:
   ```bash
   GEMINI_API_KEY=        # free from aistudio.google.com
   NVIDIA_API_KEY=        # free from build.nvidia.com
   TAVILY_API_KEY=        # optional: better web search
   NVIDIA_BASE_URL=       # optional: a self-hosted NVIDIA server instead of NVIDIA's hosted API
   ```
3. Start the app, then open http://localhost:3000:
   ```bash
   npm run dev
   ```

### Local service (needed for real files, the terminal, Git, and browser or desktop control)
1. Start it in a second terminal:
   ```bash
   npm run local
   ```
2. Paste the access token it prints into **Settings › This computer**.
3. If you open DevSpace at another address (your own deployment, or another port), allow it once when starting the service. DevSpace shows the exact command under **Open folder**:
   ```bash
   npm run local -- --origin https://your-devspace.example
   ```

### Local models with Ollama
```bash
OLLAMA_ORIGINS=* ollama serve
```

---

## Architecture

| Layer | Where it lives |
|---|---|
| Web app | Next.js 16, React 19, TypeScript, Tailwind |
| Streaming (one path for every model) | `lib/stream.ts` |
| Routing, budgets and fallback | `lib/router.ts`, `lib/routing.ts` |
| Model catalog and health checks | `lib/nvidia.ts`, `app/api/models/` |
| Your connections | `lib/connections.ts`, `lib/availability.ts` |
| Cowork engine (no React or provider code) | `lib/engine/` |
| Code engine and IDE | `lib/code/`, `components/code/ide/` |
| Tools | `lib/tools/catalog.ts`, `lib/tools/registry.ts` |
| Local service (files, terminal, Git, browser) | `local/` |
| Storage | IndexedDB and localStorage, kept separately for each user |

## Security
- Server keys never leave the server, and the server's account details are removed from error messages before they reach the browser.
- Your own keys stay in your browser and are only sent to the service they belong to.
- Keys are removed from anything sent to a model.
- Code written by a model never runs inside the app: previews run in sandboxed frames.
- Disk and process access happens only through the local service. It only works in folders you approved, checks paths and links, refuses access to credential files, moves deleted files to a trash, keeps an audit log, and asks for a one-time approval before risky actions.
- The browser the agent controls uses its own empty profile, never yours.

## Scripts
| Command | What it does |
|---|---|
| `npm run dev` | Starts the development server |
| `npm run build` | Builds for production |
| `npm run local` | Starts the local service |
| `npm test` | Runs the tests (uses Node's built-in test runner) |
| `npm run lint` | Runs the linter |

## Docs
- `docs/IDE_PLAN.md` — the IDE roadmap and checklist
- `docs/ENGINEERING_REPORT.md` — test results, known limitations and risks
- `docs/MODEL_REPORT.md` — which models work and how well

## Known limitations
- Accounts exist only in your browser for now. Sign-in on a server and sync are planned (Supabase).
- Your own model connections are called from the browser, so the service must allow requests from web pages (CORS).
- Cowork tasks run inside the browser tab, so they stop when you close it.
- A native desktop app (Tauri) is planned.

## License and credits
This is a fan project for learning and personal use. NVIDIA, Nemotron and Gemini are trademarks of their respective owners.
