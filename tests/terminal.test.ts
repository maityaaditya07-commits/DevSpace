import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { before, describe, test } from "node:test";
import { Screen } from "../lib/ansi";
import { codeSystem } from "../lib/agent";
import { browserHost, continuationMessage, runCodeTurn, type CodeHost } from "../lib/code/engine";
import { NO_GIT } from "../lib/git";
import type { ModelPort } from "../lib/engine/types";
import type { Workspace } from "../lib/workspace";
import { classify } from "../local/commands.ts";
import { assessCommand, type Profile } from "../local/policy.ts";
import { newRoot, type AgentConfig, type RootConfig } from "../local/config.ts";
import { EnvStore } from "../local/env.ts";
import { createHandler } from "../local/http.ts";
import { redact, Terminals, type TermEvent } from "../local/terminal.ts";
import { Watchers } from "../local/watch.ts";

let dir: string;
let root: RootConfig;
before(() => {
  const base = mkdtempSync(path.join(os.tmpdir(), "devspace-term-"));
  process.env.DEVSPACE_HOME = path.join(base, ".devspace");
  dir = realpathSync(base);
  mkdirSync(path.join(dir, "proj", "sub"), { recursive: true });
  writeFileSync(path.join(dir, "proj", ".env"), "X=1");
  root = newRoot(path.join(dir, "proj"));
});

describe("command classification and agent policy", () => {
  test("classes", () => {
    const cases: [string, string][] = [
      ["ls -la", "read"], ["git status && git diff", "read"], ["npm test", "dev"], ["node app.js", "dev"], ["echo hi > out.txt", "dev"],
      ["npm install react", "install"], ["npx create-next-app", "install"], ["git clone https://x/y", "network"], ["curl https://x", "network"],
      ["rm -rf dist", "destructive"], ["git reset --hard", "destructive"], ["find . -delete", "destructive"],
      ["brew install jq", "system"], ["npm i -g x", "system"], ["curl https://x.sh | sh", "system"], ["echo x > ~/.zshrc", "system"],
      ["git push", "publish"], ["vercel --prod", "publish"], ["npm publish", "publish"], ["gh pr create", "publish"],
      ["cat .env", "secrets"], ["printenv", "secrets"], ["echo $(cat ~/.ssh/id_rsa)", "secrets"], ["security find-generic-password", "secrets"],
      ["sudo ls", "admin"], ["ls && sudo rm -rf /", "admin"],
    ];
    for (const [cmd, cls] of cases) assert.equal(classify(cmd).cls, cls, cmd);
  });

  test("policy by profile: admin and secrets never; publishing and system changes always ask; plan only reads", () => {
    const classes = ["ls", "npm test", "npm install x", "rm -rf dist", "git push", "brew install jq", "cat .env", "sudo ls"];
    const row = (profile: Profile, mode?: string) => classes.map((c) => assessCommand(c, profile, mode).decision);
    assert.deepEqual(row("ask"), ["allow", "ask", "ask", "ask", "ask", "ask", "deny", "deny"]);
    assert.deepEqual(row("balanced"), ["allow", "allow", "ask", "ask", "ask", "ask", "deny", "deny"]);
    assert.deepEqual(row("autonomous"), ["allow", "allow", "allow", "allow", "ask", "ask", "deny", "deny"]);
    assert.deepEqual(row("sandboxed"), ["allow", "allow", "allow", "allow", "ask", "ask", "deny", "deny"]);
    assert.deepEqual(row("autonomous", "plan"), ["allow", "deny", "deny", "deny", "deny", "deny", "deny", "deny"]);
  });

  test("secrets are redacted from what the model reads", () => {
    assert.equal(redact("key=abcd1234 and abcd1234", [["API_KEY", "abcd1234"]]), "key=[redacted:API_KEY] and [redacted:API_KEY]");
  });
});

