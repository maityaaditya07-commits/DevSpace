import { SHIM } from "./files";
import { readUser, useUserJson, writeUser } from "./store";

export type ArtifactType = "html" | "react" | "svg" | "markdown" | "code";
export type Artifact = { id: string; title: string; type: ArtifactType; language?: string; content: string; updated: number };
export type Segment =
  | { kind: "text"; text: string }
  | { kind: "artifact"; key: string; type: ArtifactType; title: string; language?: string; content: string; done: boolean };

const NONE: Artifact[] = [];
export const useArtifacts = () => useUserJson<Artifact[]>("artifacts", NONE);

export function saveArtifact(a: Artifact) {
  writeUser("artifacts", [{ ...a, updated: Date.now() }, ...readUser<Artifact[]>("artifacts", NONE).filter((x) => x.id !== a.id)]);
}
export function deleteArtifact(id: string) {
  writeUser("artifacts", readUser<Artifact[]>("artifacts", NONE).filter((a) => a.id !== id));
}

export const ARTIFACT_PROMPT = `When the user asks for something substantial and self-contained (a web page, app, game, chart, diagram, document or a complete code file), put it in an artifact instead of a code block:
<artifact type="html" title="Short title">
...complete contents...
</artifact>
Types: html (one file with inline CSS and JS), react (one component named App, using React 18 globals and hooks, no imports), svg, markdown, code (add language="python" etc).
Never wrap artifact contents in markdown fences. Write a sentence or two outside the artifact. For short snippets and ordinary answers, do not use artifacts.`;

const TYPES = ["html", "react", "svg", "markdown", "code"];

/** Splits a reply into text and artifact segments. Safe on half-streamed replies. */
export function parseArtifacts(text: string): Segment[] {
  const open = /<artifact\s+([^>]*)>/g;
  const out: Segment[] = [];
  let pos = 0;
  let n = 0;
  for (let m = open.exec(text); m; m = open.exec(text)) {
    if (m.index > pos) out.push({ kind: "text", text: text.slice(pos, m.index) });
    const attr = (name: string) => new RegExp(`${name}=["']([^"']*)["']`).exec(m[1])?.[1];
    const end = text.indexOf("</artifact>", open.lastIndex);
    let body = text.slice(open.lastIndex, end === -1 ? undefined : end);
    if (end === -1) body = body.replace(/<\/?(?:a(?:r(?:t(?:i(?:f(?:a(?:c(?:t)?)?)?)?)?)?)?)?$/, "");
    body = body.replace(/^\r?\n/, "");
    const fenced = /^```[\w-]*\r?\n([\s\S]*?)\r?\n?```\s*$/.exec(body);
    if (fenced) body = fenced[1];
    const type = (TYPES.includes(attr("type") ?? "") ? attr("type") : "code") as ArtifactType;
    out.push({ kind: "artifact", key: String(n++), type, title: attr("title") || "Untitled", language: attr("language"), content: body.replace(/\r?\n$/, ""), done: end !== -1 });
    pos = end === -1 ? text.length : end + "</artifact>".length;
    open.lastIndex = pos;
  }
  if (pos < text.length) out.push({ kind: "text", text: text.slice(pos) });
  return out;
}

const REACT = "https://cdn.jsdelivr.net/npm/react@18.3.1/umd/react.development.js";
const REACT_DOM = "https://cdn.jsdelivr.net/npm/react-dom@18.3.1/umd/react-dom.development.js";
const BABEL = "https://cdn.jsdelivr.net/npm/@babel/standalone@7.24.7/babel.min.js";

/** A full HTML document for previewing an artifact inside a sandboxed iframe. Null for types without a live preview. */
export function artifactDocument(a: Pick<Artifact, "type" | "content">): string | null {
  if (a.type === "html") return SHIM + a.content;
  if (a.type === "svg") return `${SHIM}<body style="margin:0;display:grid;place-items:center;min-height:100vh;background:#fff">${a.content}</body>`;
  if (a.type === "react") {
    return (
      `${SHIM}<div id="root"></div><script src="${REACT}"></script><script src="${REACT_DOM}"></script><script src="${BABEL}"></script>` +
      `<script type="text/babel" data-presets="react">const {useState,useEffect,useRef,useMemo,useCallback,useReducer,useContext,createContext,Fragment}=React;\n` +
      `${a.content.replace(/<\/script/gi, "<\\/script")}\nReactDOM.createRoot(document.getElementById("root")).render(<App />);</script>`
    );
  }
  return null;
}

const EXT: Record<string, string> = { html: "html", react: "jsx", svg: "svg", markdown: "md", python: "py", javascript: "js", typescript: "ts", css: "css", json: "json" };
export const artifactFileName = (a: Pick<Artifact, "title" | "type" | "language">) =>
  `${a.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "artifact"}.${EXT[a.type === "code" ? (a.language ?? "txt") : a.type] ?? "txt"}`;
