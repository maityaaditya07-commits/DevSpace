import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { cleanSettings } from "../lib/code/editor-settings";
import { canFormat, formatText, readConfig } from "../lib/code/format";
import { parseJsonc } from "../lib/code/jsonc";
import { bodyFromVsCode, snippetsFromVsCode } from "../lib/code/snippets";
import { inScope, replacementFor, tidyForSave } from "../lib/code/text";
import { cleanTheme, contrast, COLOR_TOKENS, themeFromVsCode, THEMES } from "../lib/code/themes";

describe("colour themes", () => {
  test("every built-in theme can be read easily", () => {
    for (const { name, colors: c } of THEMES.slice(1)) {
      assert.equal(Object.keys(c).length, COLOR_TOKENS.length, name);
      for (const on of ["bg", "side"] as const) {
        assert.ok(contrast(c.fg!, c[on]!) >= 7, `${name}: text on ${on}`);
        assert.ok(contrast(c.muted!, c[on]!) >= 4.5, `${name}: muted on ${on}`);
        assert.ok(contrast(c.faint!, c[on]!) >= 4.5, `${name}: faint on ${on} ${contrast(c.faint!, c[on]!).toFixed(2)}`);
      }
      for (const k of COLOR_TOKENS.filter((t) => t.startsWith("syn-"))) assert.ok(contrast(c[k]!, c.bg!) >= 4.5, `${name}: ${k} ${contrast(c[k]!, c.bg!).toFixed(2)}`);
    }
  });

  test("a VS Code theme is imported by its colours; what it lacks is worked out", () => {
    const t = themeFromVsCode({
      name: "Night Test",
      colors: { "editor.background": "#101020", "editor.foreground": "#ddddee", "sideBar.background": "#0a0a18ff" },
      tokenColors: [{ scope: ["comment", "keyword.control"], settings: { foreground: "#ff88cc" } }, { scope: "string, constant.numeric", settings: { foreground: "#aaff99" } }, { settings: { foreground: "#fff" } }],
    });
    assert.deepEqual([t.id, t.name, t.dark, t.colors.bg, t.colors.side], ["vs-night-test", "Night Test", true, "#101020", "#0a0a18"]);
    assert.deepEqual([t.colors["syn-kw"], t.colors["syn-str"], t.colors["syn-num"]], ["#ff88cc", "#aaff99", "#aaff99"]);
    assert.equal(Object.keys(t.colors).length, COLOR_TOKENS.length);
    const pale = themeFromVsCode({ colors: { "editor.background": "#ffffff", "editor.foreground": "#bbbbbb" } });
    assert.equal(pale.dark, false);
    assert.ok(contrast(pale.colors.fg!, "#ffffff") >= 7, "unreadable text is corrected");
  });

  test("other files are refused, and nothing but colours gets in", () => {
    assert.throws(() => themeFromVsCode({ a: 1 }), /not a VS Code colour theme/);
    assert.throws(() => themeFromVsCode(null), /not a VS Code/);
    assert.deepEqual(cleanTheme({ id: "x", name: "x", colors: { bg: "url(http://evil)", fg: "#fff", other: "#000" } })?.colors, { fg: "#fff" });
  });
});

describe("files from VS Code", () => {
  test("JSON with comments and trailing commas", () => {
    assert.deepEqual(parseJsonc('\uFEFF{\n // note\n "a": "x // y, }", /* b */ "c": [1, 2, ], // end\n}'), { a: "x // y, }", c: [1, 2] });
    assert.throws(() => parseJsonc("{ a: 1 }"));
  });

  test("snippets", () => {
    assert.equal(bodyFromVsCode("for (const ${1:item} of $2) {\n\t$0\n} // ${3|a,b|} $TM_FILENAME${CURRENT_YEAR:now}"), "for (const ${1:item} of ${2}) {\n\t${99}\n} // ${3:a} now");
    const list = snippetsFromVsCode({ Log: { prefix: ["log", "l"], body: ["console.log($1);", "$0"], scope: "javascript,typescriptreact" } });
    assert.deepEqual(list.map((s) => [s.prefix, s.lang]), [["log", "javascript"], ["log", "tsx"], ["l", "javascript"], ["l", "tsx"]]);
    assert.equal(list[0].body, "console.log(${1});\n${99}");
    assert.throws(() => snippetsFromVsCode({ nothing: 1 }), /No snippets/);
  });
});

describe("saving and searching", () => {
  test("tidying a file on save", () => {
    const on = { trimOnSave: true, finalNewline: true };
    assert.equal(tidyForSave("a  \r\nb\t", "javascript", on), "a\r\nb\r\n");
    assert.equal(tidyForSave("line  \nnext", "markdown", on), "line  \nnext\n");
    assert.equal(tidyForSave("a  ", "javascript", { trimOnSave: false, finalNewline: false }), "a  ");
    assert.equal(tidyForSave("", "javascript", on), "");
    assert.equal(cleanSettings({ formatOnSave: "yes" }).formatOnSave, false);
  });

  test("files to include and exclude", () => {
    assert.equal(inScope("src/a.ts", "", ""), true);
    assert.equal(inScope("src/a.ts", "src", ""), true);
    assert.equal(inScope("source/a.ts", "src", ""), false);
    assert.equal(inScope("src/deep/a.ts", "*.ts", ""), true);
    assert.equal(inScope("src/deep/a.ts", "src/**/*.ts", "**/deep"), false);
    assert.equal(inScope("src/a.ts", "src/**/*.ts", "*.test.ts, dist"), true);
    assert.equal(inScope("src/a.test.ts", "", "*.test.ts, dist"), false);
  });

  test("replacing with parts of the match", () => {
    assert.equal(replacementFor("let a", { text: "let (\\w)", regex: true }, "const $1"), "const a");
    assert.equal(replacementFor("x", { text: "x" }, "$1"), "$1");
  });
});

describe("formatting", () => {
  test("each language, keeping the file's indentation", async () => {
    assert.equal(await formatText("function a(){\n    return {b:1}}", "javascript"), "function a() {\n    return { b: 1 };\n}\n");
    assert.equal(await formatText("const a:number=1", "typescript"), "const a: number = 1;\n");
    assert.equal(await formatText("const a=<b c='1'/>", "tsx"), 'const a = <b c="1" />;\n');
    assert.equal(await formatText("a{color:red;b:c}", "css"), "a {\n  color: red;\n  b: c;\n}\n");
    assert.match(await formatText("<div><p>hi</p><script>let a=1</script></div>", "html"), /let a = 1;/);
    assert.equal(await formatText("*  a\n*  b", "markdown"), "- a\n- b\n");
    assert.equal(await formatText("a:   1", "yaml"), "a: 1\n");
    assert.equal(canFormat("python"), false);
  });
  test("the project's .prettierrc wins; it can't load code", async () => {
    const config = readConfig('{ "semi": false, "singleQuote": true, "plugins": ["./evil.js"], "parser": "x" }');
    assert.deepEqual(config, { semi: false, singleQuote: true });
    assert.equal(await formatText('let a = "b";', "javascript", config), "let a = 'b'\n");
    assert.deepEqual(readConfig("semi: false"), {});
  });
  test("broken code is left alone and explained", async () => {
    await assert.rejects(formatText("let = {", "javascript"), /Can't format: .*\(1:/);
  });
});
