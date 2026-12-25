// What the agent is writing right now, read from its half-finished reply, so the editor can show the code as it appears.
export type LiveWrite = { path: string; kind: "file"; content: string; done: boolean } | { path: string; kind: "edit"; old: string; oldDone: boolean; text: string; done: boolean };

/** The value of a string in JSON that may stop anywhere. null: not begun. */
export function partialString(json: string, key: string): { value: string; done: boolean } | null {
  const m = new RegExp(`"${key}"\\s*:\\s*"`).exec(json);
  if (!m) return null;
  let out = "";
  for (let i = m.index + m[0].length; i < json.length; i++) {
    const c = json[i];
    if (c === '"') return { value: out, done: true };
    if (c !== "\\") { out += c; continue; }
    const e = json[++i];
    if (e === undefined) break;
    if (e === "u") {
      const hex = json.slice(i + 1, i + 5);
      if (hex.length < 4) break;
      out += String.fromCharCode(parseInt(hex, 16));
      i += 4;
    } else out += ({ n: "\n", t: "\t", r: "\r", b: "\b", f: "\f" } as Record<string, string>)[e] ?? e;
  }
  return { value: out, done: false };
}

const unfence = (text: string, done: boolean) => {
  let out = text.replace(/^\r?\n/, "");
  const fence = /^```[\w-]*\r?\n/.exec(out);
  if (fence) out = out.slice(fence[0].length).replace(done ? /\r?\n?```\s*$/ : /\r?\n?`{1,3}\s*$/, "");
  return done ? out.replace(/\r?\n$/, "") : out.replace(/<\/?(?:f(?:i(?:l(?:e)?)?)?)?$/, "");
};

/** The last file the reply began to write or edit. */
export function liveWrite(reply: string): LiveWrite | null {
  const tag = /<file\s+path=["']?([^"'<>\n]+)["']?\s*>|<tool_call\s+name=["'](edit_file|write_file)["']\s*>/g;
  let found: LiveWrite | null = null;
  for (let m = tag.exec(reply); m; m = tag.exec(reply)) {
    const from = tag.lastIndex;
    const closing = m[1] !== undefined ? "</file>" : "</tool_call>";
    const end = reply.indexOf(closing, from);
    const body = reply.slice(from, end < 0 ? undefined : end);
    const done = end >= 0;
    if (m[1] !== undefined) found = { path: m[1].replace(/^\.?\/+/, ""), kind: "file", content: unfence(body, done), done };
    else {
      const path = partialString(body, "path");
      if (!path?.done) break;
      const name = path.value.replace(/^\.?\/+/, "");
      if (m[2] === "write_file") found = { path: name, kind: "file", content: partialString(body, "content")?.value ?? "", done };
      else {
        const old = partialString(body, "old");
        found = { path: name, kind: "edit", old: old?.value ?? "", oldDone: !!old?.done, text: partialString(body, "new")?.value ?? "", done };
      }
    }
    if (!done) break;
    tag.lastIndex = end + closing.length;
  }
  return found;
}

/** The file as it looks while being written, and which part is new. `base`: the file before; null for a new one. */
export function liveText(w: LiveWrite, base: string | null): { text: string; from: number; to: number } {
  if (w.kind === "file") return { text: w.content, from: 0, to: w.content.length };
  const before = base ?? "";
  const at = w.old ? before.indexOf(w.old) : -1;
  if (at < 0) return { text: before, from: 0, to: 0 };
  if (!w.oldDone || (!w.text && !w.done)) return { text: before, from: at, to: at + w.old.length }; // finding the place
  return { text: before.slice(0, at) + w.text + before.slice(at + w.old.length), from: at, to: at + w.text.length };
}
