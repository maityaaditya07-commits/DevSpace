import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { DECLARED_PATTERN, declared, projectSymbols } from "../lib/code/definition";
import { nextProblem, type Problem } from "../lib/code/problems";

describe("names across the project", () => {
  test("what a line declares", () => {
    const names = ["export default async function load() {", "  private static class Inner {", "def area(w):", "func (s *Server) Start() {", "pub fn go_now()", "const x = 1", "type Name = string;", "return value;", "  if (a) {"].map((l) => { const d = declared(l); return d && `${d.kind} ${d.name}`; });
    assert.deepEqual(names, ["function load", "class Inner", "def area", "func Start", "fn go_now", "const x", "type Name", null, null]);
    assert.equal("export function go()".slice(declared("export function go()")!.col - 1), "go()");
  });
  test("search in a browser session: any case, code files only", () => {
    const files = { "a.ts": "function getUser() {}\nconst other = 1;", "b.py": "class UserStore:\n  pass", "c.md": "class User" };
    assert.deepEqual(projectSymbols(files, "user").map((s) => `${s.path}:${s.line} ${s.name}`), ["a.ts:1 getUser", "b.py:1 UserStore"]);
  });
  test("the pattern the local service gets finds the same lines, and special characters are just text", () => {
    const re = new RegExp(DECLARED_PATTERN("user"), "iu");
    assert.ok(re.test("class UserStore:") && re.test("  async def load_user(id):") && re.test("func (s *Server) GetUser() {"));
    assert.ok(!re.test("user = 1"));
    assert.doesNotThrow(() => new RegExp(DECLARED_PATTERN("a(b[*"), "u"));
  });
});

test("from problem to problem, across files and around the end", () => {
  const p = (path: string, line: number, col = 1): Problem => ({ path, line, col, message: "", severity: "error" });
  const list = [p("b", 9), p("b", 2, 5), p("a", 1)]; // b's tab comes first
  const at = (path: string, line: number, col = 1) => ({ path, line, col });
  const where = (x: Problem | null) => x && `${x.path}${x.line}`;
  assert.equal(where(nextProblem(list, at("b", 2, 1), 1)), "b2");
  assert.equal(where(nextProblem(list, at("b", 2, 5), 1)), "b9");
  assert.equal(where(nextProblem(list, at("b", 9), 1)), "a1");
  assert.equal(where(nextProblem(list, at("a", 1), 1)), "b2");
  assert.equal(where(nextProblem(list, at("b", 2, 5), -1)), "a1");
  assert.equal(where(nextProblem(list, at("elsewhere", 1), -1)), "a1");
  assert.equal(nextProblem([], null, 1), null);
});
