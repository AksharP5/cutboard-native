import { moves, randomCases, randomDrag, randomScene, somewhere } from "../random";
import type { Move } from "../random";

const { click, box, drag, undo, redo, escape } = moves;

const erase: Move = async (r, rng) => {
  await r.press("e");
  for (let i = 0; i < rng.int(1, 2); i++) await randomDrag(r, rng, somewhere(r, rng), { reach: 300 });
  if (rng.chance(0.3)) await r.click(...somewhere(r, rng));
  if (rng.chance(0.8)) await r.press(rng.pick(["e", "v", "Escape"]));
};
const lasso: Move = async (r, rng) => {
  await r.tool("lasso");
  const mods = rng.pick(["", "", "shift", "alt", "ctrl"]);
  const [x, y] = [rng.int(200, 900), rng.int(120, 500)];
  const size = rng.int(80, 420);
  const points = Array.from({ length: 9 }, (_, i) => [
    Math.round(x + size * Math.cos((i / 8) * 6.1) + rng.int(-10, 10)), Math.round(y + size * 0.7 * Math.sin((i / 8) * 6.1) + rng.int(-10, 10)),
  ] as const);
  await r.drag(points, { mods });
  if (rng.chance(0.5)) await drag(r, rng);
  if (rng.chance(0.5)) await r.press("v");
};
const laser: Move = async (r, rng) => {
  await r.press("k");
  await randomDrag(r, rng, somewhere(r, rng));
  if (rng.chance(0.7)) await r.press(rng.pick(["v", "Escape"]));
};
const hands = [erase, erase, lasso, lasso, laser, click, box, undo, redo, escape];

export const cases = [
  ...randomCases("trails", 24, 7, rng => ({ elements: randomScene(rng, { groups: rng.chance(0.4), labels: true, texts: true, rotated: true }) }), hands),
  ...randomCases("trails and frames", 14, 7, rng => ({
    elements: randomScene(rng, { frames: true, locked: true, labels: true }),
    state: { boxSelectionMode: rng.pick(["contain", "overlap"] as const) },
  }), hands),
];
