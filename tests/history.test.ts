import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { codeSystem } from "../lib/agent";
import { browserHost, canContinue, continuationMessage, runCodeTurn } from "../lib/code/engine";
import { agentWrote, blobId, bytes, changesSince, EMPTY_STORE, keepSnapshots, normalizeWorkspace, planRewind, readSnapshot, runIsStale, settleInterrupted, snapshot, userEdited } from "../lib/code/history";
import type { ModelPort } from "../lib/engine/types";
import type { Files } from "../lib/files";
import { NO_GIT } from "../lib/git";
import type { CodeMsg, Workspace } from "../lib/workspace";

const ws = (files: Files, extra: Partial<Workspace> = {}): Workspace => ({ id: "w", title: "t", files, msgs: [], decisions: {}, checkpoints: {}, git: NO_GIT, updated: 0, historyFrom: 0, ...extra });

describe("deduplicated checkpoints", () => {
  test("each file version is stored once, however many checkpoints use it", () => {
    const big = "x".repeat(1_000_000);
    let store = EMPTY_STORE;
    for (let i = 0; i < 10; i++) store = snapshot(store, `c${i}`, { "big.txt": big, "n.txt": String(i) }, i);
    assert.equal(Object.keys(store.snaps).length, 10);
    assert.ok(bytes(store.blobs) < 1_000_100, `stored ${bytes(store.blobs)} bytes for 10 checkpoints of a 1 MB file`);
    assert.deepEqual(readSnapshot(store, "c7"), { "big.txt": big, "n.txt": "7" });
  });

  test("old checkpoints go first past the limit; unused versions are dropped; damage is never half-restored", () => {
    let store = EMPTY_STORE;
    for (let i = 0; i < 35; i++) store = snapshot(store, `c${i}`, { "a.txt": `v${i}` }, i);
    assert.equal(Object.keys(store.snaps).length, 30);
    assert.equal(store.snaps.c0, undefined);
    assert.ok(store.snaps.c34);
    assert.equal(Object.keys(store.blobs).length, 30, "versions only the dropped checkpoints used are gone");
    const kept = keepSnapshots(store, ["c34"]);
    assert.deepEqual(Object.keys(kept.blobs), [blobId("v34")]);
    const damaged = { ...kept, blobs: {} };
    assert.equal(readSnapshot(damaged, "c34"), null);
  });
});

describe("existing sessions keep working", () => {
  test("old full-copy checkpoints are converted once, without losing any", () => {
    const old = ws({ "a.js": "new" }, { historyFrom: undefined, checkpoints: { c1: { "a.js": "one" }, c2: { "a.js": "two", "b.js": "b" } }, msgs: [{ role: "user", content: "p1", checkpoint: "c1" }, { role: "user", content: "p2", checkpoint: "c2" }] });
    const w = normalizeWorkspace(old, 1000);
    assert.deepEqual(w.checkpoints, {});
    assert.deepEqual(readSnapshot(w.snapshots, "c2"), { "a.js": "two", "b.js": "b" });
    assert.equal(w.historyFrom, 1000);
    assert.equal(w.journal?.[0].kind, "migrated");
    assert.equal(normalizeWorkspace(w, 2000), w, "idempotent");
    // A checkpoint from before the journal rewinds the old way: everything goes back.
    assert.deepEqual(planRewind(w, "c1")?.files, { "a.js": "one" });
  });
});

describe("rewind keeps your own edits", () => {
  const base = () => {
    let w = ws({ "a.js": "a0", "b.js": "b0", "d.js": "d0" }, { historyFrom: 0 });
    w = { ...w, snapshots: snapshot(EMPTY_STORE, "cp", w.files, 100), msgs: [{ role: "user", content: "do it", checkpoint: "cp" }] };
    // The agent changes a.js, creates c.js and deletes d.js...
    w = agentWrote({ ...w, files: { "a.js": "a1", "b.js": "b0", "c.js": "c1" } }, [{ path: "a.js", content: "a1" }, { path: "c.js", content: "c1" }, { path: "d.js", content: null }], 200);
    return w;
  };

  test("the agent's changes go back; files you changed yourself keep your version", () => {
    let w = base();
    w = userEdited({ ...w, files: { ...w.files, "b.js": "b-mine" } }, ["b.js"], 300);
    const plan = planRewind(w, "cp")!;
    assert.deepEqual(plan.files, { "a.js": "a0", "b.js": "b-mine", "d.js": "d0" });
    assert.deepEqual(plan.restored, ["a.js", "c.js", "d.js"]);
    assert.deepEqual(plan.kept, [{ path: "b.js", why: "you changed it, not the agent" }]);
  });

  test("a file you edited after the agent keeps your edit", () => {
    const w = base();
    const mine = { ...w, files: { ...w.files, "a.js": "a1 plus my fix" } };
    const plan = planRewind(mine, "cp")!;
    assert.equal(plan.files["a.js"], "a1 plus my fix");
    assert.deepEqual(plan.kept, [{ path: "a.js", why: "you edited it after the agent" }]);
  });

  test("comparing states says who changed each file", () => {
    let w = base();
    w = { ...w, files: { ...w.files, "b.js": "b-mine" } };
    const rows = changesSince(w, "cp")!;
    assert.deepEqual(rows.map((r) => `${r.path}:${r.status}:${r.by}`), ["a.js:modified:agent", "b.js:modified:you", "c.js:added:agent", "d.js:removed:agent"]);
    assert.deepEqual([rows[0].added, rows[0].removed], [1, 1]);
  });

  test("your repeated saves make one audit entry", () => {
    let w = ws({});
    for (let t = 0; t < 5; t++) w = userEdited(w, ["a.js"], 1000 + t * 1000, "saved");
    w = userEdited(w, ["a.js"], 200_000, "saved");
    assert.deepEqual(w.journal?.map((e) => e.text), ["You saved a.js", "You saved a.js"]);
  });
});

