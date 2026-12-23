import { moves, randomCases, randomDrag, randomScene, somewhere } from "../random";
import type { Recorder } from "../recorder";
import type { Rng } from "../random";

const { click, drag, undo, redo, escape } = moves;
const tools = ["rectangle", "diamond", "ellipse", "frame"] as const;

const draw = async (r: Recorder, rng: Rng) => {
  await r.tool(rng.pick(tools), rng.chance(0.15) ? { locked: true } : {});
  await randomDrag(r, rng, somewhere(r, rng), { reach: 250 });
};
const drawByKey = async (r: Recorder, rng: Rng) => {
  await r.press(rng.pick(["r", "d", "o", "2", "3", "4", "f"]));
  await randomDrag(r, rng, somewhere(r, rng), { reach: 200 });
};
/** A press that goes nowhere, or too little to see. */
const tiny = async (r: Recorder, rng: Rng) => {
  await r.tool(rng.pick(tools));
  const [x, y] = somewhere(r, rng);
  await r.move(x, y, { wait: 700 });
  await r.down(x, y);
  if (rng.chance(0.5)) await r.move(x + rng.int(0, 1), y, { wait: 16 });
  await r.up(x, y);
};
const hands = [draw, draw, drawByKey, tiny, click, drag, undo, redo, escape];

export const cases = [
  ...randomCases("empty", 12, 8, () => ({}), hands),
  ...randomCases("frames around", 12, 8, rng => ({ elements: randomScene(rng, { frames: true, groups: true }) }), hands),
  ...randomCases("round, on a grid", 10, 8, rng => ({
    elements: randomScene(rng, { count: 3 }),
    state: { gridModeEnabled: true, currentItemRoundness: "round" as const },
  }), hands),
  ...randomCases("snapping while drawing", 12, 8, rng => ({ elements: randomScene(rng, { count: 5 }), state: { objectsSnapModeEnabled: true } }), hands),
];
