import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, test } from "node:test";
import type { EditorState } from "@codemirror/state";
import { createSink, editorAdapter } from "../lib/code/cm";
import { FORMATTER_PACKS, formatNative, setFormatterSource } from "../lib/code/format";
import { describeLanguage, languageName } from "../lib/code/languages";
import { tidyDocument } from "../lib/code/spacing";
import { detectLanguage } from "../lib/code/text";

setFormatterSource(async (pack) => {
  const dir = `node_modules/@wasm-fmt/${pack}`;
  const file = pack === "clang-format" || pack === "gofmt" || pack === "shfmt" || pack === "dart_fmt" || pack === "zig_fmt" ? `${pack}.wasm` : `${pack}_bg.wasm`;
  return new Uint8Array(await readFile(`${dir}/${file}`));
});

describe("formatters", () => {
  const cases: [string, string, string][] = [
    ["a.py", "def f(a,b):\n  return a+b\n", "def f(a, b):\n  return a + b\n"],
    ["a.go", "package main\nfunc main(){\nx:=1\n_=x\n}\n", "package main\n\nfunc main() {\n\tx := 1\n\t_ = x\n}\n"],
    ["a.c", "int main(){int a=1;return a;}\n", "int main() {\n    int a = 1;\n    return a;\n}\n"],
    ["a.cpp", "#include <b>\n#include <a>\nint main(){if(1){return 0;}}\n", "#include <b>\n#include <a>\nint main() {\n    if (1) {\n        return 0;\n    }\n}\n"],
    ["A.java", "class A{void f(){int a=1;}}\n", "class A {\n    void f() {\n        int a = 1;\n    }\n}\n"],
    ["a.lua", "local x=1\nif x==1 then\nprint(x)\nend\n", "local x = 1\nif x == 1 then\n    print(x)\nend\n"],
    ["a.sh", "if true;then\necho hi\nfi\n", "if true; then\n    echo hi\nfi\n"],
    ["a.dart", "void main(){print('a');}\n", "void main() {\n  print('a');\n}\n"],
    ["a.zig", "pub fn main() void{const a=1;_=a;}\n", "pub fn main() void {\n    const a = 1;\n    _ = a;\n}\n"],
  ];
  test("each language's own", async () => {
    for (const [path, text, want] of cases) {
      const name = languageName(path, detectLanguage(path));
      assert.equal(await formatNative(text, name, path), want, name);
      assert.equal(await formatNative(want, name, path), want, `${name}, twice`);
    }
    assert.match(await formatNative("<?php\nfunction f($a){return $a+1;}\n", "PHP", "a.php"), /function f\(\$a\)\s*\{\n\s+return \$a \+ 1;\n\}/);
    assert.match(await formatNative("select a,b from t where a=1", "SQL", "a.sql"), /select\s+a,\s+b\s+from\s+t\s+where\s+a = 1/i);
    assert.match(await formatNative("class A{void F(){int a=1;}}", "C#", "a.cs"), /class A \{\n {4}void F\(\) \{\n {8}int a = 1;/);
    assert.equal(FORMATTER_PACKS.length, 9);
  });
  test("a mistake is reported, not hidden", async () => {
    await assert.rejects(formatNative("def f(:\n", "Python", "a.py"), /Can't format: /);
    await assert.rejects(formatNative("package main\nfunc {", "Go", "a.go"), /Can't format: /);
  });
  test("the others are tidied by their brackets", async () => {
    const tidy = async (path: string, text: string) => {
      const id = detectLanguage(path);
      await describeLanguage(path, id)?.description.load();
      const once = tidyDocument(editorAdapter(createSink()).create(path, text) as EditorState, languageName(path, id));
      assert.ok(once !== null, path);
      assert.equal(tidyDocument(editorAdapter(createSink()).create(path, once) as EditorState, languageName(path, id)), once, `${path}, twice`);
      return once;
    };
    assert.equal(await tidy("a.rs", "fn main(){\nlet a=1;\n    if a==1{\nprintln!(\"a=b\");\n}\n}\n"), "fn main() {\n  let a = 1;\n  if a == 1{\n    println!(\"a=b\");\n  }\n}\n".replace(/^( +)/gm, (x) => x.repeat(2)));
    assert.match(await tidy("a.kt", "fun main() {\n    val a=1\nif(a==1) {\nprintln(a)\n}\n}\n"), /^fun main\(\) \{\n {4}val a = 1\n {4}if \(a == 1\) \{\n {8}println\(a\)\n {4}\}\n\}\n$/);
    assert.match(await tidy("a.swift", "func f() {\n    let a=1\nprint(a)\n}\n"), /^func f\(\) \{\n {4}let a = 1\n {4}print\(a\)\n\}\n$/);
    assert.equal(tidyDocument(editorAdapter(createSink()).create("a.hs", "main = 1") as EditorState, "Haskell"), null);
  });
});
