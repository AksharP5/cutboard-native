import { moves, randomCases, randomScene } from "../random";

const { click, drag, box, nudge, escape, undo, redo, hover } = moves;
const hands = [click, click, click, drag, drag, box, nudge, escape, undo, redo, hover];

export const cases = [
  ...randomCases("plain", 14, 9, rng => ({ elements: randomScene(rng) }), hands),
  ...randomCases("groups", 14, 9, rng => ({ elements: randomScene(rng, { groups: true, rotated: true }) }), hands),
  ...randomCases("locked and labels", 14, 9, rng => ({
    elements: randomScene(rng, { locked: true, labels: true, texts: true, notes: true }),
    state: { boxSelectionMode: rng.pick(["contain", "overlap"] as const) },
  }), hands),
];
