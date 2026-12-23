import { moves, randomCases, randomScene } from "../random";

const { click, drag, handle, box, undo, redo, nudge } = moves;

export const cases = randomCases("frames", 30, 9, rng => ({
  elements: randomScene(rng, { frames: true, count: rng.int(4, 10), groups: rng.chance(0.5), labels: true, texts: true }),
}), [click, click, drag, drag, drag, handle, box, undo, redo, nudge]);
