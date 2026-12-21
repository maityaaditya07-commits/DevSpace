import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import { chatSystem } from "../lib/context";
import { addMemory, approveProposal, readMemories, readMemoryBudget, removeMemory, setMemoryBudget, updateMemory } from "../lib/memory";
import {
  buildProposals, checkPrivacy, detectCandidates, findConflict, findDuplicate, memoryIssues, migrateMemories, parseProposals,
  selectMemories, stripProposals, TEMPORARY_MS, type Memory,
} from "../lib/memory-core";

// A minimal localStorage, so the real repository (lib/memory.ts over lib/store.ts) runs unchanged.
class FakeStorage {
  [key: string]: unknown;
  getItem(k: string) { return Object.hasOwn(this, k) ? String(this[k]) : null; }
  setItem(k: string, v: string) { this[k] = String(v); }
  removeItem(k: string) { delete this[k]; }
}
const g = globalThis as unknown as { localStorage: FakeStorage };
const USER = "tester@example.com";
const stored = () => JSON.parse(g.localStorage.getItem(`u:${USER}:memories`) ?? "null");

let n = 0;
const mem = (text: string, extra: Partial<Memory> = {}): Memory => ({ id: `m${++n}`, kind: "global", text, pinned: false, source: "user", created: 1, updated: 1, ...extra });
const ok = <T extends { ok: boolean }>(r: T) => {
  assert.equal(r.ok, true, JSON.stringify(r));
  return r as Extract<T, { ok: true }>;
};

beforeEach(() => {
  g.localStorage = new FakeStorage();
  g.localStorage.setItem("session", JSON.stringify({ email: USER, name: "T" }));
});

describe("migration", () => {
  test("reads version 1 (bare array) records without losing any", () => {
    const v1 = [{ id: "a", kind: "global", text: "Lives in Pune" }, { id: "b", kind: "technical", text: "Uses pnpm" }];
    const out = migrateMemories(v1, 1000);
    assert.deepEqual(out.map((m) => [m.id, m.kind, m.text, m.pinned, m.source]), [["a", "global", "Lives in Pune", false, "user"], ["b", "technical", "Uses pnpm", false, "user"]]);
    assert.ok(out.every((m) => m.created === 1000 && m.projectId === undefined && m.expires === undefined));
  });

  test("tolerates bad data: empty text dropped, unknown kind becomes global, duplicate ids made unique", () => {
    const out = migrateMemories([{ id: "x", text: "  " }, { id: "x", kind: "weird", text: "One" }, { id: "x", text: "Two" }, null, 5]);
    assert.equal(out.length, 2);
    assert.equal(out[0].kind, "global");
    assert.notEqual(out[0].id, out[1].id);
    assert.deepEqual(migrateMemories("garbage"), []);
    assert.deepEqual(migrateMemories(null), []);
  });

  test("version 2 round-trips unchanged", () => {
    const m = mem("Prefers tabs", { kind: "preference", pinned: true, projectId: "p1" });
    const json = (x: unknown) => JSON.parse(JSON.stringify(x)); // storage is JSON
    assert.deepEqual(json(migrateMemories({ version: 2, items: [m] })), json([m]));
  });

  test("existing stored memories survive and are rewritten in the new format on the next change", () => {
    g.localStorage.setItem(`u:${USER}:memories`, JSON.stringify([{ id: "old1", kind: "technical", text: "Uses Arch Linux" }]));
    assert.equal(readMemories()[0].text, "Uses Arch Linux");
    ok(addMemory("preference", "Likes short answers"));
    const file = stored();
    assert.equal(file.version, 2);
    assert.deepEqual(file.items.map((m: Memory) => m.id).sort(), ["old1", file.items.find((m: Memory) => m.id !== "old1").id].sort());
  });
});

