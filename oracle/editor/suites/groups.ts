import { moves, randomCases, randomScene } from "../random";

const { click, drag, into, escape, undo, redo, box, handle } = moves;

export const cases = randomCases("inside groups", 26, 9, rng => ({
  elements: randomScene(rng, { groups: true, count: rng.int(5, 11), frames: rng.chance(0.3), labels: rng.chance(0.4) }),
}), [into, into, into, click, click, drag, escape, undo, redo, box, handle]);
