# DevSpace engineering report

Hardening pass, 15 December 2026.

## Checks run

| Check | Result |
| --- | --- |
| TypeScript (`tsc --noEmit`) | 0 errors |
| ESLint | 0 errors, 0 warnings |
| Automated tests (`npm test`) | 251 of 251 pass, about 15 s; test files run one after another |
| Production build (`next build`) | Succeeds; 15 routes generated |
| Mutation checks | Each important guarantee was broken on purpose; a test failed every time |
| In the browser (dev server) | Chat, Cowork, Code, IDE, Settings, light and dark themes |
| Real Chrome (local service) | Browser automation script: 12 of 12 steps pass |

## Tested features

**Chat**
- Streaming, with the provider's token counts shown (unit tests and a live reply).
- History: saved and reopened (live). Moved from localStorage to IndexedDB in this pass; the migration ran on a real account.
- Memory: retrieval, budget, duplicates, privacy rules (unit tests).
- Incognito: nothing saved, no memory (unit test and live).
- Model switching: routing and fallback before any text arrives (unit tests).

**Cowork**
- Planning, re-planning, check-in mode and plan approval.
- Tool execution with real results.
- Permissions: write asks in check-in mode; destructive and external actions always ask.
- Approvals held by the local service.
- Recovery: an interrupted task never repeats a finished side effect.
- Deliverables: format validation; invented citations are refused.
- Specialists: tool limits, limited context, file ownership, reviewer verdicts, stopping one specialist (unit tests and a live task).

**Code**
- Filesystem operations, with path, symlink and credential checks.
- Terminal: real processes, limits and timeouts.
- Agent loop: verification, no faked results, no unbacked "tests pass" claims.
- Diffs, including large files (fixed in this pass).
- Checkpoints: deduplicated, rewind keeps your own edits.
- Git: status, staging, branches, conflicts, checkpoints.
- Recovery after interruptions.

**IDE**
- Tabs, saving, auto save, protection of unsaved edits.
- External file changes and conflicts.
- Instant syntax diagnostics, find, quick open, formatting.
- Preview: sandboxed, enforced by an automated check of every iframe.

**Security**
- Path traversal and symlink escape are refused.
- Malicious model output: fake tool results are cut off; unsafe paths are refused; HTML, script and `javascript:` links in chat are not rendered (new test); page and app content is marked untrusted.
- Secrets are scrubbed from prompts, tool output and logs.
- Shell commands are classified and enforced by the service; approvals are single use; the agent can't approve itself.
- Previews are sandboxed; the live dev-server preview is never framed on DevSpace's own origin.
- Destructive operations: checkpoint first, trash instead of delete, approval required.
- Cross-account access: all storage is namespaced per account, chats included; deleting an account removes its chats, sessions and tasks (new tests).

**Performance**
- Large trees: listings and searches are bounded.
- Long conversations: summarized and fitted to the model's context.
- Long tasks: per-action saving, heartbeat recovery, capped screenshot storage (new).
- Streaming: one screen update per animation frame.
- Storage: chats in IndexedDB; Code checkpoints deduplicated and capped at 30 or 8 MB; tool log 300 runs; usage 31 days; service audit log rotates at 5 MB.

## Defects fixed in this pass

1. **Chat history could stop saving without warning.** Chats, including image attachments, were one localStorage entry (about 5 MB limit). Past the limit, every later save failed with only a console warning. Chats now live in IndexedDB, existing chats are migrated (the old copy is removed only after the new one is stored), a failed save is shown in Chat, open tabs stay in sync, and deleting an account removes its chats.
2. **Large-file diffs were wrong.** Past about 2,000 changed lines a side, a one-line edit showed as the whole file replaced, which also inflated change reviews and checkpoint comparisons. The unchanged start and end are now matched first: a one-line edit in a 50,000-line file gives +1 −1 in well under half a second.
3. **Links in chat replies replaced DevSpace.** A link written by the model opened in the same tab, leaving a running chat. Links now open in a new tab without a referrer.
4. **Cowork task storage grew without limit.** Each browser screenshot (300–450 KB) was kept forever in the task. Only the three newest large results keep their data now.

Earlier in this series, testing found and fixed: an event-stream shutdown race that left a timer running in the local service; browser element numbers that changed after a page update or a new page (a click could hit a different element than intended); and Next.js "instant navigation" errors on every signed-in page.

Found while starting the IDE work: the terminal's PTY helper was named `pty.py`, so Python imported it instead of its own `pty` module and every terminal silently fell back to plain pipes. It is now `pty_relay.py`, run with Python's isolated mode, and covered by a test. The IDE also failed to open with no session or below 900 px; both are fixed.

## Known limitations

- **Desktop control** is tested only with a simulated macOS. It needs Accessibility permission for the program running the local service, and hasn't been run against real apps.
- **Code's agent** doesn't use specialists; they're Cowork only.
- **Cowork tasks run in the browser tab.** They stop when the tab closes and are marked interrupted on return; there's no background runner.
- **Accounts are local to the browser,** with no server-side sign-in or sync yet (Supabase is planned). Local sign-in doesn't check a password: signing in with an email creates or opens that browser's account. It separates people sharing a browser profile; it is not security against someone with access to it.
- **NVIDIA's catalog** needs `NVIDIA_API_KEY` on the server. Tested 2026-12-15 with a key: 19 chat models listed. Three were removed as non-chat (a qubit-calibration specialist, StarCoder2, a routing classifier). Of the rest, 13 answered and 4 couldn't run: Nemotron 3.5 Bolt was paused by NVIDIA, two Gemma 3 models weren't offered to the key, and GLM 5.3 Flash didn't answer within 25 s. Kimi K3.1 Pro was overloaded at first and recovered later. Availability changes over time, which is why it is checked live.
- **Your own connections** are called from the browser, so a service that doesn't allow browser requests (CORS) can't be used. The page says so when it happens. Tested with a local OpenAI-compatible test server, not with each cloud service.
- **Real folders without Git:** files changed by commands the agent runs can't be rewound; only changes made through DevSpace can.
- **Stopping the service:** Ctrl-C through `npm run local` in the app's Terminal panel didn't stop it in one test; a direct stop signal does.
- **`--port`:** the service saves this option into its config, so a one-off port becomes permanent.
- **Narrow windows:** Cowork's top bar was tightened, but not re-checked while a task is running.

## Remaining risks

- **DNS rebinding in `web_read`:** the address is checked, then looked up again when fetching. A hostile name server could switch it between the two.
- **Browser debugging port:** while DevSpace's browser runs, other programs on this computer can connect to its port on 127.0.0.1. Its profile holds none of your data.
- **Prompt injection:** page, app and file content is labelled untrusted and consequential actions need approval, but a model can still be misled into wrong reads or answers.
- **Storage quotas:** IndexedDB has much more room than localStorage but isn't unlimited. Errors are shown, not prevented.
- **Model quality:** small models can cut replies short; the engines detect and retry, which costs extra calls.
- **No end-to-end browser tests in CI:** the live checks in this report were done by hand.