describe("creation", () => {
  test("adds a memory with metadata and normalised whitespace", () => {
    const { memory } = ok(addMemory("technical", "  Uses   Next.js 16  ", { projectId: "p1", now: 5000 }));
    assert.equal(memory.text, "Uses Next.js 16");
    assert.equal(memory.projectId, "p1");
    assert.equal(memory.created, 5000);
    assert.equal(readMemories(5000).length, 1);
  });

  test("temporary memories expire", () => {
    ok(addMemory("temporary", "Preparing for exams this week", { now: 0 }));
    assert.equal(readMemories(TEMPORARY_MS - 1).length, 1);
    assert.equal(readMemories(TEMPORARY_MS + 1).length, 0);
  });

  test("rejects empty and overlong text", () => {
    assert.equal(addMemory("global", "   ").ok, false);
    assert.equal(addMemory("global", "x".repeat(501)).ok, false);
  });

  test("edits and pins keep the id", () => {
    const { memory } = ok(addMemory("global", "Studies computer science"));
    ok(updateMemory(memory.id, { text: "Studies computer engineering", pinned: true }));
    const [after] = readMemories();
    assert.equal(after.id, memory.id);
    assert.equal(after.text, "Studies computer engineering");
    assert.equal(after.pinned, true);
  });
});

describe("deletion", () => {
  test("removes only the chosen memory", () => {
    const a = ok(addMemory("global", "Likes chess")).memory;
    ok(addMemory("global", "Plays guitar"));
    removeMemory(a.id);
    assert.deepEqual(readMemories().map((m) => m.text), ["Plays guitar"]);
    removeMemory("does-not-exist");
    assert.equal(readMemories().length, 1);
  });
});

describe("duplicates and contradictions", () => {
  test("detects the same statement despite case, punctuation and filler words", () => {
    const list = [mem("I prefer TypeScript for frontend work")];
    assert.ok(findDuplicate("i prefer typescript for frontend work!", list));
    assert.ok(findDuplicate("Prefers TypeScript for the frontend work", list));
    assert.equal(findDuplicate("Prefers Python for data work", list), undefined);
  });

  test("a negated statement is a contradiction, not a duplicate", () => {
    const list = [mem("Likes tabs for indentation", { kind: "preference" })];
    assert.equal(findDuplicate("Doesn't like tabs for indentation", list), undefined);
    assert.ok(findConflict("Doesn't like tabs for indentation", "preference", list));
  });

  test("rival values in the same kind of statement conflict; unrelated preferences do not", () => {
    const list = [mem("Prefers TypeScript", { kind: "preference" })];
    assert.ok(findConflict("Prefers Python", "preference", list));
    assert.equal(findConflict("Prefers dark mode", "preference", list), undefined);
  });

  test("scope matters: the same text in another project is not a duplicate", () => {
    assert.equal(findDuplicate("Uses Tailwind", [mem("Uses Tailwind", { projectId: "a" })], { projectId: "b" }), undefined);
  });

  test("the repository refuses duplicates and can replace a contradicted memory", () => {
    ok(addMemory("preference", "Prefers TypeScript"));
    const dup = addMemory("preference", "prefers typescript.");
    assert.equal(dup.ok, false);
    const [proposal] = buildProposals([{ kind: "preference", text: "Prefers Python", from: "assistant" }], readMemories(), {}, () => "p1");
    assert.equal(proposal.conflictWith?.text, "Prefers TypeScript");
    ok(approveProposal(proposal, { replace: true }));
    assert.deepEqual(readMemories().map((m) => m.text), ["Prefers Python"]);
  });

  test("settings flags duplicates and contradictions among saved memories", () => {
    const a = mem("Uses VS Code", { kind: "technical" });
    const b = mem("uses vs code", { kind: "technical" });
    const issues = memoryIssues([a, b, mem("Lives in Delhi")]);
    assert.equal(issues.get(a.id), "Possible duplicate");
    assert.equal(issues.size, 2);
  });
});

