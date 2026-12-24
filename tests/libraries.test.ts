import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, test } from "node:test";
import { CompletionContext } from "@codemirror/autocomplete";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { createSink, editorAdapter } from "../lib/code/cm";
import { describeLanguage, languageName } from "../lib/code/languages";
import { hasLibrary, importEdit, librarySuggestions, loadLibrary, setLibrarySource, typeOf, type Library } from "../lib/code/libraries";
import { spaceLine, spaceLineAt } from "../lib/code/spacing";
import { detectLanguage } from "../lib/code/text";

const read = async (file: string) => JSON.parse(await readFile(`public/libs/${file}.json`, "utf8")) as Library;
setLibrarySource(read);

/** Suggestions at the | in the text. */
async function at(language: string, marked: string, packages: Library | null = null) {
  const pos = marked.indexOf("|");
  const state = EditorState.create({ doc: marked.replace("|", "") });
  const lib = await loadLibrary(language);
  assert.ok(lib, language);
  return librarySuggestions(new CompletionContext(state, pos, false), language, lib, packages);
}
const labels = async (language: string, marked: string, packages: Library | null = null) => new Set((await at(language, marked, packages))?.options.map((o) => o.label));
const has = async (language: string, marked: string, ...names: string[]) => {
  const got = await labels(language, marked);
  assert.deepEqual(names.filter((n) => !got.has(n)), [], `${language}: ${marked} (${got.size} offered)`);
};