describe("interrupted runs", () => {
  test("results are saved as each action finishes, and a stopped run reruns nothing", async () => {
    let w = ws({ "a.txt": "one" }, { msgs: [{ role: "user", content: "go", checkpoint: "c" }] });
    const states: Workspace[] = [];
    const host = browserHost({ get: () => w, update: (fn) => { w = fn(w); states.push(w); }, checkSyntax: async () => null });
    const ctrl = new AbortController();
    let round = 0;
    const port: ModelPort = {
      label: "f",
      async *stream() {
        if (round++ === 0) yield '<tool_call name="edit_file">{"path": "a.txt", "old": "one", "new": "two"}</tool_call>\n<tool_call name="read_file">{"path": "a.txt"}</tool_call>\n<tool_call name="read_file">{"path": "a.txt"}</tool_call>';
        else yield "Done.";
      },
    };
    // The page "closes" (the run is stopped) right after the first action was saved.
    const realUpdate = host.update;
    host.update = (fn) => { realUpdate(fn); if (w.msgs.at(-1)?.partial && w.msgs.at(-1)?.calls?.length === 1) ctrl.abort(new Error("page closed")); };
    await runCodeTurn({ host, port, mode: "auto", system: (files) => codeSystem({ mode: "auto", power: "medium", files }), signal: ctrl.signal, sleep: async () => {}, makeId: (() => { let n = 0; return () => `e${++n}`; })() });
    assert.ok(states.some((s) => s.msgs.at(-1)?.partial), "saved while running");
    assert.equal(w.files["a.txt"], "two");
    assert.equal(w.journal?.some((e) => e.kind === "agent" && e.path === "a.txt"), true, "the agent's write is in the journal");
    const ran = w.msgs.flatMap((m) => m.calls ?? []).map((c) => c.tool);
    assert.deepEqual(ran, ["edit_file"], "only the action that ran is recorded");
  });

  test("a stale run is settled: its saved results stay, marked interrupted, and Continue tells the model", () => {
    const partial: CodeMsg = { role: "user", tool: true, partial: true, calls: [{ id: "1", tool: "run", input: { command: "npm i" }, status: "ok", output: "added 3", startedAt: 0, finishedAt: 1 }], content: '<tool_result id="1">added 3</tool_result>\n\n(Still running: more results may follow.)' };
    const w = ws({}, { msgs: [{ role: "user", content: "install", checkpoint: "c" }, { role: "assistant", content: "<run>npm i</run><run>npm test</run>" }, partial], run: { startedAt: 0, beat: 0 } });
    assert.equal(runIsStale(w, 60_000), true);
    assert.equal(runIsStale({ ...w, run: { startedAt: 0, beat: 55_000 } }, 60_000), false, "a live heartbeat is not stale");
    const s = settleInterrupted(w, 60_000);
    const last = s.msgs.at(-1)!;
    assert.equal(last.partial, undefined);
    assert.match(last.content, /Interrupted: the actions above ran/);
    assert.doesNotMatch(last.content, /Still running/);
    assert.equal(s.run, undefined);
    assert.equal(s.journal?.at(-1)?.kind, "interrupted");
    assert.equal(canContinue(s.msgs), true);
    assert.equal(continuationMessage(s), null, "the model sees the results as they are; nothing is re-sent or rerun");
  });

  test("a prompt that never got a reply can be continued", () => {
    assert.equal(canContinue([{ role: "user", content: "hello", checkpoint: "c" }]), true);
    assert.equal(canContinue([]), false);
  });
});
