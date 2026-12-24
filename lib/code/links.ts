// Links in terminal output: web addresses, and places in files ("src/app.ts:12:5") that open in the editor.
export type TermLink = { url: string } | { path: string; line: number };
export type Piece = { text: string; link?: TermLink };

const LINK = /(https?:\/\/[^\s"'<>()[\]]*[^\s"'<>()[\].,:;!?])|((?:file:\/\/)?(?:\.{0,2}\/)?(?:[\w@.+-]+\/)*[\w@+-][\w@.+-]*\.[A-Za-z]\w{0,9}):(\d+)(?::\d+)?/g;

const PYTHON = /File "((?!<)[^"]+)", line (\d+)/; // how Python names a place

/** Splits one line of output; joining the pieces gives the same text back. `root` is the open folder's full path. */
export function links(text: string, root: string): Piece[] {
  const py = PYTHON.exec(text);
  if (py) {
    const path = py[1].startsWith(`${root}/`) ? py[1].slice(root.length + 1) : py[1];
    if (!path.startsWith("/")) return [{ text: text.slice(0, py.index) }, { text: py[0], link: { path, line: Number(py[2]) } }, { text: text.slice(py.index + py[0].length) }].filter((p) => p.text);
  }
  const out: Piece[] = [];
  let last = 0;
  for (const m of text.matchAll(LINK)) {
    let link: TermLink | null = null;
    if (m[1]) link = { url: m[1] };
    else {
      const full = m[2].replace(/^file:\/\//, "");
      const path = full.startsWith(`${root}/`) ? full.slice(root.length + 1) : full.replace(/^\.\//, "");
      if (!path.startsWith("/") && !path.startsWith("../")) link = { path, line: Number(m[3]) };
    }
    if (!link) continue;
    if (m.index > last) out.push({ text: text.slice(last, m.index) });
    out.push({ text: m[0], link });
    last = m.index + m[0].length;
  }
  if (last < text.length || !out.length) out.push({ text: text.slice(last) });
  return out;
}
