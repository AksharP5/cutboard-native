import { labelled, moves, randomCases, randomScene } from "../random";
import { selecting } from "../texts";

import type { Case } from "../recorder";

const { click, drag, into, escape, undo, redo, box, handle } = moves;

export const cases: Case[] = [
  ...randomCases("inside groups", 26, 9, rng => ({
    elements: randomScene(rng, { groups: true, count: rng.int(5, 11), frames: rng.chance(0.3), labels: rng.chance(0.4) }),
  }), [into, into, into, click, click, drag, escape, undo, redo, box, handle]),
  ...(["group", "ungroup", "replace selection"] as const).map((action): Case => ({
    name: `free the labels, ${action}, then wrap the selection`,
    setup: () => ({
      elements: ["a", "b"].flatMap((id, i) => labelled({
        type: "rectangle", id, x: 200 + 200 * i, y: 200, width: 165, height: 70,
        groupIds: action === "ungroup" ? ["g1"] : [],
      }, "Hello")),
      state: selecting("a", "b"),
    }),
    async script(r) {
      await r.press("w");
      if (action === "group") await r.press("g", { mods: "ctrl" });
      if (action === "ungroup") await r.press("G", { mods: "ctrl shift" });
      if (action === "replace selection") await r.setState({ selectedElementIds: { ...r.h.state.selectedElementIds } });
      await r.press("w");
    },
  })),
];
