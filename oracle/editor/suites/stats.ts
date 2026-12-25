/** The stats panel: what it shows, and typing and dragging in it. */
import { API } from "../../helpers/api";
import { act, fireEvent } from "../../test-utils";
import { components, statsField, statsPanel, statsScene } from "../panels";
import { labelled, moves, randomCases, randomScene, textAt } from "../random";
import { arrow, inOrder, KINDS, picked, styled, zoo } from "../scenes";

import type { ExcalidrawElement } from "@excalidraw/element/types";
import type { AppState } from "../../../types";
import type { Case, Recorder } from "../recorder";
import type { Rng } from "../random";

const { click, box, undo, redo } = moves;
const watch: Case["watch"] = () => statsPanel();
const OPEN = { stats: { open: true, panels: 3 } };

type Property = "x" | "y" | "width" | "height" | "angle" | "arcSweep" | "arcStart" | "fontSize" | "gridStep";

const stats = (r: Recorder, input: { [key: string]: unknown }, play: () => void) => r.step({ do: "stats", ...input }, play);

const edit = (property: Property, text: string) => {
  const { input } = statsField(property);
  input.focus();
  fireEvent.change(input, { target: { value: text } });
  return input;
};
const type = (r: Recorder, property: Property, text: string) =>
  stats(r, { property, text, by: "enter" }, () => { const input = edit(property, text); act(() => { fireEvent.keyDown(input, { key: "Enter" }); }); });
const leave = (r: Recorder, property: Property, text: string) =>
  stats(r, { property, text, by: "blur" }, () => { const input = edit(property, text); act(() => { input.blur(); }); });

/** Drags the label of a field by these steps. */
const drag = async (r: Recorder, property: Property, steps: number[], shift = false) => {
  let x = 500;
  await stats(r, { drag: "start", property }, () => { fireEvent.pointerDown(statsField(property).label, { clientX: x, clientY: 300 }); });
  for (const step of [0, ...steps]) {
    x += step;
    await stats(r, { drag: "move", x, ...(shift && { shift }) }, () => { fireEvent.pointerMove(window, { clientX: x, clientY: 300, shiftKey: shift }); });
  }
  await stats(r, { drag: "end" }, () => { fireEvent.pointerUp(window, { clientX: x, clientY: 300 }); });
};

const about = (name: string, elements: () => ExcalidrawElement[], ids: string[], script: Case["script"], state: Partial<AppState> = {}): Case => ({
  name, watch, script, setup: () => ({ elements: elements(), state: { ...OPEN, selectedElementIds: picked(...ids), ...state } as any }),
});

const has = (property: Property) => components("StatsDragInput").some(({ props }) => props.editable !== false && props.property === property);
const everything = async (r: Recorder) => {
  for (const property of ["gridStep", "x", "y", "width", "height", "angle", "arcSweep", "arcStart", "fontSize"] as const) {
    // A frame that takes in the rest of the selection has no more fields.
    if (has(property)) await type(r, property, property === "fontSize" ? "31.5" : property === "angle" ? "30" : "143.256");
    if (has(property)) await drag(r, property, [7, 12, -30]);
    if (has(property) && property !== "y" && property !== "height") await drag(r, property, [7, 13, -31], true);
  }
  await r.action("undo");
  await r.action("undo");
};

const cropped = () => inOrder([
  API.createElement({ type: "image", id: "image", x: 300, y: 200, width: 200, height: 150, fileId: "file", crop: { x: 100, y: 60, width: 400, height: 300, naturalWidth: 800, naturalHeight: 600 } } as any),
  API.createElement({ type: "image", id: "flipped", x: 700, y: 200, width: 200, height: 150, angle: 0.4, fileId: "file", scale: [-1, -1], crop: { x: 100, y: 60, width: 400, height: 300, naturalWidth: 800, naturalHeight: 600 } } as any),
]);

const framed = () => inOrder([
  API.createElement({ type: "rectangle", id: "in", x: 220, y: 220, width: 100, height: 60, frameId: "f" }),
  ...labelled({ id: "low", type: "rectangle", x: 220, y: 460, width: 120, height: 60 }, "Below"),
  API.createElement({ type: "ellipse", id: "right", x: 540, y: 260, width: 90, height: 70 }),
  API.createElement({ type: "frame", id: "f", x: 200, y: 200, width: 300, height: 200 }),
]);

