/** Deleting, duplicating, copying styles, grouping, selecting all, locking and frames, by their actions and keys. */
import { API } from "../../helpers/api";
import { labelled, moves, randomCases, randomScene, textAt } from "../random";
import { arrow, inOrder, intoGroup, picked, zoo } from "../scenes";

import type { ExcalidrawElement } from "@excalidraw/element/types";
import type { ActionName } from "../../../actions/types";
import type { Case, Recorder } from "../recorder";
import type { Rng, SceneOptions } from "../random";

const { click, box, undo, redo, drag, escape, nudge } = moves;

const run = (...names: ActionName[]) => async (r: Recorder, rng: Rng) => r.action(rng.pick(names));
const scene = (options: SceneOptions) => (rng: Rng) => ({ elements: randomScene(rng, { count: rng.int(4, 9), ...options }) });

const frame = (id: string, more = {}) => API.createElement({ type: "frame", id, x: 100, y: 100, width: 300, height: 250, ...more });
const box_ = (id: string, more = {}) => API.createElement({ type: "rectangle", id, x: 150, y: 150, width: 100, height: 70, ...more });

/** Selects these and runs the actions, one after the other. */
const then = (name: string, elements: () => ExcalidrawElement[], selected: string[], actions: (ActionName | readonly [ActionName, unknown])[], state = {}): Case => ({
  name,
  setup: () => ({ elements: inOrder(elements()), state: { selectedElementIds: picked(...selected), ...state } }),
  script: async r => { for (const one of actions) typeof one === "string" ? await r.action(one) : await r.action(one[0], one[1]); },
});

const inFrame = (more = {}, label = {}) => {
  const [shape, text] = labelled({ id: "box", type: "rectangle", x: 150, y: 150, width: 160, height: 90, frameId: "f", ...more } as any, "Label");
  return [shape!, { ...text!, ...label } as ExcalidrawElement];
};

const pie = (arc: object) => API.createElement({ type: "ellipse", id: "pie", x: 200, y: 200, width: 180, height: 150, arc } as any);

const REMOVE = ["deleteSelectedElements", "undo", "redo"] as const;
const AGAIN = ["duplicateSelection", "duplicateSelection", "undo"] as const;

const deleting: Case[] = [
  then("delete a frame alone", () => [...inFrame(), frame("f")], ["f"], [...REMOVE]),
  then("delete two frames", () => [box_("a", { frameId: "f" }), frame("f"), box_("b", { frameId: "g", x: 520 }), frame("g", { x: 450 })], ["f", "g"], [...REMOVE]),
  then("delete a frame whose label is not in it", () => [...inFrame({}, { frameId: null }), frame("f")], ["f"], [...REMOVE]),
  then("delete a frame and a label", () => [...inFrame({}, { frameId: null }), frame("f")], ["f", "box-label"], [...REMOVE]),
  then("delete a frame and something else", () => [box_("a", { frameId: "f" }), frame("f"), box_("b", { x: 700 }), box_("c", { x: 900 })], ["f", "b"], [...REMOVE]),
  then("delete a frame and one child", () => [box_("a", { frameId: "f" }), box_("b", { frameId: "f", y: 240 }), frame("f")], ["f", "a"], [...REMOVE]),
  then("delete a frame with its children", () => [box_("a", { frameId: "f" }), ...inFrame({ y: 240 }), frame("f")], ["f"], [["deleteSelectedElements", { withFrameChildren: true }], "undo"]),
  then("delete a grouped frame", () => [box_("a", { frameId: "f", groupIds: ["g"] }), frame("f", { groupIds: ["g"] }), box_("b", { x: 700, groupIds: ["g"] })], ["f", "b", "a"], [...REMOVE], { selectedGroupIds: { g: true } }),
  then("delete one of a group being edited", () => [box_("a", { groupIds: ["g"] }), box_("b", { x: 400, groupIds: ["g"] }), box_("c", { x: 700, groupIds: ["g"] })], ["a"], [...REMOVE], { editingGroupId: "g" }),
  then("delete what arrows are bound to", zoo, ["target"], [...REMOVE]),
  then("delete arrows", zoo, ["bound", "elbow"], [...REMOVE]),
  then("delete a labelled box", zoo, ["box"], [...REMOVE]),
  then("delete everything", zoo, ["target", "bound", "elbow", "box", "text", "pie", "image", "line", "pen", "free"], [...REMOVE]),
  then("delete nothing", zoo, [], ["deleteSelectedElements"]),
];

