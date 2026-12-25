import assert from "node:assert/strict";
import { describe, test } from "node:test";
import vm from "node:vm";
import { codeSystem, parseReply } from "../lib/agent";
import { browserHost, canContinue, continuationMessage, modelMessages, runCodeTurn, type CodeHost, type TurnOptions } from "../lib/code/engine";
import type { ModelPort } from "../lib/engine/types";
import type { Files } from "../lib/files";
import { NO_GIT } from "../lib/git";
import { runShell, sandboxDocument } from "../lib/shell";
import type { ApiMsg } from "../lib/stream";
import type { Workspace } from "../lib/workspace";

// ---------------------------------------------------------------- fakes

function workspace(files: Files = {}, prompt = "Do the task"): Workspace {
  return { id: "w1", title: "t", files, msgs: [{ role: "user", content: prompt, checkpoint: "c1" }], decisions: {}, checkpoints: {}, git: NO_GIT, updated: 0 };
}

/** A host over an in-memory workspace. `node x.js` fails when the file contains "FAIL"; other commands use the real shell. */
function host(ws: Workspace) {
  let w = ws;
  const commands: string[] = [];
  const h: CodeHost & { commands: string[]; ws: () => Workspace } = Object.assign(browserHost({
    get: () => w,
    update: (fn) => { w = fn(w); },
    async shell(command, state) {
      commands.push(command);
      const node = /^node\s+(\S+)$/.exec(command);
      if (node) {
        const src = state.files[node[1]];
        if (src === undefined) return { ...state, cwd: "", out: `node: ${node[1]}: No such file or directory`, ok: false };
        return { ...state, cwd: "", out: src.includes("FAIL") ? "AssertionError: expected 3, got 4" : "ok", ok: !src.includes("FAIL") };
      }
      return runShell(command, { ...state, cwd: "" });
    },
    checkSyntax: async (code) => (code.includes("((") ? "SyntaxError: Unexpected token" : null),
  }), { commands, ws: () => w });
  return h;
}

type Script = (ctx: { round: number; last: string; messages: ApiMsg[] }) => string | Error | { partial: string; error: Error };

function model(script: Script) {
  let round = 0;
  const port: ModelPort & { rounds: () => number } = {
    label: "fake",
    rounds: () => round,
    async *stream(messages, signal) {
      const out = script({ round: round++, last: String(messages[messages.length - 1].content), messages });
      if (out instanceof Error) throw out;
      if (typeof out !== "string") {
        yield out.partial;
        throw out.error;
      }
      for (let i = 0; i < out.length; i += 40) {
        if (signal.aborted) throw signal.reason;
        yield out.slice(i, i + 40);
      }
    },
  };
  return port;
}

let n = 0;
function turn(h: CodeHost, port: ModelPort, mode: TurnOptions["mode"] = "auto", extra: Partial<TurnOptions> = {}) {
  return runCodeTurn({ host: h, port, mode, system: (files) => codeSystem({ mode, power: "medium", files }), signal: new AbortController().signal, sleep: async () => {}, makeId: () => `x${++n}`, ...extra });
}

const tools = (h: ReturnType<typeof host>) => h.ws().msgs.flatMap((m) => m.calls ?? []);

// ---------------------------------------------------------------- protocol