const grouped = () => inOrder([
  API.createElement({ type: "rectangle", id: "a", x: 200, y: 200, width: 100, height: 80, groupIds: ["g"], angle: 0.5 as any }),
  ...labelled({ id: "b", type: "rectangle", x: 400, y: 260, width: 140, height: 80, groupIds: ["g"] }, "In a group"),
  textAt("t", 250, 400, "grouped", { groupIds: ["g"] } as any),
  API.createElement({ type: "ellipse", id: "c", x: 650, y: 200, width: 100, height: 80 }),
  textAt("u", 650, 400, "free text", {}),
  arrow("line", 800, 200, [[0, 0], [90, 60], [150, 10]]),
]);

const pies = () => inOrder([
  API.createElement({ type: "ellipse", id: "whole", x: 200, y: 200, width: 180, height: 140, boundElements: [{ id: "to", type: "arrow" }] } as any),
  ...labelled({ id: "wedge", type: "ellipse", x: 500, y: 200, width: 180, height: 140, arc: { start: 0.5, sweep: 2 } } as any, "Pie"),
  arrow("to", 200, 500, [[0, 0], [60, -155]], { endBinding: { elementId: "whole", fixedPoint: [0.4, 1.02], mode: "orbit" } }),
]);

const shown: Case[] = [
  ...KINDS.map(id => about(`stats of ${id}`, styled, [id], async r => { await r.wait(0); })),
  ...["target", "bound", "elbow", "pie", "image", "free"].map(id => about(`stats of ${id}`, zoo, [id], async r => { await r.wait(0); })),
  about("stats of a group", grouped, ["a", "b", "t"], async r => { await r.setState({ editingGroupId: "g", selectedGroupIds: {} } as any); }, { selectedGroupIds: { g: true } }),
  about("stats of a frame with its children", framed, ["f", "in"], async r => { await r.wait(0); }),
  about("stats of several", styled, ["from", "to", "round", "text", "box"], async r => { await r.wait(0); }),
  { ...about("the size of the scene", zoo, [], async r => {
    await r.wait(200);
    await r.setState({ gridModeEnabled: true });
    await r.setState({ selectedElementIds: picked(r.h.elements[2]!.id) as any });
    await r.press("ArrowRight");
    await r.press("Delete");
    await r.wait(200);
  }), watch: () => ({ ...statsPanel(), ...statsScene() }) },
  about("folding", zoo, ["box"], async r => {
    for (const i of [0, 1, 0, 1]) await stats(r, { toggle: i ? "element" : "general" }, () => { components("Collapsible")[i]!.props.openTrigger(); });
  }, { gridModeEnabled: true }),
];