const duplicating: Case[] = [
  then("duplicate a wedge", () => [pie({ start: 5, sweep: 2 })], ["pie"], [...AGAIN]),
  then("duplicate a whole ellipse with a start", () => [pie({ start: 5, sweep: Math.PI * 2 })], ["pie"], [...AGAIN]),
  then("duplicate a frame alone", () => [...inFrame(), frame("f")], ["f"], [...AGAIN]),
  then("duplicate a frame and a child", () => [...inFrame(), frame("f")], ["f", "box"], [...AGAIN]),
  then("duplicate a child", () => [...inFrame(), frame("f")], ["box"], [...AGAIN]),
  then("duplicate a label", () => [...inFrame(), frame("f")], ["box-label"], [...AGAIN]),
  then("duplicate a container whose label is not in the frame", () => [...inFrame({}, { frameId: null }), frame("f")], ["box"], [...AGAIN]),
  then("duplicate two frames and more", () => [frame("f"), frame("g", { x: 500 }), box_("a", { x: 900 })], ["f", "g", "a"], [...AGAIN]),
  then("duplicate a labelled arrow", () => {
    const line = arrow("a", 200, 200, [[0, 0], [250, 120]], { boundElements: [{ id: "t", type: "text" }] });
    return [line, textAt("t", 300, 245, "Label", { containerId: "a", textAlign: "center", verticalAlign: "middle" } as any)];
  }, ["a"], [...AGAIN]),
  then("duplicate a group with a frame", () => [...inFrame({ groupIds: ["A"] }), frame("f", { groupIds: ["A"] }), API.createElement({ type: "ellipse", id: "e", x: 600, y: 200, width: 80, height: 80, groupIds: ["A"] })], ["f", "e"], [...AGAIN]),
  then("duplicate in a group", () => [box_("e", { groupIds: ["B"] }), box_("r", { x: 400, groupIds: ["A", "B"] }), box_("s", { x: 600, groupIds: ["A", "B"] })], ["e"], [...AGAIN], { editingGroupId: "B" }),
  then("duplicate a bound arrow with what it is bound to", zoo, ["target", "bound", "elbow"], [...AGAIN]),
  then("duplicate a bound arrow", zoo, ["bound"], [...AGAIN]),
  then("duplicate on the grid", zoo, ["box", "text"], [...AGAIN], { gridModeEnabled: true }),
  { name: "duplicate by key", setup: () => ({ elements: zoo(), state: { selectedElementIds: picked("box") } }), script: async r => { await r.press("d", { mods: "ctrl" }); await r.press("d", { mods: "ctrl" }); await r.press("Delete"); await r.press("Backspace"); } },
];

const styled = () => inOrder([
  API.createElement({ type: "rectangle", id: "from", x: 150, y: 150, width: 120, height: 80, strokeColor: "#e03131", backgroundColor: "#a5d8ff", fillStyle: "cross-hatch", strokeWidth: 4, strokeStyle: "dashed", roughness: 2, opacity: 60, roundness: { type: 3 } }),
  API.createElement({ type: "rectangle", id: "to", x: 350, y: 150, width: 120, height: 80, groupIds: ["g"] }),
  API.createElement({ type: "diamond", id: "round", x: 500, y: 150, width: 120, height: 80, groupIds: ["g"], strokeColor: "#2f9e44" }),
  API.createElement({ type: "line", id: "line", x: 650, y: 150, width: 100, height: 80, points: [[0, 0], [100, 80]] as any }),
  arrow("arrow", 800, 150, [[0, 0], [100, 80]], { startArrowhead: "bar", endArrowhead: "triangle", strokeStyle: "dotted" }),
  arrow("arrow2", 950, 150, [[0, 0], [100, 80]], {}),
  textAt("text", 150, 300, "some words", { fontSize: 28, strokeColor: "#1971c2", textAlign: "right" } as any),
  textAt("text2", 400, 300, "others", {}),
  ...labelled({ id: "box", type: "rectangle", x: 550, y: 300, width: 200, height: 100, strokeColor: "#f08c00", strokeWidth: 1 }, "In a box"),
  ...labelled({ id: "box2", type: "ellipse", x: 800, y: 300, width: 200, height: 140 }, "Round"),
  API.createElement({ type: "frame", id: "f", x: 150, y: 480, width: 200, height: 150 }),
  API.createElement({ type: "frame", id: "f2", x: 450, y: 480, width: 200, height: 150 }),
  API.createElement({ type: "stickynote", id: "note", x: 700, y: 480, width: 160, height: 160, baseHeight: 160, backgroundColor: "#b2f2bb", strokeColor: "#099268" } as any),
  API.createElement({ type: "stickynote", id: "note2", x: 900, y: 480, width: 160, height: 160, baseHeight: 160 } as any),
  API.createElement({ type: "freedraw", id: "pen", x: 1100, y: 480, width: 90, height: 60, points: [[0, 0], [20, 30], [60, 10], [90, 60]] as any, strokeWidth: 2 }),
]);

