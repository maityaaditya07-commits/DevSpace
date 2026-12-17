import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import { MD_PLUGINS, MD_REHYPE, prepareMath } from "../lib/markdown";
import { extract, extractKind } from "../lib/extract";
import { readFiles, readFolder } from "../lib/attach";
import { LIMITS } from "../lib/guard";

const render = (t: string) => renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: MD_PLUGINS, rehypePlugins: MD_REHYPE }, prepareMath(t)));

test("math in $…$, $$…$$, \\(…\\) and \\[…\\] is typeset", () => {
  for (const t of ["The PMF is $P(X=k) = \\binom{n}{k} p^k (1-p)^{n-k}$.", "$$\\sum_{i=1}^n i$$", "inline \\(x^2\\) here", "\\[E = mc^2\\]"]) {
    assert.match(render(t), /class="katex/, t);
  }
});

test("dollar amounts stay text, code stays code", () => {
  assert.doesNotMatch(render("It costs $5 and $10 a month."), /katex/);
  assert.match(render("It costs $5 and $10 a month."), /\$5 and \$10/);
  assert.doesNotMatch(render("Run `echo $HOME $PATH` now"), /katex/);
  assert.doesNotMatch(render("```sh\necho $a $b\n```"), /katex/);
  assert.match(render("Probability of exactly $k$ successes"), /katex/);
});

test("math rendering keeps raw HTML escaped", () => {
  assert.doesNotMatch(render("$x$ <img src=x onerror=alert(1)>"), /<img/);
});

test("which uploads the server reads", () => {
  assert.equal(extractKind("application/pdf"), "pdf");
  assert.equal(extractKind("video/mp4"), "video");
  assert.equal(extractKind("audio/mpeg"), "audio");
  assert.equal(extractKind("application/zip"), null);
  assert.ok(LIMITS.extract.length > 0);
});

test("a PDF is read by Gemini and its text returned; no key is reported, not invented", async () => {
  let asked = "";
  const fetcher = (async (url: string, init: RequestInit) => {
    asked = String(url);
    assert.match(String(init.body), /application\/pdf/);
    return Response.json({ candidates: [{ content: { parts: [{ text: "# Title\nBody" }] } }] });
  }) as unknown as typeof fetch;
  const r = await extract(new Uint8Array([37, 80, 68, 70]), "application/pdf", { fetcher, e: { GEMINI_API_KEY: "k" } });
  assert.equal(r.text, "# Title\nBody");
  assert.match(asked, /flash-lite:generateContent$/);
  await assert.rejects(extract(new Uint8Array([1]), "application/pdf", { fetcher, e: {} }), /GEMINI_API_KEY/);
  await assert.rejects(extract(new Uint8Array(4_000_001), "video/mp4", { fetcher, e: { GEMINI_API_KEY: "k" } }), /4 MB/);
});

test("Office files and unknown types are refused with a reason", async () => {
  const { ok, rejected } = await readFiles([new File(["x"], "a.docx"), new File(["x"], "b.bin", { type: "application/octet-stream" }), new File(["hi"], "c.md")], 0);
  assert.equal(ok.length, 1);
  assert.match(rejected[0], /PDF/);
  assert.match(rejected[1], /can't be read/);
});

test("a folder becomes one attachment of its text files, skipping dependencies and binaries", async () => {
  const f = (path: string, body: string, type = "") => Object.assign(new File([body], path.split("/").pop()!, { type }), { webkitRelativePath: path });
  const { attachment, skipped } = await readFolder([f("app/src/a.ts", "export const a = 1"), f("app/node_modules/x/i.js", "x"), f("app/logo.png", "png", "image/png"), f("app/README.md", "# App")]);
  assert.equal(attachment?.name, "app/");
  assert.match(attachment!.text!, /--- app\/src\/a.ts ---\nexport const a = 1/);
  assert.match(attachment!.text!, /README/);
  assert.doesNotMatch(attachment!.text!, /node_modules/);
  assert.equal(skipped, 2);
});

test("display formulas render however a model lays out their $$ fences", () => {
  const display = (t: string) => (render(t).match(/katex-display/g) ?? []).length;
  const broken = (t: string) => /katex-error/.test(render(t));
  const multiLine = "Recurrence:\n\n$$T(n) = cn + \\frac{1}{n}\\sum_{k=0}^{n-1}(T(k)+T(n-1-k))\n      = cn + \\frac{2}{n}\\sum_{k=0}^{n-1}T(k)$$\n\nwith $T(0)=T(1)=\\Theta(1)$.";
  assert.equal(broken(multiLine), false, "a formula spanning lines from $$x to y$$");
  assert.equal(display(multiLine), 1);
  assert.match(render(multiLine), /with/, "the text after it is kept, not swallowed");
  assert.equal(display("Text\n\n$$\\sum_{i=1}^n i = \\frac{n(n+1)}{2}$$\n\nafter"), 1, "$$x$$ alone on a line is a centred formula");
  assert.equal(display("Recurrence:\n$$T(n) = 2T(n/2) + n$$\nso it is fast."), 1, "no blank lines around it");
  assert.equal(display("Then\n\\[\na^2 + b^2 = c^2\n\\]\nholds."), 1, "\\[ \\] form");
  assert.equal(display("Text\n\n$$\n\\sum_{i=1}^n i\n$$\n\nafter"), 1, "already fenced");
  assert.equal(broken("So we get $$x^2 + 1$$ as the result."), false, "inside a sentence");
});
