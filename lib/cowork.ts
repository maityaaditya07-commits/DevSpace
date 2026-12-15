// The earlier one-reply Cowork format. Kept only to read and migrate old tasks (see lib/engine/store.ts).
import type { ChatMsg } from "./stream";

export type Approval = "auto" | "ask";
export type CoworkTask = { id: string; title: string; messages: ChatMsg[]; updated: number; approval: Approval };
export type Step = { text: string; status: "done" | "active" | "pending" };
export type Deliverable = { name: string; type: string; content: string; done: boolean };

/** Splits a reply into prose, the step list and deliverables. Safe on a half-streamed reply. */
export function parseCowork(text: string) {
  const tag = /<cowork_step\s+status=["'](\w+)["']\s*>|<deliverable\s+([^>]*)>/g;
  const steps: Step[] = [];
  const deliverables: Deliverable[] = [];
  let prose = "";
  let pos = 0;
  for (let m = tag.exec(text); m; m = tag.exec(text)) {
    prose += text.slice(pos, m.index);
    pos = tag.lastIndex;
    if (m[1]) {
      const end = text.indexOf("</cowork_step>", pos);
      if (end !== -1) {
        const status = (["done", "active", "pending"].includes(m[1]) ? m[1] : "pending") as Step["status"];
        steps.push({ status, text: text.slice(pos, end).trim() });
      }
      pos = end === -1 ? text.length : end + "</cowork_step>".length;
    } else {
      const attr = (n: string) => new RegExp(`${n}=["']([^"']*)["']`).exec(m[2])?.[1];
      const end = text.indexOf("</deliverable>", pos);
      let body = text.slice(pos, end === -1 ? undefined : end);
      if (end === -1) body = body.replace(/<\/?(?:d(?:e(?:l(?:i(?:v(?:e(?:r(?:a(?:b(?:l(?:e)?)?)?)?)?)?)?)?)?)?)?$/, "");
      body = body.replace(/^\r?\n/, "");
      const fenced = /^```[\w-]*\r?\n([\s\S]*?)\r?\n?```\s*$/.exec(body);
      deliverables.push({ name: attr("name") || "deliverable.txt", type: attr("type") || "text", content: (fenced ? fenced[1] : body).replace(/\r?\n$/, ""), done: end !== -1 });
      pos = end === -1 ? text.length : end + "</deliverable>".length;
    }
    tag.lastIndex = pos;
  }
  prose += text.slice(pos);
  return { prose: prose.trim(), steps: steps.length ? steps : null, deliverables };
}
