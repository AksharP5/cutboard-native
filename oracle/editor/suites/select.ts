import { API } from "../../helpers/api";
import { moves, randomCases, randomScene } from "../random";
import type { Case } from "../recorder";

const { click, drag, box, nudge, escape, undo, redo, hover } = moves;
const hands = [click, click, click, drag, drag, box, nudge, escape, undo, redo, hover];

export const cases: Case[] = [
  ...randomCases("plain", 14, 9, rng => ({ elements: randomScene(rng) }), hands),
  ...randomCases("groups", 14, 9, rng => ({ elements: randomScene(rng, { groups: true, rotated: true }) }), hands),
  ...randomCases("locked and labels", 14, 9, rng => ({
    elements: randomScene(rng, { locked: true, labels: true, texts: true, notes: true }),
    state: { boxSelectionMode: rng.pick(["contain", "overlap"] as const) },
  }), hands),
  {
    name: "the outer edge of an imported thick stroke",
    setup: () => ({
      elements: [API.createElement({ type: "rectangle", id: "thick", x: 300, y: 200, width: 240, height: 160, strokeWidth: 100 })],
    }),
    async script(r) {
      await r.click(259, 280);
      await r.click(230, 280, { wait: 700 });
    },
  },
];
