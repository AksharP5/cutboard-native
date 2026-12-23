import type { Case } from "../recorder";

export const cases: Case[] = [
  {
    name: "draw a rectangle, move it, undo and redo",
    async script(r) {
      await r.tool("rectangle");
      await r.drag([[100, 100], [150, 120], [200, 150]]);
      await r.drag([[150, 100], [160, 110], [180, 140]]);
      await r.press("z", { mods: "ctrl" });
      await r.press("z", { mods: "ctrl" });
      await r.press("z", { mods: "ctrl shift" });
    },
  },
];