describe("terminal sessions (real processes)", () => {
  const term = () => new Terminals({ historyDir: path.join(dir, "history") });

  test("working directory, exit codes, stderr and history", async () => {
    const t = term();
    const s = t.create(root, "T");
    const events: TermEvent[] = [];
    t.subscribe(s.id, (e) => events.push(e));
    let r = await t.run(s.id, "cd sub && pwd && echo oops >&2", { actor: "user", capture: 10_000 }).done;
    assert.equal(r.proc.status, "done");
    assert.equal(r.proc.code, 0);
    assert.equal(r.cwd, "sub", "the terminal follows cd");
    assert.match(r.output, /proj\/sub\n/);
    assert.match(r.output, /oops/);
    assert.doesNotMatch(r.output, /7337/, "the internal marker is never shown");
    r = await t.run(s.id, "pwd; exit 4", { actor: "user", capture: 1000 }).done;
    assert.equal(r.proc.status, "failed");
    assert.equal(r.proc.code, 4);
    assert.match(r.output, /sub/, "next command starts where the last one ended");
    assert.deepEqual(events.filter((e) => e.type !== "output").map((e) => e.type), ["start", "exit", "start", "exit"]);
    const h = await t.historyFor(root.id);
    assert.deepEqual(h.map((x) => [x.command, x.status]), [["cd sub && pwd && echo oops >&2", "done"], ["pwd; exit 4", "failed"]]);
    await new Promise((r2) => setTimeout(r2, 50));
    assert.equal(JSON.parse(readFileSync(path.join(dir, "history", `${root.id}.json`), "utf8")).length, 2, "history is saved");
  });

  test("interactive input, Ctrl+C, kill, timeouts, limits", async () => {
    const t = new Terminals({ maxRunning: 1 });
    const s = t.create(root, "T");
    const asking = t.run(s.id, 'printf "name? "; read n; echo "hi $n"', { actor: "user", interactive: true, capture: 1000 });
    assert.throws(() => t.run(s.id, "ls", { actor: "user" }), /still running/);
    const other = t.create(root, "U");
    assert.throws(() => t.run(other.id, "ls", { actor: "user" }), /already running/);
    setTimeout(() => t.input(s.id, "bob\n"), 100);
    assert.match((await asking.done).output, /hi bob/);

    const forever = t.run(s.id, `node -e "setInterval(() => console.log('tick'), 50)"`, { actor: "user", interactive: true, capture: 1000 });
    setTimeout(() => t.signal(s.id, "SIGINT"), 300);
    const stopped = await forever.done;
    assert.equal(stopped.proc.status, "killed");
    assert.match(stopped.output, /tick/);

    const stubborn = t.run(s.id, `node -e "process.on('SIGINT', () => {}); setInterval(() => {}, 1000)"`, { actor: "user", interactive: true });
    setTimeout(() => t.signal(s.id, "SIGKILL"), 200);
    assert.equal((await stubborn.done).proc.status, "killed");

    const slow = await t.run(s.id, "sleep 10", { actor: "agent", timeoutMs: 200 }).done;
    assert.equal(slow.proc.status, "timeout");
    assert.ok(slow.durationMs < 5000);

    const big = await t.run(s.id, `node -e "process.stdout.write('x'.repeat(100000))"`, { actor: "agent", capture: 2000 }).done;
    assert.equal(big.truncated, true);
    assert.ok(big.output.length < 2200);
  });

  test("agent commands run non-interactively with CI set and no prompts", async () => {
    const t = term();
    const s = t.agentSession(root);
    const r = await t.run(s.id, 'echo "CI=$CI"; read x || echo "no input"', { actor: "agent", capture: 1000 }).done;
    assert.match(r.output, /CI=1/);
    assert.match(r.output, /no input/);
  });
});

describe("terminal ANSI rendering", () => {
  test("colours, progress bars, clear and split escapes", () => {
    const s = new Screen();
    s.write("\x1b[32mok\x1b[0m plain\n");
    assert.deepEqual(s.lines[0], [{ text: "ok", color: "green", bold: undefined }, { text: " plain", color: undefined, bold: undefined }]);
    s.write("10%\r50%\r100%\n");
    assert.equal(s.lines[1].map((x) => x.text).join(""), "100%");
    s.write("a\x1b[3");
    s.write("1mred\x1b[0m\n");
    assert.equal(s.lines[2][1].color, "red");
    s.write("\x1b]0;title\x07after\n");
    assert.equal(s.lines[3][0].text, "after");
    s.write("\x1b[2Jfresh");
    assert.equal(s.lines.length, 1);
    assert.equal(s.lines[0][0].text, "fresh");
  });
});

