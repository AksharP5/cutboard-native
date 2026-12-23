
import { drawLine, lineHands, placePoints } from "../lines";
import { moves, randomCases, randomScene } from "../random";
import type { Case } from "../recorder";

const { undo, redo, escape, click } = moves;
const both = ["arrow", "line"] as const;
const draw = [drawLine(both), drawLine(both), placePoints(both), placePoints(both), undo, redo, escape, click];
const scripted: Case[] = both.flatMap(tool => [
  {
    name: `${tool}, one point at a time`,
    async script(r) {
      await r.tool(tool);
      await r.down(130, 130);
      await r.up(130, 130);
      await r.move(150, 160);
      await r.down(150, 160);
      await r.up(150, 160);
      await r.move(200, 240);
      await r.down(200, 240);
      await r.up(200, 240);
      await r.press("Enter");
    },
  },
  {
    name: `${tool}, and no eraser while placing its points`,
    async script(r) {
      await r.tool(tool);
      await r.down(130, 130);
      await r.up(130, 130);
      await r.move(150, 160);
      await r.press("e");
      await r.down(150, 160);
      await r.up(150, 160);
      await r.move(200, 240);
      await r.down(200, 240);
      await r.up(200, 240);
      await r.press("Enter");
    },
  },
  {
    name: `${tool}, a loop by dragging its end onto its start`,
    async script(r) {
      await r.tool(tool);
      for (const [x, y] of [[200, 200], [400, 210], [390, 420]] as const) {
        await r.move(x, y);
        await r.down(x, y);
        await r.up(x, y);
      }
      await r.press("Escape");
      await r.click(300, 205);
      await r.drag([[390, 420], [300, 300], [202, 201]]);
      await r.press("z", { mods: "ctrl" });
    },
  },
]);

export const cases: Case[] = [
  ...scripted,
  ...randomCases("draw", 16, 7, rng => ({ state: { currentItemArrowType: rng.pick(["round", "sharp"] as const), currentItemRoundness: rng.pick(["round", "sharp"] as const) } }), draw),
  ...randomCases("draw on a grid", 8, 7, () => ({ state: { gridModeEnabled: true } }), draw),
  ...randomCases("draw by touch", 10, 6, () => ({}), [placePoints(both, "touch"), undo, redo, escape]),
  ...randomCases("draw among shapes", 16, 7, rng => ({ elements: randomScene(rng, { count: 4 }) }), draw),
  ...randomCases("draw among frames", 10, 7, rng => ({ elements: randomScene(rng, { count: 4, frames: true, groups: true }) }), draw),
  ...randomCases("edit", 24, 14, () => ({}), [drawLine(both), placePoints(both), ...lineHands]),
  ...randomCases("edit among shapes", 24, 14, rng => ({ elements: randomScene(rng, { count: 3 }) }), [drawLine(both), placePoints(both), ...lineHands]),
];