describe("built-in libraries", () => {
  test("every list loads and is well formed", async () => {
    for (const l of ["Python", "Java", "Kotlin", "Scala", "C#", "C", "C++", "Go", "Rust", "Dart", "Swift", "Ruby", "Perl", "Julia", "Haskell", "Nim", "R", "Lua", "PHP", "OCaml", "Elixir", "Shell Script"]) {
      assert.ok(hasLibrary(l), l);
      const lib = await loadLibrary(l);
      assert.ok(lib, l);
      const lists = [lib.names ?? "", ...[lib.modules, lib.types, lib.statics].flatMap((x) => Object.values(x ?? {}))];
      const bad = lists.flatMap((x) => x.split(" ")).filter((n) => n && !/^[@\p{L}_][\p{L}\p{M}\w.:%']*[!?]?[(#]?$/u.test(n) && !/^[\w.\\-]+#?$/.test(n));
      assert.deepEqual(bad.slice(0, 10), [], l);
    }
  });
  test("what is inside a module", async () => {
    await has("Python", "import math\nmath.|", "sqrt", "pi", "factorial");
    await has("Python", "import datetime as dt\ndt.|", "datetime", "timedelta");
    await has("Python", "from collections import Co|", "Counter", "deque");
    await has("Go", "package main\nfunc main() { strings.|", "Split", "ToUpper", "Builder");
    await has("Java", "Math.|", "abs", "PI", "max");
    await has("C#", "Console.|", "WriteLine", "ReadLine");
    await has("Lua", "string.|", "format", "gsub");
    await has("Rust", "let m = HashMap::|", "new", "with_capacity");
    await has("Elixir", "Enum.|", "map", "reduce");
    await has("OCaml", "List.|", "map", "fold_left");
    await has("Kotlin", "import kotlin.math.|", "kotlin.math.sqrt");
    await has("Swift", "Int.|", "random");
  });
  test("module names while importing", async () => {
    await has("Python", "import ma|", "math");
    await has("Java", "import java.util.Sc|", "java.util.Scanner");
    await has("C++", "#include <vec|", "vector");
    await has("Go", "import \"net/|", "net/http");
    await has("Dart", "import 'dart:|", "dart:math");
    await has("Ruby", "require 'js|", "json");
    await has("Haskell", "import Data.|", "Data.List", "Data.Map");
  });
  test("methods of a variable, from how it was made", async () => {
    await has("Python", "s = \"a\"\ns.|", "upper", "split");
    await has("Python", "with open('a') as f:\n    f.|", "read", "readlines");
    await has("Python", "def go(items: list):\n    items.|", "append");
    await has("Java", "Scanner in = new Scanner(System.in);\nin.|", "nextInt", "nextLine");
    await has("Java", "List<String> a = new ArrayList<>();\na.|", "add", "size", "stream");
    await has("C++", "std::vector<int> v;\nv.|", "push_back", "size");
    await has("C#", "var names = new List<string>();\nnames.|", "Add", "Where");
    await has("Go", "var b strings.Builder\nb.|", "WriteString");
    await has("Rust", "let mut v = Vec::new();\nv.|", "push", "len", "iter");
    await has("Kotlin", "val s = \"a\"\ns.|", "uppercase", "split");
    await has("Swift", "let s = \"a\"\ns.|", "uppercased", "count");
    await has("Dart", "final list = [1, 2];\nlist.|", "add", "length", "map");
    await has("Ruby", "a = [1]\na.|", "each", "map", "push");
    const lib = (await loadLibrary("Python"))!;
    assert.equal(typeOf("x", "x = 1\n", "Python", lib), null);
    assert.equal(typeOf("x", "x = {}\nx = 'a'", "Python", lib), "str"); // the latest one counts
  });
  test("popular Python packages", async () => {
    const packs = await read("python-packages");
    assert.ok((await labels("Python", "import numpy as np\nnp.|", packs)).has("array"));
    assert.ok((await labels("Python", "import matplotlib.pyplot as plt\nplt.|", packs)).has("plot"));
    assert.ok((await labels("Python", "import pandas as pd\ndf = pd.read_csv('a')\ndf.|", packs)).has("groupby"));
  });
  test("a plain name comes with its module", async () => {
    const pick = async (language: string, marked: string, label: string) => (await at(language, marked))?.options.find((o) => o.label === label)?.detail;
    assert.equal(await pick("Python", "Coun|", "Counter"), "collections");
    assert.equal(await pick("Java", "Arr|", "ArrayList"), "java.util");
    assert.equal(await pick("C", "pri|", "printf"), "stdio.h");
    assert.equal(await pick("Rust", "Hash|", "HashMap"), "std::collections");
  });
  test("using a module that isn't imported yet brings its import", async () => {
    const apply = async (text: string) => typeof (await at("Python", text))?.options.find((o) => o.label === "sqrt")?.apply;
    assert.equal(await apply("math.sq|"), "function");
    assert.equal(await apply("import math\nmath.sq|"), "undefined");
  });
  test("nothing is offered where nothing is known", async () => {
    assert.equal(await at("Python", "x = 5\nx.|"), null);
    assert.equal(await at("Java", "foo.|"), null);
    assert.equal(await at("Python", "a|"), null);
  });
});

describe("imports are added by themselves", () => {
  const add = (language: string, text: string, module: string, name: string) => {
    const e = importEdit(text, language, module, name);
    return e ? text.slice(0, e.at) + e.insert + text.slice(e.at) : text;
  };
  test("in the right place, once", () => {
    assert.equal(add("Python", "print(1)", "math", ""), "import math\n\nprint(1)");
    assert.equal(add("Python", "import os\nx = 1", "math", "sqrt"), "import os\nfrom math import sqrt\nx = 1");
    assert.equal(add("Python", "from math import pi\n", "math", "sqrt"), "from math import pi, sqrt\n");
    assert.equal(add("Python", "from math import pi, sqrt\n", "math", "sqrt"), "from math import pi, sqrt\n");
    assert.equal(add("Python", "\"\"\"About.\"\"\"\nx = 1", "json", ""), "\"\"\"About.\"\"\"\n\nimport json\n\nx = 1");
    assert.equal(add("Java", "package a;\n\nclass A {}", "java.util", "List"), "package a;\n\nimport java.util.List;\n\nclass A {}");
    assert.equal(add("Java", "import java.util.*;\nclass A {}", "java.util", "List"), "import java.util.*;\nclass A {}");
    assert.equal(add("C", "int main() {}", "stdio.h", "printf"), "#include <stdio.h>\n\nint main() {}");
    assert.equal(add("C++", "#include <vector>\nint x;", "string", "string"), "#include <vector>\n#include <string>\nint x;");
    assert.equal(add("C++", "#include <bits/stdc++.h>\n", "map", "map"), "#include <bits/stdc++.h>\n");
    assert.equal(add("Go", "package main\n\nimport (\n\t\"os\"\n)\n", "fmt", ""), "package main\n\nimport (\n\t\"fmt\"\n\t\"os\"\n)\n");
    assert.equal(add("Go", "package main\n\nfunc main() {}", "fmt", ""), "package main\n\nimport \"fmt\"\n\nfunc main() {}");
    assert.equal(add("Rust", "fn main() {}", "std::collections", "HashMap"), "use std::collections::HashMap;\n\nfn main() {}");
    assert.equal(add("Rust", "use std::collections::{HashMap, HashSet};\n", "std::collections", "HashMap"), "use std::collections::{HashMap, HashSet};\n");
    assert.equal(add("C#", "using System;\nclass A {}", "System.Linq", "Enumerable"), "using System;\nusing System.Linq;\nclass A {}");
    assert.equal(add("C#", "using System.Linq;\nclass A {}", "System", "Console"), "using System.Linq;\nusing System;\nclass A {}");
    assert.equal(add("PHP", "<?php\n", "x", "y"), "<?php\n");
  });
});

describe("auto spacing", () => {
  test("spaces go where people put them", () => {
    const cases: [string, string, string][] = [
      ["JavaScript", "const a=b+c*2;", "const a = b + c * 2;"],
      ["JavaScript", "if(a===b&&c!==d){", "if (a === b && c !== d) {"],
      ["JavaScript", "for(let i=0;i<n;i++){", "for (let i = 0; i<n; i++) {"],
      ["JavaScript", "}else{", "} else {"],
      ["JavaScript", "const f=(a,b)=>a+b", "const f = (a, b) => a + b"],
      ["JavaScript", "x+=1e-5", "x += 1e-5"],
      ["JavaScript", "return -1", "return -1"],
      ["Python", "    x=a+b", "    x = a + b"],
      ["Python", "if a==b:", "if a == b:"],
      ["Python", "print(a,b)", "print(a, b)"],
      ["C++", "vector<int*> v=f(&a,*b);", "vector<int*> v = f(&a, *b);"],
      ["C++", "auto f=[=](int&& a){", "auto f = [=](int&& a) {"],
      ["C++", "bool operator==(const A& a)", "bool operator==(const A& a)"],
      ["C", "p->next=q;", "p->next = q;"],
      ["C", "#include <stdio.h>", "#include <stdio.h>"],
      ["Rust", "for i in 0..=n{", "for i in 0..=n{"],
      ["Rust", "let x=5;", "let x = 5;"],
      ["Go", "x:=a+b", "x := a + b"],
      ["Go", "ch<-v", "ch <- v"],
      ["Java", "int x=5;", "int x = 5;"],
      ["R", "x<-c(1,2)", "x <- c(1, 2)"],
      ["Lua", "local x=1", "local x = 1"],
      ["Shell Script", "a=b", "a=b"],
    ];
    for (const [language, line, want] of cases) {
      assert.equal(spaceLine(line, language), want, language);
      assert.equal(spaceLine(want, language), want, `${language}, twice`);
    }
  });
  const open = async (path: string, text: string) => {
    const id = detectLanguage(path);
    await describeLanguage(path, id)?.description.load();
    const s = editorAdapter(createSink()).create(path, text) as EditorState;
    ensureSyntaxTree(s, text.length, 2000);
    return s;
  };
  test("strings, comments, markup and named arguments stay", async () => {
    const cases: [string, string, string][] = [
      ["a.py", "f(a,key=1)", "f(a, key=1)"],
      ["a.py", "x='a=b,c'", "x = 'a=b,c'"],
      ["a.py", "def f(a=1,*args,**kw):", "def f(a=1, *args, **kw):"],
      ["a.js", "s='a,b'+`x=${a}`//a=b", "s = 'a,b' + `x=${a}`//a=b"],
      ["a.tsx", "const a=<b id=\"x\" c={1}>a,b</b>", "const a = <b id=\"x\" c={1}>a,b</b>"],
      ["a.js", "const r=/a=b,c/", "const r = /a=b,c/"],
      ["a.java", "String s=\"a=b,c\";//x=1", "String s = \"a=b,c\"; //x=1"],
      ["a.rb", "x='a,b' # a=b", "x = 'a,b' # a=b"],
    ];
    for (const [path, text, want] of cases) {
      const s = await open(path, text);
      assert.equal(spaceLineAt(s, text.length, languageName(path, detectLanguage(path)))?.insert ?? text, want, path);
    }
  });
});