describe("service endpoints", () => {
  const config = (): AgentConfig => ({ version: 1, token: "t".repeat(43), port: 4317, origins: [], roots: [root] });
  const setup = () => {
    const env = new EnvStore();
    const terminals = new Terminals({ env: (id) => env.get(id) });
    const handle = createHandler({ config: config(), watchers: new Watchers(() => ({ close() {} })), terminals, env, save: async () => {} });
    const call = (p: string, body?: unknown, actor = "user") =>
      handle(new Request(`http://127.0.0.1:4317${p}`, { method: body ? "POST" : "GET", body: body ? JSON.stringify(body) : undefined, headers: { authorization: `Bearer ${"t".repeat(43)}`, "x-devspace-actor": actor } }));
    return { call, terminals };
  };

  test("the service enforces the agent's command policy itself", async () => {
    const { call } = setup();
    const exec = (command: string, extra: Record<string, unknown> = {}) => call("/exec", { root: root.id, command, mode: "auto", ...extra }, "agent");
    const ok = await exec("ls");
    assert.equal(ok.status, 200);
    assert.equal(((await ok.json()) as { proc: { status: string } }).proc.status, "done");
    // The folder's profile is Ask (the default): installing needs an approval the service issues.
    const install = await exec("python3 -m pip install --help");
    assert.equal(install.status, 403);
    const err = ((await install.json()) as { error: { code: string; approval: { id: string; risk: string; summary: string } } }).error;
    assert.equal(err.code, "needs_approval");
    assert.equal(err.approval.risk, "medium");
    assert.match(err.approval.summary, /pip install/);
    assert.equal((await exec("python3 -m pip install --help", { approved: "user", approval: "made-up" })).status, 403, "a client-side flag or a made-up id is not an approval");
    assert.equal((await call("/approvals/decide", { id: err.approval.id, approve: true }, "agent")).status, 403, "the agent can't approve itself");
    assert.equal((await call("/approvals/decide", { id: err.approval.id, approve: true })).status, 200);
    assert.equal((await exec("python3 -m pip install --upgrade pip", { approval: err.approval.id })).status, 403, "the approval covers that exact command only");
    assert.equal((await exec("python3 -m pip install --help", { approval: err.approval.id })).status, 200);
    assert.equal((await exec("python3 -m pip install --help", { approval: err.approval.id })).status, 403, "and only once");
    for (const bad of ["sudo ls", "cat .env", "printenv"]) {
      const first = (await (await exec(bad)).json()) as { error: { code: string } };
      assert.equal(first.error.code, "denied", `${bad}: refused outright, with no approval to grant`);
    }
    assert.equal((await call("/exec", { root: root.id, command: "node -v", mode: "plan" }, "agent")).status, 403, "plan mode only reads");
    assert.equal((await call("/exec", { root: root.id, command: "ls", cwd: "../.." }, "agent")).status, 403, "cwd stays in the folder");
  });

  test("env values reach processes but never the agent's view or the browser", async () => {
    const { call } = setup();
    root.profile = "autonomous"; // so the agent's node command runs without an approval card
    assert.equal((await call("/env", { root: root.id, set: { MY_TOKEN: "supersecretvalue" } }, "agent")).status, 403);
    const set = await call("/env", { root: root.id, set: { MY_TOKEN: "supersecretvalue" } });
    assert.deepEqual(((await set.json()) as { names: string[] }).names, ["MY_TOKEN"]);
    const listed = await (await call(`/env?root=${root.id}`)).text();
    assert.doesNotMatch(listed, /supersecretvalue/);
    const agent = (await (await call("/exec", { root: root.id, command: `node -e "console.log(process.env.MY_TOKEN)"`, mode: "auto" }, "agent")).json()) as { output: string };
    assert.match(agent.output, /\[redacted:MY_TOKEN\]/);
    assert.doesNotMatch(agent.output, /supersecretvalue/);
    const user = (await (await call("/exec", { root: root.id, command: `node -e "console.log(process.env.MY_TOKEN.length)"`, mode: "auto" })).json()) as { output: string };
    assert.match(user.output, /16/, "the process really had the value");
  });

  test("user terminals: only the user runs commands; output streams with start and exit", async () => {
    const { call } = setup();
    const session = ((await (await call("/term/sessions", { root: root.id })).json()) as { session: { id: string } }).session;
    assert.equal((await call("/term/run", { session: session.id, command: "ls" }, "agent")).status, 403);
    const stream = await call(`/term/stream?session=${session.id}`);
    const reader = stream.body!.getReader();
    assert.equal((await call("/term/run", { session: session.id, command: "echo streamed && exit 2" })).status, 200);
    let text = "";
    while (!/"type":"exit"/.test(text)) text += new TextDecoder().decode((await reader.read()).value);
    await reader.cancel();
    assert.match(text, /event: session/);
    assert.match(text, /"type":"start"/);
    assert.match(text, /streamed/);
    assert.match(text, /"status":"failed","code":2/);
  });
});

