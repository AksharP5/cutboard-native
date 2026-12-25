import { dragPointOnto, drawLine, keyedCases, lineHands, placePoints } from "../lines";
import { syncInvalidIndices } from "@excalidraw/element";

import { API } from "../../helpers/api";
import { moves, randomScene } from "../random";
import type { Case } from "../recorder";

const { undo, redo, drag, handle, nudge, click } = moves;
const arrow = ["arrow"] as const;
const draw = [drawLine(arrow), drawLine(arrow), drawLine(arrow), placePoints(arrow)];
const rectangle = (id: string, x: number, y: number, width: number, height: number, more = {}) => API.createElement({ type: "rectangle", id, x, y, width, height, ...more });

const scripted: Case[] = [
  {
    name: "from a rectangle",
    setup: () => ({ elements: syncInvalidIndices([rectangle("a", 100, 100, 400, 200)]) }),
    async script(r) {
      await r.tool("arrow");
      await r.drag([[200, 200], [700, 200]]);
    },
  },
  {
    name: "binding is off",
    setup: () => ({ elements: syncInvalidIndices([rectangle("a", 100, 100, 400, 200), rectangle("b", 600, 100, 300, 200)]), state: { bindingPreference: "disabled", isBindingEnabled: false } }),
    async script(r) {
      await r.tool("arrow");
      await r.drag([[200, 200], [700, 200]]);
      await r.key("Control", { mods: "ctrl" });
      await r.key("Control", { up: true });
    },
  },
  {
    name: "an elbow arrow with binding off",
    setup: () => ({ elements: syncInvalidIndices([rectangle("a", 900, 500, 200, 120)]), state: { bindingPreference: "disabled", isBindingEnabled: false, isMidpointSnappingEnabled: false, currentItemArrowType: "elbow" } }),
    async script(r) {
      await r.tool("arrow");
      await r.drag([[700, 400], [760, 460]]);
      await r.tool("selection");
      await r.drag([[760, 460], [1010, 570]]);
    },
  },
  {
    name: "Shift holds an elbow arrow off the middle of a side",
    setup: () => ({ elements: syncInvalidIndices([rectangle("a", 600, 300, 200, 200)]), state: { currentItemArrowType: "elbow" } }),
    async script(r) {
      await r.tool("arrow");
      await r.down(480, 392);
      await r.move(596, 397, { mods: "shift" });
      await r.up(596, 397, { mods: "shift" });
    },
  },
  {
    name: "Shift and the grid",
    setup: () => ({ elements: syncInvalidIndices([rectangle("a", 600, 300, 200, 200)]), state: { gridModeEnabled: false, gridSize: 20 } }),
    async script(r) {
      await r.tool("arrow");
      await r.down(300, 333);
      await r.move(596, 347, { mods: "shift" });
      await r.up(596, 347, { mods: "shift" });
    },
  },
  {
    name: "a turned ellipse on the grid",
    setup: () => ({ elements: syncInvalidIndices([API.createElement({ type: "ellipse", id: "a", x: 610, y: 300, width: 240, height: 120, angle: Math.PI / 3 })]), state: { gridModeEnabled: true, gridSize: 20 } }),
    async script(r) {
      await r.tool("arrow");
      await r.drag([[400, 360], [658, 360]]);
    },
  },
];

const hands = [...draw, dragPointOnto, ...lineHands, drag, drag, handle, nudge, click, undo, redo];
export const cases: Case[] = [
  ...scripted,
  ...keyedCases("bind", 20, 10, rng => ({ elements: randomScene(rng, { count: 4 }), state: { currentItemArrowType: rng.pick(["round", "sharp"] as const) } }), hands),
  ...keyedCases("bind turned shapes", 20, 10, rng => ({ elements: randomScene(rng, { count: 4, rotated: true, notes: true, fractions: true }) }), hands),
  ...keyedCases("bind labels and groups", 16, 10, rng => ({ elements: randomScene(rng, { count: 4, labels: true, groups: true }) }), hands),
  ...keyedCases("bind in frames", 16, 10, rng => ({ elements: randomScene(rng, { count: 4, frames: true }) }), hands),
  ...keyedCases("bind on a grid", 10, 10, rng => ({ elements: randomScene(rng, { count: 4 }), state: { gridModeEnabled: true } }), hands),
  ...keyedCases("binding off", 10, 10, rng => ({ elements: randomScene(rng, { count: 4 }), state: { bindingPreference: "disabled" as const, isBindingEnabled: false } }), hands),
];