describe("privacy", () => {
  const secrets = [
    "my api key is sk-abcdefghijklmnopqrstuvwx",
    "NVIDIA key nvapi-abcdefghijklmnopqrstuvwxyz123",
    "password: hunter22",
    "card 4111 1111 1111 1111",
    "SSN 123-45-6789",
    "Aadhaar 1234 5678 9012",
    "my number is 1234 5678 9012",
    "PAN ABCDE1234F",
    "-----BEGIN RSA PRIVATE KEY-----",
  ];
  for (const s of secrets) test(`blocks: ${s.slice(0, 24)}`, () => assert.equal(checkPrivacy(s).level, "secret"));

  test("flags highly personal data and passes ordinary facts", () => {
    assert.equal(checkPrivacy("Was diagnosed with ADHD").level, "personal");
    assert.equal(checkPrivacy("Email me at a@b.co").level, "personal");
    assert.equal(checkPrivacy("Prefers TypeScript and short answers").level, "ok");
    assert.notEqual(checkPrivacy("Order number 4111 1111 1111 1112").level, "secret", "fails the Luhn check, so not a card");
  });

  test("secrets are never saved, even with approval", () => {
    assert.equal(addMemory("global", "password: hunter22", { allowPersonal: true }).ok, false);
    const [p] = buildProposals([{ kind: "global", text: "token = ghp_abcdefghijklmnopqrstuvwxyz", from: "assistant" }], [], {}, () => "x");
    assert.equal(p.status, "blocked");
    assert.equal(approveProposal(p, {}).ok, false);
    assert.equal(readMemories().length, 0);
  });

  test("personal data needs explicit confirmation", () => {
    const first = addMemory("global", "Has an anxiety disorder");
    assert.equal(first.ok, false);
    assert.ok(!first.ok && first.personal);
    ok(addMemory("global", "Has an anxiety disorder", { allowPersonal: true }));
  });

  test("incognito and memory-off chats get no memory and no proposal protocol", () => {
    const memories = [mem("Secret project codename Falcon")];
    const base = { memories, project: undefined, web: "", power: "medium" as const };
    assert.ok(chatSystem({ ...base, useMemory: true, incognito: false }).includes("Falcon"));
    for (const prompt of [chatSystem({ ...base, useMemory: true, incognito: true }), chatSystem({ ...base, useMemory: false, incognito: false })]) {
      assert.ok(!prompt.includes("Falcon"));
      assert.ok(!prompt.includes("memory_proposal"));
    }
  });
});

describe("retrieval", () => {
  const list = [
    mem("Uses Next.js and Tailwind for web apps", { kind: "technical", updated: 3 }),
    mem("Has a dog called Bruno", { updated: 2 }),
    mem("Prefers concise answers", { kind: "preference" }),
    mem("Exam on Friday", { kind: "temporary", expires: 10_000 }),
    mem("Project Atlas uses Postgres", { kind: "project", projectId: "atlas" }),
    mem("Always answer in British English", { pinned: true }),
  ];

  test("sends only relevant memories, plus pinned and preferences", () => {
    const picked = selectMemories(list, { query: "How do I add dark mode to my Next.js app with Tailwind?", now: 20_000 }).memories.map((m) => m.text);
    assert.ok(picked.includes("Uses Next.js and Tailwind for web apps"));
    assert.ok(picked.includes("Always answer in British English"));
    assert.ok(picked.includes("Prefers concise answers"));
    assert.ok(!picked.includes("Has a dog called Bruno"));
    assert.ok(!picked.includes("Exam on Friday"), "expired");
    assert.ok(!picked.includes("Project Atlas uses Postgres"), "other project");
    assert.equal(picked[0], "Always answer in British English", "pinned first");
  });

  test("project memories apply inside their project", () => {
    const picked = selectMemories(list, { query: "schema question", projectId: "atlas", now: 0 }).memories.map((m) => m.text);
    assert.ok(picked.includes("Project Atlas uses Postgres"));
    assert.ok(picked.includes("Exam on Friday"), "temporary context still live at t=0");
  });

  test("stays within the token budget", () => {
    const many = Array.from({ length: 50 }, (_, i) => mem(`Next.js fact number ${i} about routing and caching`, { kind: "technical" }));
    const sel = selectMemories(many, { query: "next.js routing caching", budget: 60 });
    assert.ok(sel.tokens <= 60);
    assert.ok(sel.memories.length > 0 && sel.memories.length < 50);
    assert.equal(selectMemories(many, { query: "next.js routing", budget: 0 }).memories.length, 0);
  });

  test("budget setting is clamped and stored per user", () => {
    assert.equal(readMemoryBudget(), 400);
    setMemoryBudget(99999);
    assert.equal(readMemoryBudget(), 4000);
    setMemoryBudget(-5);
    assert.equal(readMemoryBudget(), 0);
  });
});