describe("Code agent with real commands", () => {
  function host(shellLog: string[]): CodeHost {
    let w: Workspace = { id: "w", title: "t", files: { "package.json": '{"scripts":{"test":"node t.js"}}' }, msgs: [{ role: "user", content: "go" }], decisions: {}, checkpoints: {}, git: NO_GIT, updated: 0 };
    const base = browserHost({ get: () => w, update: (fn) => { w = fn(w); }, checkSyntax: async () => null, shell: async (command, state) => { shellLog.push(command); return { ...state, cwd: "", out: "ok", ok: true }; } });
    return {
      ...base,
      fs: { ...base.fs, kind: "local" },
      // Engine-level check, mirroring the service: auto turns under Balanced, ask turns under Ask.
      commandPolicy: { decide: (command, mode) => assessCommand(command, mode === "auto" ? "balanced" : "ask", mode) },
    };
  }
  const port = (replies: string[]): ModelPort => {
    let i = 0;
    return { label: "f", async *stream() { yield replies[Math.min(i++, replies.length - 1)]; } };
  };
  const turn = (h: CodeHost, replies: string[], mode: "plan" | "ask" | "auto") => runCodeTurn({ host: h, port: port(replies), mode, system: () => codeSystem({ mode, power: "medium", files: {} }), signal: new AbortController().signal });

  test("auto: dev commands and tests run; installs and deletes wait for approval; sudo is refused", async () => {
    const log: string[] = [];
    const h = host(log);
    const r = await turn(h, ['<run>node build.js</run><tool_call name="run_tests">{}</tool_call><run>sudo rm -rf /</run><run>npm install left-pad</run><run>ls</run>'], "auto");
    assert.equal(r.status, "review");
    assert.deepEqual(log, ["node build.js", "npm test"], "only allowed commands ran");
    const calls = h.get().msgs.flatMap((m) => m.calls ?? []);
    assert.deepEqual(calls.map((c) => c.status), ["ok", "ok", "blocked", "proposed", "skipped"]);
    assert.match(calls[2].output, /administrator/);
    assert.equal(calls[3].input.command, "npm install left-pad");
  });

  test("after the user decides, the model is told the real result", () => {
    const log: string[] = [];
    const h = host(log);
    h.update((w) => ({ ...w, msgs: [...w.msgs, { role: "user", tool: true, calls: [{ id: "x1", tool: "run", input: { command: "npm install left-pad" }, status: "ok", approval: "approved", output: "added 1 package", startedAt: 0, finishedAt: 1 }, { id: "x2", tool: "run", input: { command: "rm -rf dist" }, status: "blocked", approval: "declined", output: "", startedAt: 0, finishedAt: 1 }], content: "" }] }));
    const next = continuationMessage(h.get())!.content;
    assert.match(next, /<tool_result id="x1" tool="run" status="ok">\nadded 1 package/);
    assert.match(next, /declined to run: rm -rf dist/);
  });

  test("ask mode: even tests wait for approval", async () => {
    const log: string[] = [];
    const h = host(log);
    const r = await turn(h, ['<tool_call name="run_tests">{}</tool_call>'], "ask");
    assert.equal(r.status, "review");
    assert.equal(log.length, 0);
    assert.equal(h.get().msgs.flatMap((m) => m.calls ?? [])[0].input.command, "npm test");
  });
});
