import { moves, randomCases, randomScene } from "../random";

const { click, drag, handle, box, undo, hover } = moves;

export const cases = randomCases("snapping", 24, 9, rng => ({
  elements: randomScene(rng, { groups: rng.chance(0.4), rotated: rng.chance(0.3) }),
  state: { objectsSnapModeEnabled: true, gridModeEnabled: rng.chance(0.2) },
}), [click, drag, drag, handle, handle, box, undo, hover]);
