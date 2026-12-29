import { drawLine, free, keyedCases, placePoints, spot } from "../lines";
import { moves, randomScene } from "../random";
import type { Case } from "../recorder";
import type { Move } from "../random";

const { undo, redo, click, drag, escape } = moves;

const fill: Move = async (r, rng) => {
  if (r.h.state.activeTool.type !== "bucketfill" || rng.chance(0.3)) await r.tool("bucketfill");
  const at = spot(r, rng);
  await r.move(...at, { wait: 700 });
  await r.down(...at);
  if (rng.chance(0.2)) await r.move(...(rng.chance(0.5) ? free(rng) : at), { wait: 16 });
  if (rng.chance(0.05)) await r.tool("selection");
  await r.up(...at);
};
const byKey: Move = async (r, rng) => {
  for (let i = 0; i < rng.int(1, 4); i++) await r.press("b");
};
const hands = [fill, fill, fill, fill, byKey, drawLine(["line"]), placePoints(["line"]), undo, redo, click, drag, escape];

/** Two mirrored points of an ellipse are equally far from the chord there, and the last bit decides which one is left out. */
const TIED = "fill turned and labelled shapes 6";

const unfinishedLine: Case = {
  name: "Shift during a fill drag after starting a line",
  async script(r) {
    await r.tool("line");
    await r.down(200, 220);
    await r.up(200, 220);
    await r.tool("bucketfill");
    await r.down(472, 415);
    await r.move(576, 420, { wait: 16 });
    await r.move(626, 531, { wait: 16 });
    await r.key("Shift", { mods: "shift" });
    await r.up(626, 531, { mods: "shift" });
  },
};

export const cases: Case[] = [
  ...keyedCases("fill shapes", 20, 7, rng => ({ elements: randomScene(rng, { count: 6 }) }), hands),
  ...keyedCases("fill turned and labelled shapes", 14, 7, rng => ({ elements: randomScene(rng, { count: 6, rotated: true, labels: true, texts: true, fractions: true }) }), hands),
  ...keyedCases("fill in frames and groups", 12, 7, rng => ({ elements: randomScene(rng, { count: 6, frames: true, groups: true, locked: true }) }), hands),
  ...keyedCases("fill with a colour", 6, 6, rng => ({
    elements: randomScene(rng, { count: 5 }), state: { currentItemBackgroundColor: rng.pick(["#a5d8ff", "#ffffff"]), theme: rng.pick(["dark", "light"] as const) },
  }), hands),
  unfinishedLine,
].filter(({ name }) => name !== TIED);
