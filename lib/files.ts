import { useCallback, useMemo } from "react";
import { setStored, useStored } from "./store";

export type Files = Record<string, string>;
const KEY = "project";

/** Normalises a project path; returns null for anything unsafe or odd. */
export function cleanPath(input: string): string | null {
  const path = input.trim().replace(/\\/g, "/").replace(/^\.?\/+/, "");
  if (!path || path.length > 120 || path.split("/").some((s) => s === "" || s === "." || s === "..")) return null;
  return path;
}

function read(raw: string | null | undefined): Files {
  try {
    const value = JSON.parse(raw ?? "{}");
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

/** The user's project: a flat path -> contents map kept in localStorage. */
export function useProject() {
  const raw = useStored(KEY);
  const files = useMemo(() => read(raw), [raw]);

  const write = useCallback((path: string, content: string) => {
    setStored(KEY, JSON.stringify({ ...read(localStorage.getItem(KEY)), [path]: content }));
  }, []);

  const remove = useCallback((path: string) => {
    const next = read(localStorage.getItem(KEY));
    delete next[path];
    setStored(KEY, JSON.stringify(next));
  }, []);

  return { files, write, remove };
}

// The preview runs in a sandbox without same-origin access, where localStorage throws.
// This shim gives generated apps an in-memory replacement.
export const SHIM =
  '<script>try{localStorage.getItem("k")}catch(e){var m=function(){var d={};return{getItem:function(k){return k in d?d[k]:null},setItem:function(k,v){d[k]=String(v)},removeItem:function(k){delete d[k]},clear:function(){d={}},key:function(i){return Object.keys(d)[i]||null},get length(){return Object.keys(d).length}}};Object.defineProperty(window,"localStorage",{value:m()});Object.defineProperty(window,"sessionStorage",{value:m()})}</script>';

/** Inlines local CSS and JS into a page so it can run from a single srcdoc. Null when the page is not there. */
export function buildPreview(files: Files, page = "index.html"): string | null {
  const html = files[page];
  if (html === undefined) return null;
  const dir = page.includes("/") ? page.slice(0, page.lastIndexOf("/")) : "";
  const local = (ref: string) => {
    const out: string[] = ref.startsWith("/") ? [] : dir.split("/").filter(Boolean);
    for (const part of ref.split(/[?#]/)[0].split("/")) { if (part === "..") out.pop(); else if (part && part !== ".") out.push(part); }
    return files[out.join("/")];
  };

  return html
    .replace(/<link\b[^>]*>/gi, (tag) => {
      const href = /href=["']([^"']+)["']/i.exec(tag)?.[1];
      const css = href && /stylesheet/i.test(tag) ? local(href) : undefined;
      return css === undefined ? tag : `<style>${css.replace(/<\/style/gi, "<\\/style")}</style>`;
    })
    .replace(/<script\b([^>]*)\bsrc=["']([^"']+)["']([^>]*)>\s*<\/script>/gi, (tag, before, src, after) => {
      const js = local(src);
      return js === undefined ? tag : `<script${before}${after}>${js.replace(/<\/script/gi, "<\\/script")}</script>`;
    })
    .replace(/^(\s*<!doctype[^>]*>)?/i, (doctype) => doctype + SHIM);
}

/** Opens the preview in a new tab. The app code stays inside a sandboxed iframe, away from this site's storage. */
export function openInTab(html: string) {
  const escaped = html.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  const page =
    `<!doctype html><meta charset="utf-8"><title>Preview</title>` +
    `<style>html,body{margin:0;height:100%}iframe{border:0;width:100%;height:100%;background:#fff}</style>` +
    `<iframe sandbox="allow-scripts allow-modals allow-forms" srcdoc="${escaped}"></iframe>`;
  const url = URL.createObjectURL(new Blob([page], { type: "text/html" }));
  window.open(url, "_blank");
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
