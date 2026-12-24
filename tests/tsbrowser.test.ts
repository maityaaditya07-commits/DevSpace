import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import ts from "typescript";
import type { LspCompletions, LspDiagnostic, LspEdit, LspHover, LspLocation } from "../local/lsp.ts";
import { packageName, TsProject } from "../lib/code/ts-project";

const asked: string[] = [];
/** jsDelivr's answers, from the packages installed here. */
const fromDisk = async (url: string): Promise<string> => {
  asked.push(url);
  const resolved = /packages\/npm\/((?:@[^/]+\/)?[^/@]+)\/resolved/.exec(url)?.[1];
  const flat = /packages\/npm\/((?:@[^/]+\/)?[^/@]+)@[^?]+\?structure=flat/.exec(url)?.[1];
  const file = /cdn\.jsdelivr\.net\/npm\/((?:@[^/]+\/)?[^/@]+)@[^/]+(\/.+)$/.exec(url);
  const dir = (p: string) => path.join("node_modules", p);
  if (resolved) return JSON.stringify({ version: (JSON.parse(readFileSync(`${dir(resolved)}/package.json`, "utf8")) as { version: string }).version });
  if (flat) return JSON.stringify({ files: (readdirSync(dir(flat), { recursive: true }) as string[]).filter((f) => !f.includes("node_modules") && statSync(path.join(dir(flat), f)).isFile()).map((f) => ({ name: `/${f}`, size: statSync(path.join(dir(flat), f)).size })) });
  return readFileSync(path.join(dir(file![1]), file![2]), "utf8");
};

describe("TypeScript in the browser", () => {
  const p = new TsProject(ts, fromDisk);
  const complete = async (file: string, text: string) => {
    const pos = text.indexOf("|");
    p.update({ [file]: text.replace("|", "") });
    const before = text.slice(0, pos).split("\n");
    return new Set(((await p.ask({ op: "complete", path: file, line: before.length, col: before.at(-1)!.length + 1 })) as LspCompletions).options.map((o) => o.label));
  };
  test("every built-in is known: language, page and Node", async () => {
    assert.ok((await complete("a.js", "\"a\".|")).has("toUpperCase"));
    assert.ok((await complete("a.js", "[1].fl|")).has("flatMap"));
    assert.ok((await complete("a.ts", "document.query|")).has("querySelector"));
    await complete("b.ts", "import fs from 'node:fs';\nfs.|");
    await p.loadPackages();
    assert.ok((await complete("b.ts", "import fs from 'node:fs';\nfs.|")).has("readFileSync"));
  });
  test("npm packages bring their types, their own or from @types", async () => {
    p.update({ "c.tsx": "import { useState } from 'react';\nexport const A = () => { const [n] = useState(1); return <b>{n.toFixed()}</b>; };\n" });
    await p.loadPackages();
    assert.ok((await complete("d.tsx", "import * as R from 'react';\nR.|")).has("useEffect"));
    assert.deepEqual(await p.ask({ op: "diagnostics", path: "c.tsx" }), []);
    assert.ok(asked.some((u) => u.includes("@types/react")));
  });
  test("real mistakes are found; a package without types is not one", async () => {
    p.update({ "e.ts": "import x from 'not-a-real-package-here';\nconst n: number = 'a';\nx(n);\n" });
    const found = (await p.ask({ op: "diagnostics", path: "e.ts" })) as LspDiagnostic[];
    assert.deepEqual(found.map((d) => d.line), [2]);
  });
  test("hover, definition and rename across files", async () => {
    p.update({ "m.ts": "/** Adds. */\nexport const add = (a: number, b: number) => a + b;\n", "n.ts": "import { add } from './m';\nadd(1, 2);\n" });
    assert.match(((await p.ask({ op: "hover", path: "n.ts", line: 2, col: 2 })) as LspHover).docs, /Adds/);
    assert.equal(((await p.ask({ op: "definition", path: "n.ts", line: 2, col: 2, kind: "definition" })) as LspLocation[])[0].path, "m.ts");
    assert.deepEqual([...new Set(((await p.ask({ op: "rename", path: "n.ts", line: 2, col: 2, newName: "sum" })) as LspEdit[]).map((e) => e.path))].sort(), ["m.ts", "n.ts"]);
    p.update({ "m.ts": null });
    assert.deepEqual(await p.ask({ op: "definition", path: "n.ts", line: 2, col: 2, kind: "definition" }), [{ path: "n.ts", line: 1, col: 10, text: "import { add } from './m';" }]);
  });
  test("package names", () => {
    assert.deepEqual(["lodash/fp", "@a/b/c", "./x", "https://x.y/z", "react"].map(packageName), ["lodash", "@a/b", null, null, "react"]);
  });
});
