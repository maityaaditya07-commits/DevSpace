import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { CompletionContext, type CompletionSource } from "@codemirror/autocomplete";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { createSink, editorAdapter } from "../lib/code/cm";
import { describeLanguage, languageLoaded, languageName } from "../lib/code/languages";
import { fileSymbols } from "../lib/code/symbols";
import { detectLanguage } from "../lib/code/text";

const open = async (path: string, text: string) => {
  const id = detectLanguage(path, text.split("\n")[0]);
  await describeLanguage(path, id)?.description.load();
  return editorAdapter(createSink()).create(path, text) as EditorState;
};

describe("languages", () => {
  test("every common file type has a name and syntax", () => {
    const files = ["a.c", "a.cpp", "a.java", "a.cs", "a.go", "a.rs", "a.kt", "a.swift", "a.dart", "a.php", "a.rb", "a.lua", "a.r", "a.pl", "a.scala", "a.hs", "a.ex", "a.jl", "a.sql", "a.sh", "a.ps1", "a.bat", "a.yaml", "a.toml", "a.ini", "Dockerfile", "a.zig", "a.nim", "a.sol", "a.tf", "a.asm", "a.ino", "a.graphql", ".gitignore", "a.clj", "a.fs", "a.groovy", "a.proto", "a.tex", "CMakeLists.txt"];
    const missing = files.filter((f) => !describeLanguage(f, detectLanguage(f)));
    assert.deepEqual(missing, []);
    assert.deepEqual(["a.cs", "a.php", "a.ex", "a.ts", "a.txt", "a.cpp"].map((f) => languageName(f, detectLanguage(f))), ["C#", "PHP", "Elixir", "TypeScript", "Plain Text", "C++"]);
  });
  test("they load and really parse", async () => {
    for (const [path, text] of [["a.php", "<?php function f() { return 1; }"], ["a.rb", "def f\n 1\nend"], ["a.kt", "fun main() { println(1) }"], ["a.sql", "select 1 from t"], ["a.swift", "let a = 1"], ["a.cs", "class A { }"]]) {
      const s = await open(path, text);
      assert.ok(languageLoaded(s), path);
      assert.ok(ensureSyntaxTree(s, text.length, 1000)!.length > 0, path);
    }
  });
  test("outline names in C, C++, Java, Go and Rust", async () => {
    const list = async (path: string, text: string) => fileSymbols(await open(path, text)).map((x) => x.name);
    assert.deepEqual(await list("a.c", "int *add(int a) { return 0; }\nint main(void) { return 0; }"), ["add", "main"]);
    assert.deepEqual(await list("a.cpp", "class Box { };\nint main() { return 0; }"), ["Box", "main"]);
    assert.deepEqual(await list("a.java", "class A { void run() {} }"), ["A", "run"]);
    assert.deepEqual(await list("a.go", "package main\nfunc Go() {}\nfunc (s *S) Run() {}"), ["Go", "Run"]);
    assert.deepEqual(await list("a.rs", "struct P { x: i32 }\nfn go() -> i32 { 1 }"), ["P", "go"]);
  });
  test("words are offered while typing, from sources that last", async () => {
    const s = await open("a.java", "int counter = 1;\npub");
    const sources = () => s.languageDataAt<CompletionSource>("autocomplete", s.doc.length).filter((x) => typeof x === "function");
    assert.ok(sources().every((x, i) => x === sources()[i]));
    const got = await Promise.all(sources().map((x) => x(new CompletionContext(s, s.doc.length, false))));
    assert.ok(got.some((r) => r?.options.some((o) => o.label === "public")));
  });
});
