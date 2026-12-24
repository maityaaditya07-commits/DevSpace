// A small, strict ZIP reader: enough to open a VS Code extension package in the browser. Files are read one at a time,
// with limits, so a hostile archive can't fill the memory.
const MAX_FILES = 20_000;
const MAX_FILE = 8_000_000; // bytes, unpacked

export type Zip = { names: string[]; text: (name: string) => Promise<string | null> };

export function openZip(bytes: Uint8Array<ArrayBuffer>): Zip {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fail = () => new Error("That file is not a valid extension package.");
  let end = bytes.length - 22; // the directory's end record, before an optional comment
  while (end >= 0 && end > bytes.length - 66_000 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0 || view.getUint32(end, true) !== 0x06054b50) throw fail();
  const count = view.getUint16(end + 10, true);
  if (count > MAX_FILES) throw new Error("That package has too many files.");
  const files = new Map<string, { method: number; packed: number; size: number; at: number }>();
  let p = view.getUint32(end + 16, true);
  for (let i = 0; i < count; i++) {
    if (p + 46 > bytes.length || view.getUint32(p, true) !== 0x02014b50) throw fail();
    const nameLength = view.getUint16(p + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLength));
    files.set(name, { method: view.getUint16(p + 10, true), packed: view.getUint32(p + 20, true), size: view.getUint32(p + 24, true), at: view.getUint32(p + 42, true) });
    p += 46 + nameLength + view.getUint16(p + 30, true) + view.getUint16(p + 32, true);
  }
  return {
    names: [...files.keys()],
    async text(name) {
      const f = files.get(name);
      if (!f) return null;
      if (f.size > MAX_FILE) throw new Error(`${name} is too large.`);
      if (f.at + 30 > bytes.length || view.getUint32(f.at, true) !== 0x04034b50) throw fail();
      const from = f.at + 30 + view.getUint16(f.at + 26, true) + view.getUint16(f.at + 28, true);
      const data = bytes.subarray(from, from + f.packed);
      if (f.method === 0) return new TextDecoder().decode(data);
      if (f.method !== 8) throw fail();
      const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
      const parts: Uint8Array[] = [];
      let total = 0;
      for (let r = await reader.read(); !r.done; r = await reader.read()) {
        total += r.value.length;
        if (total > MAX_FILE) { // the size written in the archive can lie
          await reader.cancel();
          throw new Error(`${name} is too large.`);
        }
        parts.push(r.value);
      }
      const out = new Uint8Array(total);
      let at = 0;
      for (const part of parts) {
        out.set(part, at);
        at += part.length;
      }
      return new TextDecoder().decode(out);
    },
  };
}
