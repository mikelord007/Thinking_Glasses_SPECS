/**
 * ThinkingGlassesColorSampler - the colour words of "Show the agent": comparing two
 * colours and the page-background sentence.
 *
 * The picture and its measurements live in ThinkingGlassesRoomCapture; this file only
 * turns a measured colour into words and compares colours the bridge reports.
 *
 * Expects: nothing. Must not: touch the scene or the camera.
 */

export { hexOf } from "./ThinkingGlassesRoomCapture";

function parseHex(hex: string): number[] | null {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(hex || "");
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Two "#rrggbb" colours are the same within a small rounding tolerance per channel. */
export function sameColor(a: string, b: string, tolerance: number = 2): boolean {
  const x = parseHex(a);
  const y = parseHex(b);
  if (!x || !y) return false;
  return Math.abs(x[0] - y[0]) <= tolerance && Math.abs(x[1] - y[1]) <= tolerance && Math.abs(x[2] - y[2]) <= tolerance;
}

/** The words sent to the agent. `label` is what the user called the thing ("door"); may be "". */
export function instructionFor(hex: string, label: string): string {
  const what = (label || "").replace(/["“”]/g, "").replace(/\s+/g, " ").trim().replace(/^(the|a|an)\s+/i, "").substring(0, 40);
  return "Change the page background to " + hex + (what ? ", sampled from the " + what + "." : ", sampled from the room.");
}