const editing: Case[] = [
  ...["from", "line", "arrow", "text", "box", "box2", "f", "note", "pen", "box-label"].map(id => about(`edit ${id}`, styled, [id], everything)),
  ...["target", "bound", "elbow", "pie", "image", "box"].map(id => about(`edit ${id} of all kinds`, zoo, [id], everything)),
  about("edit a group", grouped, ["a", "b", "t"], everything, { selectedGroupIds: { g: true } }),
  about("edit a group and more", grouped, ["a", "b", "t", "c", "u", "line"], everything, { selectedGroupIds: { g: true } }),
  about("edit within a group", grouped, ["a", "b"], everything, { editingGroupId: "g" }),
  about("edit several", styled, ["from", "round", "text", "box", "arrow"], everything),
  about("edit several texts", styled, ["text", "text2", "box"], everything),
  about("edit a frame", framed, ["f"], everything),
  about("edit several with a frame", framed, ["f", "right"], everything),
  about("widen a frame", framed, ["f"], async r => {
    await type(r, "height", "400");
    await drag(r, "width", [60, 60, 60]);
    await type(r, "width", "50");
    await r.action("undo");
  }),
  about("edit a crop", cropped, ["image"], everything, { croppingElementId: "image" }),
  about("edit a turned crop", cropped, ["flipped"], everything, { croppingElementId: "flipped" }),
  about("edit an arc", pies, ["wedge"], everything),
  about("arcs in degrees", pies, ["wedge"], async r => {
    await drag(r, "arcSweep", []);
    await type(r, "arcSweep", "90");
    await type(r, "arcStart", "400");
    await drag(r, "arcSweep", [20, 7], true);
    await type(r, "arcSweep", "");
    await type(r, "arcSweep", "200");
    await drag(r, "arcStart", []);
  }),
  about("edit a whole ellipse", pies, ["whole"], async r => {
    await type(r, "arcSweep", "60");
    await drag(r, "arcSweep", [-20, 80]);
    await type(r, "arcSweep", "0");
    await type(r, "arcSweep", "-20");
    await type(r, "arcSweep", "150");
    await r.action("undo");
  }),
  about("the grid step", zoo, [], async r => {
    await type(r, "gridStep", "8");
    await type(r, "gridStep", "0");
    await type(r, "gridStep", "5000");
    await type(r, "gridStep", "10");
    await drag(r, "gridStep", [9, 16, -8, 3, 5]);
    await drag(r, "gridStep", [9, 16, -40], true);
  }, { gridModeEnabled: true }),
  about("texts that are no number", styled, ["from"], async r => {
    for (const text of ["", " ", "abc", "Infinity", "1e999", "12px", " 40 ", "0x20", "1e2", "150.004", "150.006", "-0"]) await type(r, "x", text);
    for (const text of ["", "abc", "77", "-30", "0"]) await leave(r, "width", text);
    for (const text of ["", "0.5", "-20", "1000"]) await type(r, "height", text);
    for (const text of ["", "370", "-45", "359.999"]) await type(r, "angle", text);
  }),
  about("font sizes that are none", styled, ["text"], async r => { for (const text of ["", "0", "-4", "2", "12.34", "1000"]) await type(r, "fontSize", text); }),
  about("leave a field for another element", styled, ["from"], async r => {
    const next = (id: string) => ({ [r.h.elements[styled().findIndex(element => element.id === id)]!.id]: true as const });
    for (const [property, text, id] of [["x", "500", "to"], ["width", "33", "text"], ["fontSize", "50", "from"], ["y", "abc", "text"], ["angle", "20", "f"]] as const) {
      const to = next(id);
      await stats(r, { property, text, by: "select", next: Object.keys(to).map(r.named) }, () => {
        edit(property, text);
        act(() => { r.h.setState({ selectedElementIds: to }); });
      });
    }
  }),
  about("move what arrows are bound to", zoo, ["target"], async r => {
    await type(r, "x", "655");
    await drag(r, "x", [40, 60]);
    await type(r, "angle", "80");
    await type(r, "width", "240");
  }),
  about("move a bound arrow away", zoo, ["bound"], async r => {
    await type(r, "x", "383");
    await type(r, "x", "300");
    await r.action("undo");
    await type(r, "angle", "3");
    await type(r, "angle", "60");
  }),
];

const PROPERTIES: Property[] = ["x", "y", "width", "height", "angle", "fontSize", "arcSweep", "arcStart"];
const any = (rng: Rng) => {
  const there = components("StatsDragInput").filter(({ props }) => props.editable !== false && PROPERTIES.includes(props.property)).map(({ props }) => props.property as Property);
  return there.length ? rng.pick(there) : null;
};
const typeAny = async (r: Recorder, rng: Rng) => {
  const property = any(rng);
  const value = property === "x" || property === "y" ? rng.range(-50, 900) : property === "fontSize" ? rng.range(5, 60) : property?.startsWith("arc") ? rng.range(0, 100) : rng.range(-20, 400);
  if (property) await (rng.chance(0.7) ? type : leave)(r, property, value.toFixed(rng.int(0, 3)));
};
const dragAny = async (r: Recorder, rng: Rng) => {
  const property = any(rng);
  if (property) await drag(r, property, Array.from({ length: rng.int(1, 3) }, () => rng.int(-80, 80)), rng.chance(0.4));
};
const all = async (r: Recorder) => r.action("selectAll");

export const cases: Case[] = [
  ...shown, ...editing,
  ...randomCases("numbers", 8, 6, rng => ({
    elements: randomScene(rng, { count: rng.int(3, 7), labels: true, texts: true, notes: true, groups: true, frames: true, rotated: true, fractions: true }), state: OPEN,
  }), [typeAny, typeAny, dragAny, dragAny, click, click, box, all, undo, redo]),
].map(one => ({ ...one, watch: one.watch ?? watch }));
