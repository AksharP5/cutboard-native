import { drawLine, dragPoint, keyedCases, pickLine, placePoints } from "../lines";
import { moves, randomScene } from "../random";
import type { Case } from "../recorder";
import type { Move } from "../random";

const { undo, redo, click, drag, box, escape, nudge } = moves;
const lines = ["arrow", "line"] as const;

const turn: Move = async (r, rng) => {
  // Upstream goes on drawing the line as it was before the switch, which nobody sees but the cursor.
  if (r.h.state.multiElement) return;
  if (rng.chance(0.2)) await r.action("toggleShapeSwitch");
  const back = rng.chance(0.3);
  for (let i = 0; i < rng.int(1, 5); i++) await r.press("Tab", back ? { mods: "shift" } : {});
};
const hands = [turn, turn, turn, turn, drawLine(lines), placePoints(lines), pickLine, dragPoint, click, box, drag, undo, redo, escape, nudge];

export const cases: Case[] = [
  ...keyedCases("shapes", 14, 9, rng => ({ elements: randomScene(rng, { count: 4, rotated: true }) }), [turn, turn, turn, click, box, drag, undo, redo, escape, nudge]),
  ...keyedCases("labels", 14, 9, rng => ({ elements: randomScene(rng, { count: 4, labels: true, notes: true }) }), [turn, turn, turn, click, box, drag, undo, redo, escape, drawLine(["arrow"])]),
  ...keyedCases("lines", 20, 10, rng => ({ state: { currentItemArrowType: rng.pick(["round", "sharp", "elbow"] as const) } }), hands),
  ...keyedCases("shapes and lines", 14, 10, rng => ({ elements: randomScene(rng, { count: 3 }) }), hands),
];
