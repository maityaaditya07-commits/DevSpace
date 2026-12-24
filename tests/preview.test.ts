import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { fileBadge, HAS_PREVIEW, MEDIA, mediaType } from "../lib/code/file-icons";
import type { RootConfig } from "../local/config";
import { media } from "../local/fs";
import { FsError } from "../local/paths";

test("badges by name first, then by ending", () => {
  assert.deepEqual(["src/a.ts", "a.test.ts", "package.json", "x.json", "README.md", ".gitignore", "photo.PNG", "what"].map((p) => fileBadge(p).text), ["TS", "✓", "{}", "{}", "i", "G", "▣", "·"]);
  assert.notEqual(fileBadge("package.json").tone, fileBadge("x.json").tone);
  assert.equal(mediaType("a/b.JPG"), "image/jpeg");
  assert.equal(mediaType("a.html"), null);
  assert.ok(HAS_PREVIEW.test("docs/a.md") && HAS_PREVIEW.test("i.svg") && !HAS_PREVIEW.test("a.ts"));
});

test("only pictures, sounds and videos inside the folder are handed out", async () => {
  const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), "devspace-media-")));
  const out = path.join(dir, "secret.png");
  const top = path.join(dir, "app");
  mkdirSync(top);
  writeFileSync(out, "x");
  writeFileSync(path.join(top, "a.png"), Buffer.from([137, 80, 78, 71]));
  writeFileSync(path.join(top, ".env"), "KEY=1");
  mkdirSync(path.join(top, "dir.png"));
  symlinkSync(out, path.join(top, "link.png"));
  const root = { id: "r", path: top, name: "app", ignore: [], deny: [] } as unknown as RootConfig;
  const got = await media(root, "a.png", MEDIA);
  assert.deepEqual([got.type, [...got.bytes]], ["image/png", [137, 80, 78, 71]]);
  const refused = (p: string, code?: string) => assert.rejects(media(root, p, MEDIA), (e) => e instanceof FsError && (!code || e.code === code));
  await refused(".env", "not_media");
  await refused("gone.png", "not_found");
  await refused("dir.png", "is_dir");
  await refused("../secret.png");
  await refused("link.png");
});

test("a Markdown preview never carries scripts or odd links", async () => {
  const { default: ReactMarkdown } = await import("react-markdown");
  const html = renderToStaticMarkup(createElement(ReactMarkdown, null, '# Hi\n<script>alert(1)</script>\n<img src=x onerror=alert(1)>\n[a](javascript:alert(1))'));
  assert.match(html, /<h1>Hi<\/h1>/);
  assert.doesNotMatch(html, /<script|<img|href="javascript/);
});