const KINDS = ["from", "to", "round", "line", "arrow", "arrow2", "text", "text2", "box", "box2", "f", "f2", "note", "note2", "pen", "box-label"];

const styles: Case[] = KINDS.map((id): Case => ({
  name: `copy the styles of ${id}`,
  setup: () => ({ elements: styled(), state: { selectedElementIds: picked(id) } }),
  script: async r => {
    await r.action("copyStyles");
    for (const ids of [KINDS, ["to", "text2"], ["box2", "arrow2"]]) {
      await r.setState({ selectedElementIds: picked(...ids.map(one => r.h.elements[styled().findIndex(element => element.id === one)]!.id)) as any });
      await r.action("pasteStyles");
    }
    await r.action("undo");
  },
}));
styles.push({
  name: "copy styles by key",
  setup: () => ({ elements: styled(), state: { selectedElementIds: picked("from") } }),
  script: async r => {
    await r.press("c", { mods: "ctrl alt" });
    await r.click(410, 152);
    await r.press("v", { mods: "ctrl alt" });
    await r.press("z", { mods: "ctrl" });
  },
});

const LOCKS: Case["watch"] = r => ({ lockedMultiSelections: Object.keys(r.h.state.lockedMultiSelections).map(r.named).sort() });
const watched = (cases: Case[], watch: Case["watch"]) => cases.map(one => ({ ...one, watch }));

const locking: Case[] = watched([
  then("lock and unlock", zoo, ["box", "target"], ["toggleElementLock", "unlockAllElements", "toggleElementLock", "undo"]),
  then("lock one with a label", zoo, ["box"], ["toggleElementLock", "undo", "redo"]),
  then("lock part of a group", () => [box_("a", { groupIds: ["g"], locked: true }), box_("b", { x: 400, groupIds: ["g"] })], ["a", "b"], ["toggleElementLock", "toggleElementLock", "unlockAllElements"], { selectedGroupIds: { g: true } }),
  then("unlock nothing", zoo, ["box"], ["unlockAllElements"]),
  then("lock by key", zoo, ["box", "text"], []),
  {
    name: "lock with the keyboard and click",
    setup: () => ({ elements: zoo(), state: { selectedElementIds: picked("box", "text") } }),
    script: async r => {
      await r.press("l", { mods: "ctrl shift" });
      await r.click(280, 190);
      await r.action("selectAll");
      await r.click(280, 190, { button: 2 });
      await r.setState({ contextMenu: null });
      await r.press("l", { mods: "ctrl shift" });
    },
  },
], LOCKS);

export const cases: Case[] = [
  ...deleting, ...duplicating, ...styles, ...locking,
  ...randomCases("edit", 9, 8, scene({ groups: true, frames: true, labels: true, texts: true }), [run("deleteSelectedElements"), run("duplicateSelection"), run("duplicateSelection"), run("selectAll"), click, box, box, undo, redo, intoGroup, nudge]),
  ...randomCases("group", 10, 8, scene({ groups: true, frames: true, labels: true, texts: true }), [run("group"), run("group"), run("ungroup"), run("selectAll"), click, box, box, undo, redo, intoGroup]),
  ...watched(randomCases("lock", 9, 8, scene({ groups: true, labels: true, locked: true, frames: true }), [run("toggleElementLock"), run("toggleElementLock"), run("unlockAllElements"), run("selectAll", "group"), click, box, box, undo, redo, drag]), LOCKS),
  ...randomCases("frame actions", 9, 8, scene({ groups: true, frames: true, labels: true, texts: true }), [run("wrapSelectionInFrame"), run("selectAllElementsInFrame"), run("removeAllElementsFromFrame"), run("deleteSelectedElements"), run("updateFrameRendering"), click, click, box, undo, redo, escape]),
];
