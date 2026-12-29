import { drawLine, keyedCases } from "../lines";
import { moves, randomScene } from "../random";
import { shape } from "../texts";
import type { Case } from "../recorder";
import type { Move } from "../random";

const { undo, redo, click, drag, escape, nudge } = moves;
const ARROWS = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"] as const;

const grow: Move = async (r, rng) => {
  await r.key("Control", { mods: "ctrl" });
  let key = rng.pick(ARROWS);
  for (let i = 0; i < rng.int(1, 4); i++) {
    if (rng.chance(0.2)) key = rng.pick(ARROWS);
    await r.press(key, { mods: "ctrl" });
  }
  if (rng.chance(0.1)) await r.press("Escape", { mods: "ctrl" });
  await r.key("Control", { up: true, wait: 400 });
};
const walk: Move = async (r, rng) => {
  await r.key("Alt", { mods: "alt" });
  for (let i = 0; i < rng.int(1, 5); i++) await r.press(rng.pick(ARROWS), { mods: "alt" });
  await r.key("Alt", { up: true, wait: 400 });
};
const hands = [grow, grow, grow, walk, walk, click, drag, drawLine(["arrow"]), undo, redo, escape, nudge];

export const cases: Case[] = [
  ...keyedCases("grow", 22, 9, rng => ({ elements: randomScene(rng, { count: 2, rotated: rng.chance(0.3), notes: true }) }), hands),
  ...keyedCases("grow in frames", 8, 9, rng => ({ elements: randomScene(rng, { count: 3, frames: true }) }), hands),
  ...keyedCases("walk labelled shapes", 10, 9, rng => ({ elements: randomScene(rng, { count: 4, labels: true }) }), hands),
  ...keyedCases("grow out of view", 8, 9, rng => ({ elements: randomScene(rng, { count: 2 }), state: { zoom: { value: 2.5 as never } } }), hands),
  {
    name: "pan to the preview of three branches past a connected node",
    setup: () => ({
      elements: [shape({ id: "start", type: "rectangle", x: 729, y: 369, width: 138, height: 110, roughness: 1 })],
      state: { selectedElementIds: { start: true } },
    }),
    async script(r) {
      for (const [key, count] of [["ArrowLeft", 2], ["ArrowRight", 3]] as const) {
        await r.key("Control", { mods: "ctrl" });
        for (let i = 0; i < count; i++) await r.press(key, { mods: "ctrl" });
        await r.key("Control", { up: true, wait: 400 });
      }
    },
  },
];
