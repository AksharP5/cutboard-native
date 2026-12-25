/** Z-order, aligning, distributing and flipping: by their actions and keys, on everything that can be selected. */
import { API } from "../../helpers/api";
import { moves, randomCases, randomScene, rngOf } from "../random";
import { arrow, inOrder, intoGroup, picked, zoo } from "../scenes";

import type { ActionName } from "../../../actions/types";
import type { Case, Recorder } from "../recorder";
import type { Rng, SceneOptions } from "../random";

export const ARRANGE: ActionName[] = [
  "sendBackward", "bringForward", "sendToBack", "bringToFront", "alignLeft", "alignHorizontallyCentered", "alignRight",
  "alignTop", "alignVerticallyCentered", "alignBottom", "distributeHorizontally", "distributeVertically", "flipHorizontal", "flipVertical",
];

const { click, box, undo, redo, drag, escape } = moves;

const run = (names: ActionName[]) => async (r: Recorder, rng: Rng) => r.action(rng.pick(names));

const scene = (options: SceneOptions) => (rng: Rng) => ({ elements: randomScene(rng, { count: rng.int(4, 10), ...options }) });

const flips: Case[] = [
  ...zoo().filter(element => element.id !== "box-label").map(({ id }): Case => ({
    name: `flip ${id}`,
    setup: () => ({ elements: zoo(), state: { selectedElementIds: picked(id) } }),
    script: async r => { await r.action("flipHorizontal"); await r.action("flipVertical"); await r.press("h", { mods: "shift" }); await r.press("v", { mods: "shift" }); },
  })),
  {
    name: "flip everything",
    setup: () => ({ elements: zoo(), state: { selectedElementIds: picked(...zoo().map(({ id }) => id)) } }),
    script: async r => { await r.action("flipHorizontal"); await r.action("flipVertical"); await r.press("z", { mods: "ctrl" }); await r.action("flipHorizontal"); },
  },
  {
    name: "flip arrows with what they are bound to",
    setup: () => ({ elements: zoo(), state: { selectedElementIds: picked("target", "bound", "elbow") } }),
    script: async r => { await r.action("flipHorizontal"); await r.action("flipVertical"); },
  },
  {
    name: "flip only bound arrows",
    setup: () => ({
      elements: inOrder([
        API.createElement({ type: "rectangle", id: "a", x: 200, y: 200, width: 100, height: 100, boundElements: [{ id: "x", type: "arrow" }, { id: "y", type: "arrow" }] }),
        API.createElement({ type: "rectangle", id: "b", x: 600, y: 300, width: 100, height: 100, boundElements: [{ id: "x", type: "arrow" }] }),
        arrow("x", 305, 250, [[0, 0], [290, 100]], { startArrowhead: "arrow", endArrowhead: "triangle", startBinding: { elementId: "a", fixedPoint: [1.05, 0.5001], mode: "orbit" }, endBinding: { elementId: "b", fixedPoint: [-0.05, 0.5001], mode: "orbit" } }),
        arrow("y", 250, 305, [[0, 0], [0, 200]], { startArrowhead: null, endArrowhead: "bar", startBinding: { elementId: "a", fixedPoint: [0.5001, 1.05], mode: "orbit" } }),
      ]),
      state: { selectedElementIds: picked("x", "y") },
    }),
    script: async r => { await r.action("flipHorizontal"); await r.action("flipVertical"); await r.action("undo"); await r.action("flipVertical"); },
  },
];

const orderKeys: Case = {
  name: "order keys",
  setup: () => ({ elements: randomScene(rngOf(5), { count: 8, groups: true }), state: { selectedElementIds: picked("n2", "n5") } }),
  script: async r => {
    for (const [key, code, mods] of [["]", "BracketRight", "ctrl"], ["[", "BracketLeft", "ctrl"], ["}", "BracketRight", "ctrl shift"], ["{", "BracketLeft", "ctrl shift"]] as const) {
      await r.press(key, { code, mods });
      await r.press(key, { code, mods });
    }
  },
};

const alignKeys: Case = {
  name: "align and distribute keys",
  setup: () => ({ elements: randomScene(rngOf(9), { count: 6, rotated: true }), state: { selectedElementIds: picked("n0", "n2", "n4", "n5") } }),
  script: async r => {
    for (const key of ["ArrowUp", "ArrowLeft", "ArrowDown", "ArrowRight"]) await r.press(key, { mods: "ctrl shift" });
    await r.press("h", { mods: "alt" });
    await r.press("v", { mods: "alt" });
  },
};

export const cases: Case[] = [
  ...flips, orderKeys, alignKeys,
  ...randomCases("order", 20, 9, scene({ groups: true, frames: true, labels: true, texts: true }), [run(ARRANGE.slice(0, 4)), run(ARRANGE.slice(0, 4)), run(ARRANGE.slice(0, 4)), click, box, intoGroup, undo, redo]),
  ...randomCases("align", 20, 8, scene({ groups: true, labels: true, texts: true, notes: true, rotated: true, fractions: true }), [run(ARRANGE.slice(4, 12)), run(ARRANGE.slice(4, 12)), click, box, box, intoGroup, undo, redo]),
  ...randomCases("align in frames", 10, 8, scene({ groups: true, frames: true, labels: true }), [run(ARRANGE.slice(4, 14)), run(ARRANGE.slice(4, 14)), click, box, drag, undo, escape]),
  ...randomCases("flip", 20, 8, scene({ groups: true, frames: true, labels: true, texts: true, notes: true, rotated: true }), [run(ARRANGE.slice(12)), run(ARRANGE.slice(12)), click, box, undo, redo, intoGroup]),
];
