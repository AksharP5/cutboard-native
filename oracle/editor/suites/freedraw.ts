import { keyedCases, spot } from "../lines";
import { moves, randomScene } from "../random";
import type { Case } from "../recorder";
import type { Move } from "../random";

const { undo, redo, escape, click, drag } = moves;

/** A stroke that wanders on, slowly or fast, and now and then comes back to where it began. */
const stroke = (device: "mouse" | "pen" | "touch"): Move => async (r, rng) => {
  await r.tool("freedraw", rng.chance(0.1) ? { locked: true } : {});
  let [x, y] = spot(r, rng);
  const [x0, y0] = [x, y];
  const pressure = () => (device === "pen" ? { pressure: Math.round(rng.range(0.1, 0.9) * 100) / 100 } : {});
  if (device === "mouse") await r.move(x, y, { wait: 700 });
  await r.down(x, y, { device, wait: 600, ...pressure() });
  let turn = rng.range(0, 6.28);
  for (let i = 0; i < rng.pick([0, 1, 2, 6, 14, 20]); i++) {
    turn += rng.range(-0.8, 0.8);
    const step = rng.pick([0, 0.5, 3, 12, 40]);
    x = Math.min(1350, Math.max(50, x + Math.cos(turn) * step));
    y = Math.min(850, Math.max(50, y + Math.sin(turn) * step));
    await r.move(x, y, { device, wait: 8, ...pressure() });
  }
  if (rng.chance(0.2)) await r.move((x = x0 + 1), (y = y0 + 2), { device, wait: 8, ...pressure() });
  await r.up(x, y, { device, ...pressure() });
};
const hands = [stroke("mouse"), stroke("mouse"), stroke("pen"), undo, redo, escape, click, drag];

export const cases: Case[] = [
  ...keyedCases("strokes", 16, 6, () => ({}), hands),
  ...keyedCases("strokes by touch", 8, 5, () => ({}), [stroke("touch"), stroke("touch"), undo, redo]),
  ...keyedCases("strokes of any width", 8, 5, rng => ({ state: { currentItemStrokeVariability: "variable" as const, currentItemStrokeWidthKey: rng.pick(["thin", "medium", "bold"] as const) } }), hands),
  ...keyedCases("strokes in frames", 10, 6, rng => ({ elements: randomScene(rng, { frames: true, count: 4 }) }), hands),
  ...keyedCases("strokes on a grid", 5, 5, () => ({ state: { gridModeEnabled: true } }), hands),
];
