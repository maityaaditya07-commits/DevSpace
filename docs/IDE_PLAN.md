# DevSpace IDE plan

The aim: someone used to VS Code can do their normal work here without going back, with DevSpace's agent built in. Work goes in phases. Each phase ends with the app running, tests passing, a check in a real browser, and this checklist updated.

Status key: ✅ works and tested · 🟡 partial · ❌ missing · ⚠️ simulated (labelled as such in the app)

Machine: MacBook Neo, 8 GB RAM, about 14 GB of disk free. Installed: Python 3.13, Git 2.56, Apple clang (C/C++), Make, Java 25, Xcode. Not installed: Rust, Go.

## Architecture

| Layer | Today | Direction |
| --- | --- | --- |
| UI | Next.js 16 and React 19 (`components/code/ide/`) | Keep; split into editor groups, panels and a command registry |
| Editor | CodeMirror 6 (`lib/code/cm.ts`, `lib/code/editors.ts`) | Keep; add settings, more languages, LSP |
| Filesystem, terminal, Git | Local service (`local/`, Node, permissioned) | Keep; it is the native runtime the browser lacks |
| Terminal rendering | Own ANSI renderer (`lib/ansi.ts`) over a real PTY | xterm.js once full-screen programs (vim, htop) are needed |
| Language intelligence | Built-in syntax and lint checks | LSP servers started by the local service, only for open languages |
| Debugging | None | DAP adapters (Node, then Python) through the local service |
| Desktop app | Web app plus local service | Tauri shell later (needs the Rust toolchain, about 1.5 GB) |
| AI | Shared router and tool registry (Gemini, NVIDIA, Ollama, custom) | Keep; no provider hard-coded |

## Phase 1: Core IDE

| Feature | Status | Notes |
| --- | --- | --- |
| IDE opens from Code | ✅ | Creates a blank session if needed; fits 700 px and up; the agent becomes a sheet on narrow windows |
| Activity bar, side bar, status bar | ✅ | |
| Editor tabs (dirty state, save, save all, close guards) | ✅ | |
| File explorer (create, rename, delete, folders) | ✅ | Real disk through the local service; trash with undo |
| Explorer: duplicate, cut, copy and paste, drag and drop (Option/Alt to copy) | ✅ | Milestone 1.3: the service's new `copy` never overwrites or follows links outside; moves use its checked rename |
| Drag files in from Finder, multi-select | ❌ | |
| Real filesystem with file watching | ✅ | Approved folders only |
| Recent projects (Code start screen, command palette) | ✅ | Milestone 1.4: last 10 per account; re-approved by path if needed |
| Several folders in one session: explorer, editing, saving, live changes | ✅ | Milestone 1.4: "File: Add Folder to Workspace…" |
| Search, Git, terminal and agent across all folders | ❌ | They use the session's first folder |
| Command palette (fuzzy, shows shortcuts) | ✅ | About 35 commands |
| Command categories, user-defined commands | 🟡 | Categories are label prefixes only |
| Keyboard shortcuts (VS Code style, Cmd on macOS, two-step chords) | ✅ | Milestone 1.1: `lib/code/keybindings.ts` |
| Shortcut editor (change, remove, reset; conflict and reserved-key warnings) | ✅ | Milestone 1.1: Preferences › Keyboard Shortcuts (Cmd+K Cmd+S) |
| Persistent editor settings (font, size, line height, tab size, wrap, whitespace, line numbers) | ✅ | Milestone 1.1: Preferences › Editor (Cmd+,), saved per account |
| Persistent layout (panel sizes, open views) | ✅ | |
| Resizable panels | ✅ | |
| Split editors: a second group, side by side (⌘\) or stacked (⌘K ⌘\) | ✅ | Milestone 1.2: the same file can be in both, edits mirrored, each keeps its own cursor |
| More than two groups, resizable divider, drag tabs between groups | ❌ | |
| Breadcrumbs: path plus the class, method or function at the cursor (click to go) | ✅ | Milestone 1.2: JS/TS and Python, from the syntax tree; other languages show the path |
| Right-click menus: explorer, tabs, editor | ✅ | Milestone 1.2: keyboard navigation, shortcuts shown |
| Zen mode | ✅ | Milestone 1.1: Cmd+K Z, or the command palette |
| Full screen | ❌ | |
| Light and dark themes, accent colour | 🟡 | Themes work; accent is fixed NVIDIA green |

## Phase 2: Developer environment

| Feature | Status | Notes |
| --- | --- | --- |
| Real terminal (shell, tabs, history, Ctrl+C, exit codes, environment) | ✅ | Real folders through the local service |
| PTY (interactive programs, colours) | ✅ | Fixed in this pass: a helper named `pty.py` shadowed Python's `pty` module, so it had never worked |
| Full-screen terminal programs (vim, htop), split terminals | ❌ | xterm.js |
| Browser-session shell | ⚠️ | Sessions without a folder use a built-in shell (labelled). Real work needs an opened folder |
| Git: status, stage, commit, branches, diffs, conflicts, checkpoints | ✅ | Real Git |
| Git: push, pull, fetch, clone, stash, history graph, blame, remotes | ❌ | |
| Browser-session history | ⚠️ | Labelled "kept by DevSpace in your browser, not Git" |
| Search across files, replace across files | 🟡 | Search works; replace-all across files missing |
| Problems panel, inline diagnostics | 🟡 | Syntax and JSON errors; no type errors without LSP |
| Format document | 🟡 | JSON only; Prettier and others through LSP or the project's own formatter |
| Language intelligence (go to definition, references, rename, hover, signature help) | ❌ | LSP: TypeScript first, then Python |
| Languages: JS/TS, HTML, CSS, JSON, Markdown, Python | ✅ | Highlighting |
| Languages: C, C++, Java, Rust, Go | ❌ | CodeMirror language packs (small) |

## Phase 3: Advanced IDE

Debugging (DAP: breakpoints, stepping, variables, watch, call stack, debug console), task runner, test explorer, coverage, extension system with a documented API, minimap, sticky scroll, snippets, merge editor. All ❌.

## Phase 4: AI-native

Already working: agent loop with verification, project intelligence, multi-file edits with reviewable diffs, approvals, checkpoints and rewind, inline suggestions, autocorrect, Fix, Improve, Optimize and Document actions, AI review. Next: explain-error from the Problems panel, AI in the terminal (explain a failed command), project-wide refactors with a preview.

## Phase 5: Production

macOS app (Tauri; needs Rust and disk space), signed auto-updates with rollback, packaging, performance budgets, security audit. All ❌. The engineering report (`docs/ENGINEERING_REPORT.md`) covers the current web app.

## Not promised

Full VS Code Marketplace compatibility isn't planned. Extensions will use DevSpace's own documented API, with compatibility added in stages.