describe("proposals", () => {
  test("parses, then strips, proposal tags (also half-streamed ones)", () => {
    const reply = 'Sure.\n<memory_proposal kind="technical">Uses pnpm</memory_proposal>';
    assert.deepEqual(parseProposals(reply), [{ kind: "technical", text: "Uses pnpm" }]);
    assert.equal(stripProposals(reply), "Sure.");
    assert.equal(stripProposals('Sure.\n<memory_proposal kind="tech'), "Sure.");
    assert.equal(stripProposals("Sure.\n<memo"), "Sure.");
  });

  test("detects explicit statements in the user's message", () => {
    const found = detectCandidates("Please remember that I use pnpm. Also I prefer short answers.");
    assert.deepEqual(found.map((c) => c.kind), ["global", "preference"]);
    assert.equal(found[1].text, "Prefers short answers");
    assert.deepEqual(detectCandidates("What is a closure?"), []);
  });

  test("drops proposals that are already remembered or repeated", () => {
    const out = buildProposals(
      [{ kind: "technical", text: "Uses pnpm", from: "assistant" }, { kind: "technical", text: "uses PNPM", from: "detected" }, { kind: "technical", text: "Uses Bun", from: "assistant" }],
      [mem("Uses Bun", { kind: "technical" })],
      {},
      () => `p${++n}`,
    );
    assert.deepEqual(out.map((p) => p.text), ["Uses pnpm"]);
    assert.equal(out[0].status, "pending");
  });
});

import { autoSaveProposal, undoAutoSave } from "../lib/memory";
import { memoryProtocol } from "../lib/memory-core";

describe("memory saves itself, without near-copies", () => {
  const propose = (text: string) => buildProposals([{ kind: "global", text, from: "assistant" }], readMemories(), {}, () => Math.random().toString(36).slice(2))[0];

  test("a worthwhile note is saved at once, and Undo removes it", () => {
    const p = propose("Aditya mentioned that he is training for a half marathon.");
    const done = autoSaveProposal(p, {});
    assert.ok(done);
    assert.equal(readMemories().length, 1);
    undoAutoSave(done!);
    assert.equal(readMemories().length, 0);
  });

  test("an update of the same fact replaces it (10kg, 10 kg, 20 lbs stay one note), and Undo brings the old text back", () => {
    autoSaveProposal(propose("Aditya mentioned that he has been going to the gym for three months and lost 10kg so far."), {});
    assert.equal(propose("Aditya mentioned that he has been going to the gym for three months and lost 10 kg so far."), undefined, "the same fact again is not even proposed");
    const update = propose("Aditya mentioned that he has been going to the gym for three months and lost 20 lbs so far.");
    const done = autoSaveProposal(update, {});
    assert.equal(readMemories().length, 1);
    assert.match(readMemories()[0].text, /20 lbs/);
    undoAutoSave(done!);
    assert.match(readMemories()[0].text, /10kg/);
  });

  test("personal notes still wait for the user; secrets are never saved", () => {
    const personal = propose("Aditya mentioned that his phone number is +91 98765 43210.");
    assert.ok(!personal || autoSaveProposal(personal, {}) === null);
    assert.equal(readMemories().length, 0);
  });

  test("the model is told to save worthwhile things, in short notes starting with the user's name", () => {
    const p = memoryProtocol("Aditya");
    assert.match(p, /Aditya mentioned that/);
    assert.match(p, /save it/);
    assert.match(chatSystem({ memories: [], useMemory: true, web: "", power: "medium", incognito: false, name: "Aditya Maity" }), /Aditya mentioned that/);
  });
});
