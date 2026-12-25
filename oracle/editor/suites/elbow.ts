import { dragPoint, dragPointOnto, drawLine, hoverLine, keyedCases, lineHands, pickLine, placePoints } from "../lines";
import { moves, randomScene } from "../random";
import type { Case } from "../recorder";

const { undo, redo, drag, handle, nudge, click, escape } = moves;
const arrow = ["arrow"] as const;
const hands = [drawLine(arrow), drawLine(arrow), drawLine(arrow), placePoints(arrow), pickLine, dragPoint, dragPoint, dragPoint, dragPointOnto, dragPointOnto, hoverLine,
  drag, drag, handle, nudge, click, undo, redo, escape, ...lineHands.slice(0, 3)];
const elbow = { currentItemArrowType: "elbow" as const };

export const cases: Case[] = [
  ...keyedCases("free", 16, 10, () => ({ state: elbow }), hands),
  ...keyedCases("among shapes", 24, 10, rng => ({ elements: randomScene(rng, { count: 4 }), state: elbow }), hands),
  ...keyedCases("turned shapes", 16, 10, rng => ({ elements: randomScene(rng, { count: 4, rotated: true, fractions: true, notes: true }), state: elbow }), hands),
  ...keyedCases("on a grid", 12, 10, rng => ({ elements: randomScene(rng, { count: 4 }), state: { ...elbow, gridModeEnabled: true } }), hands),
  ...keyedCases("no midpoints", 10, 10, rng => ({ elements: randomScene(rng, { count: 4 }), state: { ...elbow, isMidpointSnappingEnabled: false } }), hands),
];
