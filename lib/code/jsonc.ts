/** JSON as VS Code writes it: comments and trailing commas are allowed. Throws like JSON.parse for anything else. */
export function parseJsonc(text: string): unknown {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      const from = i;
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === "\\") i++;
      out += text.slice(from, i + 1);
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 1;
      out += " ";
    } else if (c === "," && /^(\s|\/\/[^\n]*(\n|$)|\/\*[\s\S]*?\*\/)*[}\]]/.test(text.slice(i + 1))) {
      continue; // a trailing comma
    } else out += c;
  }
  return JSON.parse(out.replace(/^\uFEFF/, ""));
}