describe("reply protocol", () => {
  test("extra closing tags a model adds are not shown as prose", () => {
    const p = parseReply('Here are the files.\n<file path="a.js">x</file></file>\n</file>\nDone.');
    assert.equal(p.prose, "Here are the files.\n\nDone.");
    assert.equal(p.changes[0].content, "x");
  });

  test("legacy tags and tool calls become ordered actions; prose excludes them", () => {
    const p = parseReply('I will look first.\n<tool_call name="read_file">{"path": "a.js"}</tool_call>\n<file path="b.js">x</file>\n<run>node b.js</run>\n<delete path="c.js" />');
    assert.equal(p.prose, "I will look first.");
    assert.deepEqual(p.actions.map((a) => a.tool), ["read_file", "write_file", "run", "delete_file"]);
    assert.deepEqual(p.actions[0].args, { path: "a.js" });
    assert.deepEqual(p.runs, ["node b.js"]);
  });

  test("malformed output: bad JSON, unsafe paths and cut-off blocks are reported, not executed", () => {
    const p = parseReply('<tool_call name="read_file">{path: a.js}</tool_call><file path="../../etc/x">y</file><file path="d.js">half');
    assert.match(p.actions[0].error ?? "", /not valid JSON/);
    assert.match(p.actions[1].error ?? "", /Invalid path/);
    assert.deepEqual(p.incomplete, ["file d.js"]);
    assert.equal(p.changes.find((c) => c.path === "d.js")?.done, false);
  });

  test("a tool's name used as a tag is never dropped silently", () => {
    const p = parseReply('Fixing it.\n<read_file path="a.js" /> <read_file path="b.js" />\n</tool_calls>\n<edit_file path="a.js">\nfunction round(n) { return n; }\n</edit_file>\n<write_file path="c.js">\n1;\n</write_file>\n<run>node a.js</run>');
    assert.equal(p.prose, "Fixing it.");
    assert.deepEqual(p.actions.map((a) => a.tool), ["read_file", "read_file", "edit_file", "write_file", "run"]);
    assert.deepEqual(p.actions[0].args, { path: "a.js" });
    assert.match(p.actions[2].error ?? "", /Nothing was changed.*tool_call name="edit_file"/);
    assert.deepEqual(p.actions[3].args, { path: "c.js", content: "1;" });
    const pair = parseReply('<edit_file path="a.js">\n  return 1;\n</edit_file> <edit_file path="a.js">\n  return 2;\n</edit_file>\n<run>node a.js</run>');
    assert.deepEqual(pair.actions, [{ tool: "edit_file", args: { path: "a.js", old: "  return 1;", new: "  return 2;" } }, { tool: "run", args: { command: "node a.js" } }]);
    assert.equal(pair.prose, "");
    assert.deepEqual(parseReply('<edit_file path="a.js">x</edit_file><edit_file path="a.js">y').incomplete, ["edit_file a.js"]);
    assert.deepEqual(parseReply('<edit_file path="a.js">half').incomplete, ["edit_file a.js"]);
    assert.equal(parseReply('<read_file path="a.js"></read_file> Then more.').prose, "Then more.");
  });

  test("imagined tool results are cut off", () => {
    const p = parseReply('<run>node test.js</run>\n<tool_result id="x" tool="run" status="ok">all passed</tool_result>\nGreat, tests pass! <file path="z.js">1</file>');
    assert.equal(p.fabricated, true);
    assert.deepEqual(p.actions.map((a) => a.tool), ["run"]);
    assert.equal(parseReply("Command results:\n$ ls\nok").fabricated, true);
  });
});

// ---------------------------------------------------------------- the loop

