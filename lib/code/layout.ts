// How the IDE shares its width between the side bar, the editor, the preview and the agent. Pure, so every window size
// can be tested. The editor and the preview keep a usable width; the side bar and the agent give way first, and an
// agent that can't fit beside them opens as a sheet over the editor.
export const ACTIVITY_W = 48; // the activity bar
export const EDITOR_MIN = 360;
export const PREVIEW_MIN = 260;
export const SIDE_MIN = 170;
export const AGENT_MIN = 280;

export type Panels = { side: number; agent: number; preview: number }; // the widths you chose
export type Shown = { side: boolean; agent: boolean; preview: boolean; zen: boolean };
export type Fit = {
  side: number;
  agent: number;
  preview: number;
  editor: number;
  agentDocked: boolean;
  agentFits: boolean; // it would fit beside the editor, whether or not it is open
  previewBelow: boolean; // too narrow to sit beside the editor
};

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

/** width 0: not measured yet, so everything gets the width you chose. */
export function fitPanels(width: number, want: Panels, shown: Shown): Fit {
  const total = width || 100_000;
  const bar = shown.zen ? 0 : ACTIVITY_W;
  const side = shown.side && !shown.zen;
  const center = EDITOR_MIN + (shown.preview ? PREVIEW_MIN : 0);
  const room = total - bar - center; // for the side bar and the agent
  const agentFits = !shown.zen && room - (side ? SIDE_MIN : 0) >= AGENT_MIN;
  const agentDocked = shown.agent && agentFits;
  const sideW = side ? clamp(want.side, SIDE_MIN, Math.max(SIDE_MIN, room - (agentDocked ? AGENT_MIN : 0))) : 0;
  const agentW = agentDocked ? clamp(want.agent, AGENT_MIN, Math.max(AGENT_MIN, room - sideW)) : 0;
  const middle = total - bar - sideW - agentW;
  const previewBelow = shown.preview && middle < center;
  const preview = !shown.preview ? 0 : previewBelow ? middle : clamp(want.preview, PREVIEW_MIN, middle - EDITOR_MIN);
  return { side: sideW, agent: agentW, preview, editor: previewBelow ? middle : middle - preview, agentDocked, agentFits, previewBelow };
}
