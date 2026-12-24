import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { CompletionContext } from "@codemirror/autocomplete";
import type { EditorState } from "@codemirror/state";
import { createSink, editorAdapter, findProblems } from "../lib/code/cm";
import { expandAbbreviation } from "../lib/code/emmet";
import { detectLanguage } from "../lib/code/text";
import { emmetCompletions, webCompletions } from "../lib/code/web-editor";
import { webComplete, webHover, webLanguage, webProblems } from "../lib/code/weblang";

globalThis.fetch = (async () => { throw new Error("offline"); }) as typeof fetch; // everything here must work without a network

const at = (marked: string) => ({ text: marked.replace("|", ""), pos: marked.indexOf("|") });
const labels = async (path: string, marked: string) => {
  const { text, pos } = at(marked);
  return (await webComplete(path, webLanguage(path, detectLanguage(path))!, text, pos)).map((o) => o.label);
};

describe("HTML, CSS and JSON", () => {
  test("which files", () => {
    const of = (p: string) => webLanguage(p, detectLanguage(p));
    assert.deepEqual(["a.html", "a.css", "a.scss", "a.less", "a.sass", "a.json", "tsconfig.build.json", ".vscode/launch.json", "a.json5", "a.ts", "a.md"].map(of), ["html", "css", "scss", "less", null, "json", "jsonc", "jsonc", null, null, null]);
  });

  test("problems: wrong JSON and CSS, comments only where they are allowed, Tailwind left alone", async () => {
    const bad = await webProblems("a.json", "json", '{\n  "a": 1,\n}');
    assert.equal(bad.length, 1);
    assert.equal(bad[0].severity, "error");
    assert.equal((await webProblems("a.json", "json", '{ "a": 1, "a": 2 }')).length, 2, "the same key twice");
    assert.equal((await webProblems("a.json", "json", "// x\n{}")).length, 1);
    assert.deepEqual(await webProblems("tsconfig.json", "jsonc", '{ /* x */ "a": 1, }'), []);
    assert.deepEqual(await webProblems("empty.json", "json", ""), []);
    assert.deepEqual((await webProblems("a.css", "css", "a { colr: red }")).map((d) => [d.severity, d.from]), [["warning", 4]]);
    assert.ok((await webProblems("a.css", "css", "a { color: red")).some((d) => d.severity === "error"));
    assert.deepEqual(await webProblems("a.css", "css", '@import "tailwindcss";\n@theme { --x: 1; }\n@utility b { color: red; }\n.a { @apply b; }'), []);
    assert.deepEqual(await webProblems("a.scss", "scss", "$c: red;\n.a { &:hover { color: $c; } }"), []);
  });

  test("suggestions", async () => {
    assert.ok((await labels("a.css", "a { disp| }")).includes("display"));
    assert.ok((await labels("a.css", "a { display: | }")).includes("flex"));
    assert.ok((await labels("a.html", "<inp|")).includes("input"));
    assert.ok((await labels("a.html", "<input t|>")).includes("type"));
    assert.ok((await labels("a.html", '<input type="|">')).includes("checkbox"));
    assert.deepEqual(await labels("a.json", '[{ "name": 1 }, { "| }]'), ["name"]);
  });

  test("hover boxes explain a property and a tag", async () => {
    assert.match((await webHover("a.css", "css", "a { display: flex }", 6))!.text, /display/i);
    assert.match((await webHover("a.html", "html", "<nav></nav>", 2))!.text, /navigation/i);
    assert.equal(await webHover("a.html", "html", "text", 2), null);
  });

  test("in the editor: the word being typed is replaced and problems arrive", async () => {
    const state = editorAdapter(createSink()).create("a.css", "a {\n  disp\n}") as EditorState;
    const got = await webCompletions("a.css", "css")(new CompletionContext(state, 10, false));
    assert.equal(got?.from, 6);
    assert.ok(got?.options.some((o) => o.label === "display"));
    assert.equal(await webCompletions("a.html", "html")(new CompletionContext(editorAdapter(createSink()).create("a.html", "just words") as EditorState, 10, false)), null);
    // JSON labels have no quotes: the list must match what is typed after the quote, which stays part of the change.
    const obj = '[{ "module": 1 }, { "mod }]';
    const json = await webCompletions("a.json", "json")(new CompletionContext(editorAdapter(createSink()).create("a.json", obj) as EditorState, obj.indexOf("mod }") + 3, false));
    assert.deepEqual([json?.from, json?.options.map((o) => o.label)], [obj.indexOf("mod }"), ["module"]]);
    assert.equal((await findProblems(editorAdapter(createSink()).create("a.json", '{"a": 1,}') as EditorState, "a.json")).length, 1);
  });
});

describe("Emmet", () => {
  const expand = async (line: string, lang: Parameters<typeof expandAbbreviation>[2] = "html") => (await expandAbbreviation(line, 0, lang))?.insert ?? null;
  test("markup, styles and JSX", async () => {
    assert.equal(await expand("  ul>li.item*2"), '<ul>\n\t<li class="item">${1}</li>\n\t<li class="item">${2}</li>\n</ul>');
    assert.match((await expand("!"))!, /<!DOCTYPE html>/i);
    assert.equal(await expand("m10", "css"), "margin: 10px;");
    assert.equal(await expand("  color: red; p5", "css"), "padding: 5px;");
    assert.equal(await expand("div.card", "tsx"), '<div className="card">${1}</div>');
  });
  test("ordinary words and unfinished ones are left alone", async () => {
    assert.deepEqual(await Promise.all([expand("hello"), expand("ul>"), expand("total.length", "typescript"), expand("div", "tsx"), expand("color: m10", "css")]), [null, null, null, null, null]);
  });
  test("only where markup can be", async () => {
    const ask = async (path: string, marked: string) => {
      const { text, pos } = at(marked);
      const lang = detectLanguage(path);
      return !!(await emmetCompletions(lang)!(new CompletionContext(editorAdapter(createSink()).create(path, text) as EditorState, pos, false)));
    };
    assert.equal(await ask("a.html", "<body>\nul>li|\n</body>"), true);
    assert.equal(await ask("a.html", "<p class=a.b|"), false);
    assert.equal(await ask("a.html", "<script>\na.b|\n</script>"), false);
    assert.equal(await ask("a.css", "a { m10| }"), true);
    assert.equal(await ask("a.css", "m10|"), false);
    assert.equal(await ask("a.tsx", "const x = <p>div.card|</p>;"), true);
    assert.equal(await ask("a.tsx", "const x = div.card|;"), false);
    assert.equal(emmetCompletions("python"), null);
  });
});
