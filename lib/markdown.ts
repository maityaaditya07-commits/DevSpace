// How model replies are rendered as Markdown in Chat (kept in a .ts module so tests render exactly the same thing).
// react-markdown escapes raw HTML (no rehype-raw) and drops unsafe URLs (javascript:, data:, vbscript:).
// Links a model writes open in a new tab without a referrer, so a click never navigates away from a running chat.
import { createElement, type ReactNode } from "react";
import remarkGfm from "remark-gfm";

export const MD_PLUGINS = [remarkGfm];

export const linkComponent = ({ href, children }: { href?: string; children?: ReactNode }) =>
  createElement("a", { href, target: "_blank", rel: "noopener noreferrer nofollow" }, children);
