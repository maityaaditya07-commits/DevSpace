// Reads the output of common test runners (Node, Vitest, Jest, pytest, TAP) into a list of results.
export type TestCase = { name: string; ok: boolean; skipped?: boolean; at?: { path: string; line: number } };

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
const TIME = /\s+\(?\d+(?:\.\d+)?\s?m?s\)?$/;
const PASS = /^\s*(?:✔|✓|√|ok \d+ -)\s+(.+)$/;
const FAIL = /^\s*(?:✖|✕|✗|×|not ok \d+ -)\s+(.+)$/;
const SKIP = /^\s*(?:﹣|○|↓)\s+(.+)$/;
const PYTEST = /^(\S+\.py)::(\S+)\s+(PASSED|FAILED|SKIPPED|ERROR)\b/;

/** `root`: the project folder, so places are given relative to it. Suites (a line with results indented under it) are left out. */
export function parseTests(output: string, root: string): TestCase[] {
  const lines = output.replace(ANSI, "").split("\n");
  const end = lines.findIndex((l) => /^\s*(✖ failing tests:|FAILED TESTS|⎯+ Failed Tests)/.test(l)); // the list repeats after this
  const out: (TestCase & { indent: number })[] = [];
  (end < 0 ? lines : lines.slice(0, end)).forEach((raw) => {
    const py = PYTEST.exec(raw);
    if (py) return void out.push({ name: py[2].replace(/::/g, " › "), ok: py[3] === "PASSED", skipped: py[3] === "SKIPPED" || undefined, indent: 0 });
    const m = PASS.exec(raw) ?? FAIL.exec(raw) ?? SKIP.exec(raw);
    if (!m) return;
    const indent = raw.search(/\S/);
    const skipped = SKIP.test(raw) || /# SKIP\b/i.test(raw) || undefined;
    // Node prints a suite's own line after its tests, less indented: it says nothing new.
    if (/^\s*(✔|✖|▶)/.test(raw) && out.length && out[out.length - 1].indent > indent) {
      for (const t of out) if (t.indent > indent) t.indent = indent; // so an outer suite is recognised too
      return;
    }
    out.push({ name: m[1].replace(/\s*# (SKIP|TODO).*$/i, "").replace(TIME, "").trim(), ok: skipped ? true : !FAIL.test(raw), skipped, indent });
  });
  // Where a failing test is: Node's "test at file:line:col", else the first place in the project named after the test's name.
  const rel = (p: string) => p.replace(/^file:\/\//, "").replace(`${root}/`, "").replace(/^\.\//, "");
  for (const t of out.filter((x) => !x.ok)) {
    const from = lines.findIndex((l, i) => i >= Math.max(0, end) && l.includes(t.name));
    if (from < 0) continue;
    const before = /^\s*test at (\S+?):(\d+):\d+/.exec(lines[from - 1] ?? "");
    const place = before ?? lines.slice(from, from + 40).map((l) => /((?:file:\/\/)?[\w@./+-]+\.(?:[cm]?[jt]sx?|py)):(\d+)/.exec(l)).find((m) => m && !/node_modules|node:/.test(m[1]));
    if (place && !rel(place[1]).startsWith("/")) t.at = { path: rel(place[1]), line: Number(place[2]) };
  }
  return out.map(({ name, ok, skipped, at }) => ({ name, ok, ...(skipped ? { skipped } : {}), ...(at ? { at } : {}) }));
}
