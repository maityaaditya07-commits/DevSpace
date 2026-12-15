// A small incremental terminal screen: colours, bold, carriage returns (progress bars), backspace and clear screen.
// Enough for build tools, test runners, git and prompts. Full-screen programs (vim, top) need a real emulator.

export type Span = { text: string; color?: string; bold?: boolean };

const COLORS: Record<number, string> = {
  30: "faint", 31: "red", 32: "green", 33: "yellow", 34: "blue", 35: "magenta", 36: "cyan", 37: "fg",
  90: "faint", 91: "red", 92: "green", 93: "yellow", 94: "blue", 95: "magenta", 96: "cyan", 97: "fg",
};

export class Screen {
  lines: Span[][] = [[]];
  private savedLines: Span[][] | null = null;
  private savedRow = 0;
  private savedCol = 0;
  private alt = false;
  private color: string | undefined;
  private bold = false;
  private carry = "";
  private row = 0; // active row index in `lines`
  private col = 0; // write position in the current line, for \r overwrites
  private maxLines: number;
  version = 0;

  constructor(maxLines = 5000) {
    this.maxLines = maxLines;
  }

  clear() {
    this.lines = [[]];
    this.row = 0;
    this.col = 0;
    this.version++;
  }

  write(input: string) {
    const text = this.carry + input;
    this.carry = "";
    let plain = "";
    const flush = () => {
      if (plain) this.put(plain);
      plain = "";
    };
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === "\x1b") {
        const rest = text.slice(i);
        const csi = /^\x1b\[([0-9;?]*)([@-~])/.exec(rest);
        const osc = /^\x1b\][^\x07\x1b]*(\x07|\x1b\\)/.exec(rest);
        if (csi) {
          flush();
          this.control(csi[1], csi[2]);
          i += csi[0].length - 1;
        } else if (osc) {
          i += osc[0].length - 1; // titles, hyperlinks: ignored
        } else if (/^\x1b(\[[0-9;?]*|\][^\x07]*)?$/.test(rest)) {
          flush();
          this.carry = rest; // an escape split across chunks
          break;
        } else if (rest[1] === "c") {
          flush();
          this.clear();
          i += 1;
        } else {
          i += 1; // other two-character escapes
        }
      } else if (ch === "\n") {
        flush();
        this.newline();
      } else if (ch === "\r") {
        flush();
        if (text[i + 1] !== "\n") this.col = 0;
      } else if (ch === "\b") {
        flush();
        this.col = Math.max(0, this.col - 1);
      } else if (ch === "\x07" || ch < " " && ch !== "\t") {
        // bell and other controls: ignored
      } else plain += ch;
    }
    flush();
    this.version++;
  }

  private control(params: string, cmd: string) {
    if (cmd === "m") {
      const codes = params ? params.split(";").map(Number) : [0];
      for (let k = 0; k < codes.length; k++) {
        const c = codes[k];
        if (c === 0) { this.color = undefined; this.bold = false; }
        else if (c === 1) this.bold = true;
        else if (c === 22) this.bold = false;
        else if (c === 39) this.color = undefined;
        else if (COLORS[c]) this.color = COLORS[c];
        else if (c === 38 || c === 48) k += codes[k + 1] === 5 ? 2 : codes[k + 1] === 2 ? 4 : 0; // 256/true colour: skipped
      }
    } else if (cmd === "h" && (params === "?1049" || params === "?47")) {
      if (!this.alt) {
        this.alt = true;
        this.savedLines = this.lines;
        this.savedRow = this.row;
        this.savedCol = this.col;
        this.lines = [[]];
        this.row = 0;
        this.col = 0;
      }
    } else if (cmd === "l" && (params === "?1049" || params === "?47")) {
      if (this.alt && this.savedLines) {
        this.alt = false;
        this.lines = this.savedLines;
        this.row = this.savedRow;
        this.col = this.savedCol;
        this.savedLines = null;
      }
    } else if (cmd === "H" || cmd === "f") {
      const [rRaw, cRaw] = params.split(";");
      const r = Math.max(0, (Number(rRaw || 1) || 1) - 1);
      const c = Math.max(0, (Number(cRaw || 1) || 1) - 1);
      while (this.lines.length <= r) this.lines.push([]);
      this.row = r;
      this.col = c;
    } else if (cmd === "J" && (params === "2" || params === "3")) this.clear();
    else if (cmd === "K") this.truncate(); // erase to end of line
    else if (cmd === "G") this.col = Math.max(0, Number(params || 1) - 1);
    else if (cmd === "C") this.col += Math.max(1, Number(params || 1));
    else if (cmd === "D") this.col = Math.max(0, this.col - Math.max(1, Number(params || 1)));
    else if (cmd === "A" || cmd === "F") {
      if (this.alt) {
        const n = Math.max(1, Number(params || 1));
        this.row = Math.max(0, this.row - n);
        if (cmd === "F") this.col = 0;
      } else {
        // cursor up (redrawn progress lines): drop the lines being redrawn
        const n = Math.max(1, Number(params || 1));
        this.lines.splice(Math.max(1, this.lines.length - n), n);
        if (!this.lines.length) this.lines.push([]);
        this.row = this.lines.length - 1;
        this.col = 0;
      }
    }
  }

  private current() {
    while (this.lines.length <= this.row) this.lines.push([]);
    return this.lines[this.row];
  }

  private lineText(line: Span[]) {
    return line.map((s) => s.text).join("");
  }

  private truncate() {
    const line = this.current();
    const kept = this.slice(line, 0, this.col);
    this.lines[this.row] = kept;
  }

  private slice(line: Span[], from: number, to: number): Span[] {
    const out: Span[] = [];
    let pos = 0;
    for (const s of line) {
      const a = Math.max(from, pos);
      const b = Math.min(to, pos + s.text.length);
      if (b > a) out.push({ ...s, text: s.text.slice(a - pos, b - pos) });
      pos += s.text.length;
    }
    return out;
  }

  private put(text: string) {
    const line = this.current();
    const len = this.lineText(line).length;
    const span: Span = { text, color: this.color, bold: this.bold || undefined };
    if (this.col > len) {
      line.push({ text: " ".repeat(this.col - len) });
    }
    if (this.col >= len) {
      const last = line[line.length - 1];
      if (last && last.color === span.color && last.bold === span.bold) last.text += text;
      else line.push(span);
    } else {
      // overwrite from the cursor (after \r)
      this.lines[this.row] = [...this.slice(line, 0, this.col), span, ...this.slice(line, this.col + text.length, len)];
    }
    this.col += text.length;
  }

  private newline() {
    if (this.alt) {
      this.row++;
      while (this.lines.length <= this.row) this.lines.push([]);
      this.col = 0;
      return;
    }
    this.lines.push([]);
    this.row = this.lines.length - 1;
    this.col = 0;
    if (this.lines.length > this.maxLines) {
      this.lines.splice(0, this.lines.length - this.maxLines);
      this.row = this.lines.length - 1;
    }
  }
}