describe("auto mode", () => {
  test("inspect, edit, test, observe, answer; every execution is structured and unique", async () => {
    const h = host(workspace({ "math.js": "function add(a, b) {\n  return a - b;\n}\n", "test.js": "assert add FAIL" }));
    const port = model(({ round }) => {
      if (round === 0) return '<tool_call name="read_file">{"path": "math.js"}</tool_call>';
      if (round === 1) return '<tool_call name="edit_file">{"path": "math.js", "old": "return a - b;", "new": "return a + b;"}</tool_call>\n<tool_call name="run_tests">{}</tool_call>';
      if (round === 2) return '<file path="test.js">assert add ok</file>\n<tool_call name="run_tests">{}</tool_call>';
      return "Fixed add() and the tests pass.";
    });
    const r = await turn(h, port);
    assert.equal(r.status, "done");
    assert.equal(r.verified, true);
    assert.equal(h.ws().files["math.js"].includes("return a + b;"), true);
    const execs = tools(h);
    assert.deepEqual(execs.filter((e) => e.tool !== "check_syntax").map((e) => `${e.tool}:${e.status}`), ["read_file:ok", "edit_file:applied", "run_tests:error", "write_file:applied", "run_tests:ok", "run_tests:ok", "review_diff:ok"]);
    assert.equal(new Set(execs.map((e) => e.id)).size, execs.length, "unique execution IDs");
    for (const e of execs) assert.ok(e.startedAt <= e.finishedAt && typeof e.input === "object" && e.output);
    assert.match(h.ws().msgs[2].content, /<tool_result id="x\d+" tool="read_file" status="ok">/);
    assert.match(h.ws().msgs[2].content, / {3}2 {4}return a - b;/, "line-numbered file content");
    const last = h.ws().msgs[h.ws().msgs.length - 1];
    assert.equal(last.final, true, "closing verification recorded");
  });

  test("the model cannot fake a passing result: its text is removed and the real result is sent", async () => {
    const h = host(workspace({ "test.js": "FAIL" }));
    const port = model(({ round }) => (round === 0 ? "<run>node test.js</run>\nCommand results:\n$ node test.js\nall 12 tests passed" : "Done."));
    await turn(h, port);
    const reply = h.ws().msgs[1];
    assert.doesNotMatch(reply.content, /12 tests passed/);
    assert.ok(reply.note);
    const result = h.ws().msgs[2];
    assert.match(result.content, /status="error"/);
    assert.match(result.content, /AssertionError/);
    assert.match(result.content, /formatted as tool results/);
  });

  test("tool errors go back to the model, which retries", async () => {
    const h = host(workspace({ "a.js": "x = 1;\nx = 1;\n" }));
    const port = model(({ round }) => {
      if (round === 0) return '<tool_call name="edit_file">{"path": "a.js", "old": "x = 1;", "new": "x = 2;"}</tool_call>';
      if (round === 1) return '<tool_call name="edit_file">{"path": "a.js", "old": "x = 1;\\nx = 1;", "new": "x = 2;"}</tool_call>';
      return "Done.";
    });
    await turn(h, port);
    const execs = tools(h).filter((e) => e.tool === "edit_file");
    assert.equal(execs[0].status, "error");
    assert.match(execs[0].output, /appears 2 times/);
    assert.equal(execs[1].status, "applied");
    assert.equal(h.ws().files["a.js"], "x = 2;\n");
  });

  test("failed verification is sent back; the fix is verified", async () => {
    const h = host(workspace());
    const port = model(({ round }) => {
      if (round === 0) return '<file path="data.json">{"a": 1,}</file>';
      if (round === 1) return "Created data.json.";
      if (round === 2) return '<file path="data.json">{"a": 1}</file>';
      return "Fixed the JSON.";
    });
    const r = await turn(h, port);
    assert.equal(r.verified, true);
    const checks = tools(h).filter((e) => e.tool === "check_json");
    assert.deepEqual(checks.map((c) => c.status), ["error", "ok"]);
  });

  test("broken links and syntax errors are caught by verification", async () => {
    const h = host(workspace());
    const port = model(({ round }) => (round === 0 ? '<file path="index.html"><script src="app.js"></script></file><file path="b.js">f((</file>' : "Done."));
    const r = await turn(h, port, "auto", { maxRounds: 2 });
    assert.equal(r.verified, false);
    const out = tools(h).filter((e) => e.status === "error").map((e) => e.output).join("\n");
    assert.match(out, /missing files: app\.js/);
    assert.match(out, /SyntaxError/);
  });

  test("unknown tools and wrong arguments return structured errors", async () => {
    const h = host(workspace());
    const port = model(({ round }) => (round === 0 ? '<tool_call name="rm_rf">{}</tool_call><tool_call name="read_file">{"file": "a"}</tool_call>' : "Ok."));
    await turn(h, port);
    const [a, b] = tools(h);
    assert.match(a.output, /Unknown tool "rm_rf". Available: list_files/);
    assert.match(b.output, /Missing required argument "path"/);
  });
});

describe("permission modes", () => {
  test("ask: changes are proposed, not applied; commands after them wait; writing commands are blocked", async () => {
    const h = host(workspace({ "a.js": "1" }));
    const port = model(() => '<run>rm a.js</run><file path="a.js">2</file><run>ls</run>');
    const r = await turn(h, port, "ask");
    assert.equal(r.status, "review");
    assert.equal(h.ws().files["a.js"], "1", "nothing changed");
    assert.deepEqual(tools(h).map((e) => e.status), ["blocked", "proposed", "skipped"]);
    assert.deepEqual(h.ws().msgs[1].changes, [{ path: "a.js", content: "2", done: true, before: "1" }], "keeps what the file was, for review and safe apply");
    assert.equal(h.commands.length, 0);
  });

  test("ask: after review, Continue tells the model what the user decided", async () => {
    const h = host(workspace({ "a.js": "1" }));
    await turn(h, model(() => '<file path="a.js">2</file>'), "ask");
    h.update((w) => ({ ...w, decisions: { "1:a.js": "rejected" } }));
    assert.equal(canContinue(h.ws().msgs), true);
    assert.match(continuationMessage(h.ws())?.content ?? "", /a\.js: rejected/);
  });

  test("plan: reading is allowed, changes are blocked", async () => {
    const h = host(workspace({ "a.js": "1" }));
    const port = model(({ round }) => (round === 0 ? '<tool_call name="search">{"pattern": "1"}</tool_call><file path="a.js">2</file>' : "1. Change a.js"));
    const r = await turn(h, port, "plan");
    assert.equal(r.status, "done");
    assert.deepEqual(tools(h).map((e) => e.status), ["ok", "blocked"]);
    assert.equal(h.ws().files["a.js"], "1");
  });
});

