import { moves, randomCases, randomScene } from "../random";

const { click, drag, handle, box, undo, redo } = moves;
const hands = [click, handle, handle, handle, box, drag, undo, redo];

export const cases = [
  ...randomCases("one by one", 14, 9, rng => ({ elements: randomScene(rng, { rotated: true, fractions: true }) }), hands),
  ...randomCases("groups and labels", 14, 9, rng => ({ elements: randomScene(rng, { groups: true, labels: true, texts: true, notes: true, rotated: true }) }), hands),
  ...randomCases("grid", 8, 9, rng => ({ elements: randomScene(rng, { groups: true, rotated: true }), state: { gridModeEnabled: true } }), hands),
];
