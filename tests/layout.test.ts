import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { ACTIVITY_W, AGENT_MIN, EDITOR_MIN, fitPanels, PREVIEW_MIN, SIDE_MIN } from "../lib/code/layout";

const want = { side: 250, agent: 400, preview: 480 };
const all = { side: true, agent: true, preview: true, zen: false };

describe("sharing the IDE's width", () => {
  test("at every window width the parts add up and the editor stays usable", () => {
    for (let w = 700; w <= 2600; w += 7) {
      for (const preview of [true, false]) for (const agent of [true, false]) for (const side of [true, false]) {
        const f = fitPanels(w, want, { side, agent, preview, zen: false });
        const used = ACTIVITY_W + f.side + f.agent + f.editor + (f.previewBelow ? 0 : f.preview);
        assert.equal(used, w, `width ${w}`);
        assert.ok(f.editor >= EDITOR_MIN, `editor ${f.editor} at ${w}`);
        if (preview) assert.ok(f.preview >= PREVIEW_MIN, `preview ${f.preview} at ${w}`);
        if (f.agentDocked) assert.ok(f.agent >= AGENT_MIN);
        if (side) assert.ok(f.side >= SIDE_MIN);
      }
    }
  });

  test("a laptop keeps everything side by side; a small window moves the agent, then the preview", () => {
    const laptop = fitPanels(1280, want, all);
    assert.deepEqual([laptop.agentDocked, laptop.previewBelow], [true, false]);
    const small = fitPanels(1024, want, all);
    assert.deepEqual([small.agentDocked, small.previewBelow], [false, false]);
    assert.equal(fitPanels(760, want, all).previewBelow, true);
  });

  test("a wide window gives you the widths you chose; zen gives the editor everything", () => {
    const wide = fitPanels(2400, want, all);
    assert.deepEqual([wide.side, wide.agent, wide.preview], [250, 400, 480]);
    assert.equal(fitPanels(1200, want, { ...all, preview: false, zen: true }).editor, 1200);
  });
});