describe("streams and interruptions", () => {
  test("a reply cut off by a network error is kept, marked, and its actions are not run", async () => {
    const h = host(workspace());
    const port = model(() => ({ partial: '<file path="a.js">done</file><run>ls</run> and', error: new TypeError("network error") }));
    const r = await turn(h, port);
    assert.equal(r.status, "error");
    const last = h.ws().msgs[h.ws().msgs.length - 1];
    assert.equal(last.interrupted, true);
    assert.equal(h.ws().files["a.js"], undefined);
    assert.equal(h.commands.length, 0);
    assert.equal(canContinue(h.ws().msgs), true);
    assert.match(continuationMessage(h.ws())?.content ?? "", /interrupted/);
  });

  test("stopping keeps the partial reply and runs nothing", async () => {
    const h = host(workspace());
    const ctrl = new AbortController();
    const port: ModelPort = {
      label: "slow",
      async *stream(_m, signal) {
        yield "<file path=\"a.js\">";
        ctrl.abort(new Error("stopped"));
        if (signal.aborted) throw signal.reason;
      },
    };
    const r = await turn(h, port, "auto", { signal: ctrl.signal });
    assert.equal(r.status, "stopped");
    assert.equal(h.ws().msgs[1].interrupted, true);
    assert.equal(Object.keys(h.ws().files).length, 0);
  });

  test("a recoverable error before any text is retried; a cut-off file is sent back", async () => {
    const h = host(workspace());
    const port = model(({ round }) => {
      if (round === 0) return new Error("Rate limit reached");
      if (round === 1) return '<file path="a.js">half';
      if (round === 2) return '<file path="a.js">whole</file>';
      return "Done.";
    });
    const r = await turn(h, port);
    assert.equal(r.status, "done");
    assert.equal(h.ws().files["a.js"], "whole");
    assert.ok(h.ws().msgs.some((m) => /file a\.js was cut off/.test(m.content)));
  });

  test("empty replies and endless loops end with a clear error", async () => {
    let r = await turn(host(workspace()), model(() => ""));
    assert.equal(r.status, "error");
    assert.match(r.error ?? "", /empty reply twice/);
    r = await turn(host(workspace()), model(() => '<tool_call name="list_files">{}</tool_call>'), "auto", { maxRounds: 3 });
    assert.equal(r.status, "limit");
  });

  test("old tool results are shortened in the model's context", () => {
    const long = "y".repeat(5000);
    const msgs = Array.from({ length: 6 }, () => ({ role: "user" as const, tool: true, calls: [], content: long }));
    const out = modelMessages("sys", msgs);
    assert.equal(out.filter((m) => String(m.content).includes("older result shortened")).length, 2);
  });
});

describe("sandboxed node", () => {
  async function run(code: string) {
    const doc = sandboxDocument("id1", code);
    const script = doc.slice("<script>".length, doc.lastIndexOf("</script>"));
    const logs: string[] = [];
    return new Promise<{ failed: boolean; logs: string[] }>((resolve) => {
      const parent = { postMessage: (m: { type: string; text: unknown }) => (m.type === "log" ? logs.push(String(m.text)) : resolve({ failed: m.text === true, logs })) };
      vm.runInNewContext(script, { parent, window: { addEventListener() {} }, console: {}, JSON, Object, Error });
    });
  }

  test("passing asserts pass; failing asserts, throws and exit codes fail", async () => {
    assert.equal((await run('const assert = require("assert"); assert.strictEqual(1 + 2, 3); assert.deepStrictEqual([1], [1]); console.log("ok")')).failed, false);
    const bad = await run('const assert = require("node:assert"); assert.strictEqual(1 + 2, 4)');
    assert.equal(bad.failed, true);
    assert.match(bad.logs.join(), /AssertionError: Expected 4, got 3/);
    assert.equal((await run("process.exit(1)")).failed, true);
    assert.equal((await run("process.exitCode = 2")).failed, true);
    assert.equal((await run("process.exit(0)")).failed, false);
    assert.match((await run('require("fs")')).logs.join(), /not available in the browser sandbox/);
  });
});

test("a file tag with a missing quote still creates the file", () => {
  for (const tag of ['<file path="stars.js>', "<file path=stars.js>", '<file path="stars.js">']) {
    const reply = parseReply(`I will write it.\n${tag}\nconst a = 1 < 2;\n</file>\nDone.`);
    assert.deepEqual(reply.changes.map((c) => [c.path, c.content, c.done]), [["stars.js", "const a = 1 < 2;", true]]);
    assert.doesNotMatch(reply.prose, /const a/);
  }
});
