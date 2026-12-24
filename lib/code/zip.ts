// ZIP files: making one of a project (makeZip), and a small, strict reader: enough to open a VS Code extension package in the browser. Files are read one at a time,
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

const CRC = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
/** A ZIP of text files, for downloading a project. Names are UTF-8; contents are stored as they are. */
export function makeZip(files: Record<string, string>, at = new Date()): Uint8Array<ArrayBuffer> {
  const enc = new TextEncoder();
  const time = (at.getHours() << 11) | (at.getMinutes() << 5) | (at.getSeconds() >> 1);
  const date = (Math.max(0, at.getFullYear() - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate();
  const parts: Uint8Array[] = [];
  const directory: Uint8Array[] = [];
  let offset = 0;
  for (const [path, text] of Object.entries(files)) {
    const name = enc.encode(path);
    const data = enc.encode(text);
    let crc = 0xffffffff;
    for (const b of data) crc = CRC[(crc ^ b) & 255] ^ (crc >>> 8);
    crc = (crc ^ 0xffffffff) >>> 0;
    const head = (size: number, central: boolean) => {
      const v = new DataView(new ArrayBuffer(size));
      const o = central ? 2 : 0;
      v.setUint32(0, central ? 0x02014b50 : 0x04034b50, true);
      if (central) v.setUint16(4, 20, true);
      v.setUint16(4 + o, 20, true);
      v.setUint16(6 + o, 0x0800, true);
      v.setUint16(10 + o, time, true);
      v.setUint16(12 + o, date, true);
      v.setUint32(14 + o, crc, true);
      v.setUint32(18 + o, data.length, true);
      v.setUint32(22 + o, data.length, true);
      v.setUint16(26 + o, name.length, true);
      if (central) v.setUint32(42, offset, true);
      return new Uint8Array(v.buffer);
    };
    directory.push(head(46, true), name);
    parts.push(head(30, false), name, data);
    offset += 30 + name.length + data.length;
  }
  const size = directory.reduce((n, d) => n + d.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  const count = Object.keys(files).length;
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, count, true);
  end.setUint16(10, count, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  const all = [...parts, ...directory, new Uint8Array(end.buffer)];
  const out = new Uint8Array(offset + size + 22);
  let p = 0;
  for (const a of all) { out.set(a, p); p += a.length; }
  return out;
}
