import * as el from "@excalidraw/element";

import { TestDocument, type Changes } from "./document";
import type { AnyElement } from "../shape-scene";

const E = el as any;

/** The scenarios of `tests/history.test.tsx` and the visibility cases of `tests/history/delta.test.tsx`, without the UI. */
export const scenarios: Record<string, (doc: TestDocument) => void> = {};

const expect = (doc: TestDocument, undo: number, redo: number, state: Record<string, unknown> = {}) => {
  const got = [doc.history.undoStack.length, doc.history.redoStack.length];
  if (got[0] !== undo || got[1] !== redo) throw new Error(`stacks ${got} instead of ${[undo, redo]}`);
  for (const [path, want] of Object.entries(state)) {
    const [id, key] = path.split(".") as [string, string | undefined];
    const value = key ? doc.get(id)[key] : id === "order" ? doc.elements.map((e) => e.id).join("") : id === "selected" ? Object.keys(doc.state.selectedElementIds).join("") : doc.state[id];
    if (JSON.stringify(value) !== JSON.stringify(want)) throw new Error(`${path} is ${JSON.stringify(value)} instead of ${JSON.stringify(want)}`);
  }
};

let seed = 1;
const element = (type: string, id: string, props: Changes = {}): AnyElement => ({
  id, type, x: 0, y: 0, width: 100, height: 100, angle: 0, strokeColor: "#1e1e1e", backgroundColor: "transparent",
  fillStyle: "solid", strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100, groupIds: [], frameId: null,
  index: null, roundness: null, seed: 1, version: 1, versionNonce: seed++, isDeleted: false, boundElements: null,
  updated: 1, link: null, locked: false, ...props,
});
const rect = (id: string, props: Changes = {}) => element("rectangle", id, props);
const text = (id: string, content: string, props: Changes = {}) =>
  element("text", id, {
    text: content, originalText: content, fontSize: 20, fontFamily: 5, textAlign: "center", verticalAlign: "middle",
    containerId: null, baseFontSize: null, autoResize: true, lineHeight: 1.25, labelPosition: null, height: 25, ...props,
  });
const arrow = (id: string, props: Changes = {}) =>
  element("arrow", id, {
    points: [[0, 0], [100, 0]], height: 0, startBinding: null, endBinding: null, startArrowhead: null,
    endArrowhead: "arrow", elbowed: false, ...props,
  });
const binding = (elementId: string, fixedPoint = [0.5, 1]) => ({ elementId, fixedPoint, mode: "orbit" });
const listed = (id: string, type = "text") => ({ boundElements: [{ id, type }] });
const changed = (doc: TestDocument, changes: Record<string, Changes>, ...more: AnyElement[]) => [
  ...doc.elements.map((e) => (changes[e.id] ? E.newElementWith(e, changes[e.id]) : e)),
  ...more,
];
const twice = (run: () => void) => (run(), run());
/** The user's own edit of elements, with what is selected after it. */
const edit = (doc: TestDocument, changes: Record<string, Changes>, selected?: string[]) => {
  for (const [id, updates] of Object.entries(changes)) doc.mutate(id, updates);
  if (selected) doc.select(...selected);
  doc.commit("IMMEDIATELY");
};
const create = (doc: TestDocument, ...elements: AnyElement[]) => {
  doc.replace([...doc.elements, ...elements]);
  doc.select(...elements.map((e) => e.id));
  doc.commit("IMMEDIATELY");
};
const select = (doc: TestDocument, ...ids: string[]) => {
  doc.select(...ids);
  doc.commit("IMMEDIATELY");
};
const setState = (doc: TestDocument, state: Changes) => {
  doc.state = { ...doc.state, ...state };
  doc.commit("IMMEDIATELY");
};

scenarios["no entry without a change"] = (doc) => {
  doc.commit("IMMEDIATELY");
  doc.update("IMMEDIATELY", [rect("a")]);
  expect(doc, 1, 0);
  doc.update("IMMEDIATELY", doc.elements);
  doc.commit("IMMEDIATELY");
  expect(doc, 1, 0);
};

scenarios["a state change keeps the redo stack, an element change clears it"] = (doc) => {
  create(doc, rect("a"));
  select(doc);
  edit(doc, { a: { x: 10 } }, ["a"]);
  doc.undo();
  setState(doc, { viewBackgroundColor: "#f8f9fa" });
  expect(doc, 3, 1);
  select(doc);
  doc.redo();
  doc.undo();
  doc.undo();
  edit(doc, { a: { x: 20 } });
  if (doc.history.redoStack.length) throw new Error("the redo stack is still there");
};

scenarios["state changes made before a redo survive it"] = (doc) => {
  create(doc, rect("a", { x: 10 }));
  create(doc, rect("b", { x: 20 }));
  doc.undo();
  expect(doc, 1, 1, { selected: "a" });
  setState(doc, { viewBackgroundColor: "#ff0000" });
  expect(doc, 2, 1);
  doc.redo();
  expect(doc, 3, 0, { selected: "b", viewBackgroundColor: "#ff0000" });
  doc.undo();
  doc.undo();
  expect(doc, 1, 2, { viewBackgroundColor: "#ffffff" });
};

scenarios["undo skips selections of deleted elements"] = (doc) => {
  create(doc, rect("a"));
  select(doc);
  select(doc, "a");
  edit(doc, { a: { isDeleted: true } }, []);
  expect(doc, 4, 0);
  doc.undo();
  expect(doc, 3, 1, { selected: "a", "a.isDeleted": false });
  doc.undo();
  doc.undo();
  doc.undo();
  expect(doc, 0, 4, { "a.isDeleted": true });
  for (let i = 0; i < 4; i++) doc.redo();
  expect(doc, 4, 0, { "a.isDeleted": true });
};

scenarios["loading makes no entry, importing makes one"] = (doc) => {
  doc.update("NEVER", [rect("a")], { viewBackgroundColor: "#ff0000" });
  expect(doc, 0, 0);
  doc.undo();
  doc.update("IMMEDIATELY", [...doc.elements, rect("b")], { viewBackgroundColor: "#ffffff" });
  expect(doc, 1, 0);
  doc.undo();
  expect(doc, 0, 1, { viewBackgroundColor: "#ff0000", "b.isDeleted": true });
  doc.redo();
  expect(doc, 1, 0, { viewBackgroundColor: "#ffffff", "b.isDeleted": false });
};

scenarios["name and background are undone"] = (doc) => {
  doc.update("IMMEDIATELY", [rect("a")], { name: "New name", viewBackgroundColor: "#000" });
  doc.undo();
  expect(doc, 0, 1, { name: null, viewBackgroundColor: "#ffffff", "a.isDeleted": true });
  doc.redo();
  expect(doc, 1, 0, { name: "New name", viewBackgroundColor: "#000" });
};

scenarios["editing the points of a line"] = (doc) => {
  create(doc, arrow("a", { points: [[0, 0], [10, 10]], width: 10, height: 10 }));
  doc.editLine("a");
  edit(doc, { a: { points: [[0, 0], [10, 10], [20, 0]] } });
  doc.editLine("a", true);
  doc.commit("IMMEDIATELY");
  edit(doc, { a: { points: [[0, 0], [10, 20], [20, 0]] } });
  doc.editLine("a", false);
  doc.commit("IMMEDIATELY");
  doc.editLine(null);
  doc.commit("IMMEDIATELY");
  expect(doc, 6, 0);
  for (let i = 0; i < 6; i++) doc.undo();
  expect(doc, 0, 6, { selectedLinearElement: null, "a.isDeleted": true });
  for (let i = 0; i < 6; i++) doc.redo();
  expect(doc, 6, 0, { "a.isDeleted": false });
  doc.undo();
  doc.update("NEVER", changed(doc, { a: { isDeleted: true } }));
  doc.undo();
  expect(doc, 0, 6, { selectedLinearElement: null });
  doc.redo();
  expect(doc, 6, 0, { selectedLinearElement: null });
};

scenarios["duplicating groups and editing one"] = (doc) => {
  doc.update("NEVER", [rect("a", { groupIds: ["A"] }), rect("b", { groupIds: ["A"] })]);
  doc.state = { ...doc.state, selectedGroupIds: { A: true } };
  select(doc, "a", "b");
  doc.replace([...doc.elements, rect("c", { groupIds: ["B"], x: 10 }), rect("d", { groupIds: ["B"], x: 10 })]);
  doc.state = { ...doc.state, selectedGroupIds: { B: true } };
  select(doc, "c", "d");
  doc.state = { ...doc.state, editingGroupId: "B", selectedGroupIds: {} };
  select(doc, "c");
  for (let i = 0; i < 3; i++) doc.undo();
  expect(doc, 0, 3, { editingGroupId: null, selectedGroupIds: {} });
  for (let i = 0; i < 3; i++) doc.redo();
  expect(doc, 3, 0, { editingGroupId: "B", selected: "c" });
};

const reorder = (doc: TestDocument, order: string, moved: string) => {
  const next = [...order].map((id) => doc.get(id));
  E.syncMovedIndices(next, new Map([[moved, doc.get(moved)]]));
  doc.replace(next);
  doc.commit("IMMEDIATELY");
};

scenarios["changing the order"] = (doc) => {
  doc.update("NEVER", [rect("a"), rect("b"), rect("c")]);
  select(doc, "b");
  reorder(doc, "bac", "b");
  select(doc, "a");
  reorder(doc, "bca", "a");
  doc.undo();
  expect(doc, 3, 1, { order: "bac" });
  doc.undo();
  doc.undo();
  expect(doc, 1, 3, { order: "abc" });
  doc.redo();
  doc.redo();
  doc.redo();
  expect(doc, 4, 0, { order: "bca" });
};

scenarios["a deleted element holds a restored index"] = (doc) => {
  const [z, y] = [rect("z", { index: "a1V" }), rect("y", { index: "a2" })];
  const [a, b, c] = [rect("a", { index: "a1G" }), rect("b", { index: "a1V" }), rect("c", { index: "a4" })];
  const at = (e: AnyElement, index: string) => E.newElementWith(e, { index });
  const [yBack, zForward] = [at(y, "a0V"), at(z, "a2")];
  doc.update("NEVER", [z, y]);
  doc.update("IMMEDIATELY", [yBack, z]);
  doc.update("IMMEDIATELY", [yBack, a, b, zForward, c]);
  doc.update("IMMEDIATELY", [yBack, at(b, "a0Z"), a, at(c, "a1l"), zForward]);
  expect(doc, 3, 0);
  for (let i = 0; i < 3; i++) doc.undo();
  const live = doc.elements.filter((e) => !e.isDeleted).map((e) => e.id);
  if (live.join("") !== "zy") throw new Error(`order ${live}`);
  for (let i = 0; i < 3; i++) doc.redo();
  expect(doc, 3, 0);
};

scenarios["order changes from outside hide an order change"] = (doc) => {
  doc.update("NEVER", [rect("a"), rect("b"), rect("c")]);
  select(doc, "b");
  reorder(doc, "bac", "b");
  const move = (order: string, id: string, index: string) =>
    doc.update("NEVER", [...order].map((x) => (x === id ? E.newElementWith(doc.get(x), { index }) : doc.get(x))));
  move("cba", "c", "Zy");
  doc.undo();
  expect(doc, 1, 1, { order: "cab", selected: "b" });
  doc.redo();
  expect(doc, 2, 0, { order: "cba" });
  move("acb", "a", "Zx");
  doc.undo();
  expect(doc, 0, 2, { order: "acb", selected: "" });
};

scenarios["order changes from outside without indices"] = (doc) => {
  doc.update("NEVER", [rect("a"), rect("b"), rect("c")]);
  select(doc, "b");
  reorder(doc, "bac", "b");
  doc.update("NEVER", [doc.get("c"), doc.get("b"), doc.get("a")]);
  doc.undo();
  expect(doc, 1, 1, { order: "bca", selected: "b" });
  doc.redo();
  expect(doc, 2, 0, { order: "cba" });
  doc.update("NEVER", [doc.get("b"), doc.get("c"), doc.get("a")]);
  doc.undo();
  expect(doc, 0, 2, { order: "bca", selected: "" });
};

const boundShapes = (doc: TestDocument) => {
  create(doc, rect("r1", { x: -100, y: -50 }), text("t", "ola", { x: -200 }), rect("r2", { x: 100, y: -50 }));
  edit(doc, { r1: listed("t"), t: { containerId: "r1" } }, ["r1"]);
  doc.replace([...doc.elements, arrow("w", { x: 5, points: [[0, 0], [90, 0]], width: 90, startBinding: binding("r1", [1, 0.5001]), endBinding: binding("r2", [0, 0.5001]) })]);
  edit(doc, { r1: { boundElements: [{ id: "t", type: "text" }, { id: "w", type: "arrow" }] }, r2: listed("w", "arrow") }, ["w"]);
};

scenarios["bindings: undoing an arrow"] = (doc) => {
  boundShapes(doc);
  doc.undo();
  expect(doc, 2, 1, { "r1.boundElements": [{ id: "t", type: "text" }], "r2.boundElements": [], "w.isDeleted": true });
  doc.redo();
  expect(doc, 3, 0, { "r2.boundElements": [{ id: "w", type: "arrow" }], "w.isDeleted": false });
};

const remove = (doc: TestDocument, ...ids: string[]) => {
  for (const id of ids) doc.mutate(id, { isDeleted: true });
  E.fixBindingsAfterDeletion(doc.elements, ids.map((id) => doc.get(id)));
  doc.select();
  doc.commit("IMMEDIATELY");
};

scenarios["bindings: deleting an arrow"] = (doc) => {
  boundShapes(doc);
  remove(doc, "w");
  doc.undo();
  expect(doc, 3, 1, { "r2.boundElements": [{ id: "w", type: "arrow" }], "w.isDeleted": false });
  doc.redo();
  expect(doc, 4, 0, { "r2.boundElements": [], "w.isDeleted": true });
};

scenarios["bindings: the whole stack back and forth"] = (doc) => {
  boundShapes(doc);
  twice(() => {
    for (let i = 0; i < 3; i++) doc.undo();
    expect(doc, 0, 3, { "r1.isDeleted": true, "t.isDeleted": true, "w.isDeleted": true });
    for (let i = 0; i < 3; i++) doc.redo();
    expect(doc, 3, 0, { "t.containerId": "r1", "r1.boundElements": [{ id: "t", type: "text" }, { id: "w", type: "arrow" }] });
  });
};

scenarios["bindings: deleting one shape, then both"] = (doc) => {
  boundShapes(doc);
  remove(doc, "r1", "t");
  doc.undo();
  expect(doc, 3, 1, { "t.isDeleted": false, "r1.isDeleted": false });
  if (doc.get("w").startBinding?.elementId !== "r1") throw new Error("not bound again");
  doc.redo();
  doc.undo();
  remove(doc, "r1", "t", "r2");
  doc.undo();
  if (doc.get("w").endBinding?.elementId !== "r2") throw new Error("not bound again");
  doc.redo();
  expect(doc, 4, 0, { "w.startBinding": null, "w.endBinding": null });
};

scenarios["outside: other elements and other properties"] = (doc) => {
  create(doc, rect("a", { x: 10 }));
  doc.update("NEVER", [...doc.elements, rect("b", { strokeColor: "#1971c2" })]);
  doc.undo();
  expect(doc, 0, 1, { "a.isDeleted": true, "b.isDeleted": false });
  doc.redo();
  edit(doc, { a: { backgroundColor: "#ffc9c9" } });
  doc.update("NEVER", changed(doc, { a: { strokeColor: "#ffec99" } }));
  doc.undo();
  expect(doc, 1, 1, { "a.backgroundColor": "transparent", "a.strokeColor": "#ffec99" });
  doc.redo();
  expect(doc, 2, 0, { "a.backgroundColor": "#ffc9c9", "a.strokeColor": "#ffec99" });
};

scenarios["outside: the same property"] = (doc) => {
  create(doc, rect("a", { x: 10 }));
  edit(doc, { a: { backgroundColor: "red" } });
  edit(doc, { a: { backgroundColor: "blue" } });
  doc.undo();
  doc.redo();
  doc.update("NEVER", changed(doc, { a: { backgroundColor: "yellow" } }));
  doc.undo();
  expect(doc, 2, 1, { "a.backgroundColor": "red" });
  doc.update("NEVER", changed(doc, { a: { backgroundColor: "violet" } }));
  doc.redo();
  expect(doc, 3, 0, { "a.backgroundColor": "yellow" });
  doc.undo();
  expect(doc, 2, 1, { "a.backgroundColor": "violet" });
  doc.undo();
  expect(doc, 1, 2, { "a.backgroundColor": "transparent" });
};

scenarios["outside: arrows are redrawn on undo"] = (doc) => {
  const [r, d] = [rect("r", { x: 873, y: 212, width: 157, height: 126 }), element("diamond", "d", { x: 1152, y: 516, width: 124, height: 129 })];
  const points = [[0, 0], [178.9, 0], [178.9, 236.1]];
  const elbow = arrow("w", {
    x: 1035, y: 274.9, width: 178.9, height: 236.1, points, elbowed: true, fixedSegments: null, startIsSpecial: null, endIsSpecial: null,
    startBinding: binding("r", [1.0318471337579618, 0.49920634920634904]), endBinding: binding("d", [0.4991935483870975, -0.03875193720914723]),
  });
  doc.update("IMMEDIATELY", [r, d]);
  doc.update("IMMEDIATELY", changed(doc, { r: listed("w", "arrow"), d: listed("w", "arrow") }, elbow));
  doc.undo();
  doc.update("NEVER", changed(doc, { r: { x: 600, y: 0 } }));
  doc.undo();
  expect(doc, 0, 2, { "w.points": points });
  doc.redo();
  doc.redo();
  expect(doc, 2, 0);
};

scenarios["outside: groups and points"] = (doc) => {
  doc.update("NEVER", [rect("a"), rect("b"), arrow("w", { points: [[0, 0], [10, 10]] })]);
  doc.update("IMMEDIATELY", changed(doc, { a: { groupIds: ["A"] }, b: { groupIds: ["A"] } }));
  doc.update("NEVER", changed(doc, { a: { groupIds: ["A", "B"] }, b: { groupIds: ["A", "B"] } }, rect("c", { groupIds: ["B"] })));
  doc.undo();
  expect(doc, 0, 1, { "a.groupIds": [], "c.groupIds": ["B"] });
  doc.redo();
  expect(doc, 1, 0, { "a.groupIds": ["A", "B"] });
  edit(doc, { w: { points: [[0, 0], [10, 10], [20, 20]] } });
  const outside = [[0, 0], [5, 5], [10, 10], [15, 15], [20, 20]];
  doc.update("NEVER", changed(doc, { w: { points: outside } }));
  doc.undo();
  expect(doc, 1, 1, { "w.points": [[0, 0], [10, 10]] });
  doc.redo();
  expect(doc, 2, 0, { "w.points": outside });
};

scenarios["outside: a deleted element is restored"] = (doc) => {
  create(doc, rect("a", { x: 10 }));
  edit(doc, { a: { isDeleted: true } }, []);
  doc.update("NEVER", changed(doc, { a: { backgroundColor: "yellow", isDeleted: false } }));
  doc.undo();
  expect(doc, 1, 1, { selected: "a", "a.isDeleted": false, "a.backgroundColor": "yellow" });
  doc.undo();
  expect(doc, 0, 2, { selected: "", "a.isDeleted": true });
  doc.redo();
  expect(doc, 1, 1, { selected: "a", "a.isDeleted": false });
  doc.redo();
  expect(doc, 2, 0, { selected: "", "a.isDeleted": false });
};

scenarios["outside: changes of deleted elements are skipped"] = (doc) => {
  create(doc, rect("a", { x: 10 }));
  create(doc, rect("b", { x: 20 }));
  edit(doc, { b: { backgroundColor: "red" } });
  create(doc, rect("c", { x: 30, y: 30 }));
  edit(doc, { c: { x: 50, y: 50 } });
  doc.update("NEVER", changed(doc, { b: { isDeleted: true }, c: { isDeleted: true } }));
  doc.undo();
  expect(doc, 1, 4, { selected: "a", "b.backgroundColor": "transparent", "c.x": 30 });
  doc.redo();
  expect(doc, 5, 0, { selected: "", "b.backgroundColor": "red", "c.x": 50 });
  doc.update("NEVER", changed(doc, { a: { isDeleted: true, backgroundColor: "yellow" } }));
  doc.undo();
  expect(doc, 0, 5);
  doc.redo();
  expect(doc, 5, 0, { "a.isDeleted": true, "a.backgroundColor": "yellow" });
};

scenarios["outside: selections of deleted elements are skipped"] = (doc) => {
  create(doc, rect("a"), rect("b"), rect("c"));
  select(doc, "a");
  select(doc, "b");
  select(doc, "b", "c");
  doc.update("NEVER", changed(doc, { b: { isDeleted: true }, c: { isDeleted: true } }));
  doc.undo();
  expect(doc, 2, 2, { selected: "a" });
  doc.redo();
  expect(doc, 4, 0, { selected: "" });
  doc.undo();
  doc.update("NEVER", changed(doc, { b: { isDeleted: false }, c: { isDeleted: false } }));
  doc.redo();
  expect(doc, 3, 1, { selected: "b" });
  doc.redo();
  expect(doc, 4, 0, { selected: "bc" });
};

scenarios["outside: groups of deleted elements are skipped"] = (doc) => {
  const both = (isDeleted: boolean) => changed(doc, { a: { isDeleted }, b: { isDeleted } });
  doc.update("NEVER", [rect("a", { groupIds: ["A"] }), rect("b", { groupIds: ["A"] })]);
  doc.state = { ...doc.state, selectedGroupIds: { A: true } };
  select(doc, "a", "b");
  doc.update("NEVER", both(true));
  doc.undo();
  expect(doc, 0, 1, { selectedGroupIds: {} });
  doc.redo();
  expect(doc, 1, 0, { selectedGroupIds: {} });
  doc.undo();
  doc.update("NEVER", both(false));
  doc.redo();
  expect(doc, 1, 0, { selectedGroupIds: { A: true } });
  doc.state = { ...doc.state, editingGroupId: "A", selectedGroupIds: {} };
  select(doc, "b");
  doc.state = { ...doc.state, editingGroupId: null };
  select(doc);
  doc.update("NEVER", both(true));
  doc.undo();
  expect(doc, 0, 3, { editingGroupId: null });
  doc.redo();
  expect(doc, 3, 0, { editingGroupId: null });
  doc.update("NEVER", both(false));
  doc.undo();
  expect(doc, 2, 1, { editingGroupId: "A" });
};

scenarios["outside: changes during a drag"] = (doc) => {
  create(doc, rect("a", { x: 10 }));
  create(doc, rect("b", { x: 30 }));
  select(doc, "a", "b");
  const drag = (x: number) => {
    doc.mutate("a", { x: 10 + x });
    doc.mutate("b", { x: 30 + x });
  };
  drag(20);
  doc.commit("EVENTUALLY");
  doc.update("NEVER", [...doc.elements, rect("c", { strokeColor: "blue" })]);
  drag(40);
  doc.commit("EVENTUALLY");
  drag(80);
  doc.commit("IMMEDIATELY");
  expect(doc, 4, 0);
  doc.undo();
  expect(doc, 3, 1, { "a.x": 10, "b.x": 30, "c.isDeleted": false, selected: "ab" });
  for (let i = 0; i < 3; i++) doc.undo();
  expect(doc, 0, 4, { "a.isDeleted": true, "b.isDeleted": true, "c.isDeleted": false });
  for (let i = 0; i < 4; i++) doc.redo();
  expect(doc, 4, 0, { "a.x": 90, "b.x": 110 });
};

scenarios["outside: changes while drawing"] = (doc) => {
  const stroke = element("freedraw", "f", { points: [[0, 0]], pressures: [], simulatePressure: true, strokeOptions: { variability: "variable", streamline: 0.5 } });
  doc.replace([stroke]);
  doc.commit("EVENTUALLY");
  doc.mutate("f", { points: [[0, 0], [20, 20]] });
  doc.commit("EVENTUALLY");
  doc.update("NEVER", [...doc.elements, rect("a")]);
  doc.mutate("f", { points: [[0, 0], [20, 20], [50, 50]] });
  doc.commit("IMMEDIATELY");
  doc.undo();
  expect(doc, 0, 1, { "f.isDeleted": true, "a.isDeleted": false });
  doc.redo();
  expect(doc, 1, 0, { "f.isDeleted": false });
};

const container = () => rect("c", { x: 10, y: 10 });
const label = () => text("t", "que pasa", { x: 15, y: 15, width: 72 });
const bind = { c: listed("t"), t: { containerId: "c" } };

scenarios["labels: no conflict"] = (doc) => {
  doc.update("NEVER", [container(), label()]);
  doc.update("IMMEDIATELY", changed(doc, bind));
  doc.undo();
  doc.update("NEVER", changed(doc, { c: { x: 20 }, t: { x: 20 } }));
  twice(() => {
    doc.redo();
    expect(doc, 1, 0, { "c.boundElements": listed("t").boundElements, "t.containerId": "c" });
    doc.undo();
    expect(doc, 0, 1, { "c.boundElements": [], "t.containerId": null });
  });
};

scenarios["labels: the container got another label"] = (doc) => {
  doc.update("NEVER", [container(), label()]);
  doc.update("IMMEDIATELY", changed(doc, bind));
  doc.undo();
  doc.update("NEVER", [E.newElementWith(doc.get("c"), listed("r")), text("r", "ola", { containerId: "c" }), doc.get("t")]);
  twice(() => {
    doc.redo();
    expect(doc, 1, 0, { "c.boundElements": listed("t").boundElements, "r.containerId": null, "t.containerId": "c" });
    doc.undo();
    expect(doc, 0, 1, { "c.boundElements": listed("r").boundElements, "r.containerId": "c", "t.containerId": null });
  });
};

scenarios["labels: the label got another container"] = (doc) => {
  doc.update("NEVER", [container(), label()]);
  doc.update("IMMEDIATELY", changed(doc, bind));
  doc.undo();
  doc.update("NEVER", [doc.get("c"), rect("r", { x: 100, width: 50, ...listed("t") }), E.newElementWith(doc.get("t"), { containerId: "r" })]);
  twice(() => {
    doc.redo();
    expect(doc, 1, 0, { "c.boundElements": listed("t").boundElements, "r.boundElements": [], "t.containerId": "c" });
    doc.undo();
    expect(doc, 0, 1, { "c.boundElements": [], "r.boundElements": listed("t").boundElements, "t.containerId": "r" });
  });
};

scenarios["labels: added from outside to a container"] = (doc) => {
  doc.update("IMMEDIATELY", [container()]);
  doc.update("NEVER", changed(doc, bind, { ...label(), containerId: "c" }));
  twice(() => {
    doc.undo();
    expect(doc, 0, 1, { "c.boundElements": listed("t").boundElements, "c.isDeleted": true, "t.containerId": null });
    doc.redo();
    expect(doc, 1, 0, { "c.boundElements": listed("t").boundElements, "t.containerId": "c" });
  });
};

scenarios["labels: a container added from outside"] = (doc) => {
  doc.update("IMMEDIATELY", [label()]);
  doc.update("NEVER", [rect("c", { x: 10, y: 10, ...listed("t") }), E.newElementWith(doc.get("t"), { containerId: "c" })]);
  twice(() => {
    doc.undo();
    expect(doc, 0, 1, { "c.boundElements": [], "t.containerId": "c", "t.isDeleted": true });
    doc.redo();
    expect(doc, 1, 0, { "c.boundElements": listed("t").boundElements, "t.containerId": "c" });
  });
};

scenarios["labels: a newer label stays when the container comes back"] = (doc) => {
  doc.update("IMMEDIATELY", [container()]);
  doc.update("NEVER", changed(doc, bind, { ...label(), containerId: "c" }));
  doc.undo();
  doc.update("NEVER", changed(doc, { c: { ...listed("r"), isDeleted: false } }, text("r", "ola", { containerId: "c" })));
  twice(() => {
    doc.redo();
    expect(doc, 1, 0, { "c.boundElements": listed("r").boundElements, "t.containerId": null, "r.containerId": "c" });
    doc.undo();
    expect(doc, 0, 1, { "t.containerId": null, "r.containerId": "c" });
  });
};

scenarios["labels: a newer label stays when the older comes back"] = (doc) => {
  doc.update("IMMEDIATELY", [label()]);
  doc.update("NEVER", [rect("c", { x: 10, y: 10, ...listed("t") }), E.newElementWith(doc.get("t"), { containerId: "c" })]);
  doc.undo();
  doc.update("NEVER", changed(doc, { c: listed("r") }, text("r", "ola", { containerId: "c" })));
  twice(() => {
    doc.redo();
    expect(doc, 1, 0, { "c.boundElements": listed("r").boundElements, "t.containerId": null, "r.containerId": "c" });
    doc.undo();
    expect(doc, 0, 1, { "c.boundElements": listed("r").boundElements, "t.isDeleted": true, "r.containerId": "c" });
  });
};

scenarios["labels: deleted from outside"] = (doc) => {
  doc.update("IMMEDIATELY", [container()]);
  doc.update("NEVER", changed(doc, bind, { ...label(), containerId: "c", isDeleted: true }));
  twice(() => {
    doc.undo();
    expect(doc, 0, 1, { "c.isDeleted": true, "t.containerId": "c" });
    doc.redo();
    expect(doc, 1, 0, { "c.boundElements": [], "t.containerId": "c" });
  });
};

scenarios["labels: the container was deleted from outside"] = (doc) => {
  doc.update("IMMEDIATELY", [label()]);
  doc.update("NEVER", [rect("c", { ...listed("t"), isDeleted: true }), E.newElementWith(doc.get("t"), { containerId: "c" })]);
  twice(() => {
    doc.undo();
    expect(doc, 0, 1, { "t.containerId": "c", "t.isDeleted": true });
    doc.redo();
    expect(doc, 1, 0, { "c.boundElements": listed("t").boundElements, "t.containerId": null });
  });
};

scenarios["labels: redrawn when the container moves"] = (doc) => {
  doc.update("NEVER", [container()]);
  doc.update("IMMEDIATELY", changed(doc, { c: { x: 200, y: 200, angle: 1.5 } }));
  doc.undo();
  doc.update("NEVER", changed(doc, bind, { ...label(), containerId: "c" }));
  doc.redo();
  expect(doc, 1, 0, { "t.angle": 1.5 });
  doc.undo();
  expect(doc, 0, 1, { "t.angle": 0 });
  doc.redo();
};

scenarios["labels: put back into the container"] = (doc) => {
  doc.update("NEVER", [label()]);
  doc.update("IMMEDIATELY", changed(doc, { t: { x: 205, y: 205, angle: 1.5 } }));
  doc.undo();
  doc.update("NEVER", [rect("c", { x: 10, y: 10, ...listed("t") }), E.newElementWith(doc.get("t"), { containerId: "c" })]);
  doc.redo();
  expect(doc, 1, 0, { "t.angle": 0 });
  doc.undo();
  expect(doc, 0, 1, { "t.angle": 0 });
};

/** An arrow between two rectangles, bound in two entries. */
const bindArrow = (doc: TestDocument) => {
  doc.update("IMMEDIATELY", [rect("r1", { x: -100, y: -50 }), rect("r2", { x: 100, y: -50 })]);
  create(doc, arrow("w"));
  edit(doc, { r1: listed("w", "arrow"), w: { startBinding: binding("r1", [1, 0.5001]) } });
  edit(doc, { r2: listed("w", "arrow"), w: { endBinding: binding("r2", [0, 0.5001]) } });
  doc.undo();
  doc.undo();
  expect(doc, 2, 2, { "r1.boundElements": [], "w.startBinding": null, "w.endBinding": null });
};

scenarios["arrows: no conflict"] = (doc) => {
  bindArrow(doc);
  doc.update("NEVER", changed(doc, { r1: { x: 150 }, r2: { x: 150 }, w: { x: 150 } }));
  twice(() => {
    doc.redo();
    doc.redo();
    expect(doc, 4, 0, { "r1.boundElements": listed("w", "arrow").boundElements, "r2.boundElements": listed("w", "arrow").boundElements });
    doc.undo();
    doc.undo();
    expect(doc, 2, 2, { "r1.boundElements": [], "r2.boundElements": [], "w.startBinding": null, "w.endBinding": null });
  });
};

scenarios["arrows: bound elsewhere from outside"] = (doc) => {
  bindArrow(doc);
  doc.update("NEVER", changed(doc, { r2: { boundElements: [] }, w: { endBinding: binding("q", [0.5001, 1]) } }, rect("q", { x: 100, width: 50, ...listed("w", "arrow") })));
  twice(() => {
    doc.redo();
    doc.redo();
    expect(doc, 4, 0, { "r2.boundElements": listed("w", "arrow").boundElements, "q.boundElements": [] });
    if (doc.get("w").endBinding.elementId !== "r2") throw new Error("not bound again");
    doc.undo();
    doc.undo();
    expect(doc, 2, 2, { "r1.boundElements": [], "q.boundElements": listed("w", "arrow").boundElements, "w.startBinding": null });
    if (doc.get("w").endBinding.elementId !== "q") throw new Error("not bound to the other");
  });
};

scenarios["arrows: added from outside to shapes"] = (doc) => {
  doc.update("IMMEDIATELY", [rect("r1", { x: -100, y: -50 }), rect("r2", { x: 100, y: -50 })]);
  const both = listed("w", "arrow");
  doc.update("NEVER", [arrow("w", { startBinding: binding("r1", [1, 0.5]), endBinding: binding("r2") }), ...changed(doc, { r1: both, r2: both })]);
  twice(() => {
    doc.undo();
    expect(doc, 0, 1, { "w.startBinding": null, "w.endBinding": null, "r1.isDeleted": true });
    doc.redo();
    expect(doc, 1, 0, { "r1.boundElements": both.boundElements });
    if (doc.get("w").startBinding.elementId !== "r1") throw new Error("not bound again");
  });
};

scenarios["arrows: shapes added from outside"] = (doc) => {
  doc.update("IMMEDIATELY", [arrow("w")]);
  const both = listed("w", "arrow");
  doc.update("NEVER", changed(doc, { w: { startBinding: binding("r1"), endBinding: binding("r2", [1, 0.5]) } }, rect("r1", { x: -100, y: -50, ...both }), rect("r2", { x: 100, y: -50, ...both })));
  twice(() => {
    doc.undo();
    expect(doc, 0, 1, { "r1.boundElements": [], "r2.boundElements": [], "w.isDeleted": true });
    doc.redo();
    expect(doc, 1, 0, { "r1.boundElements": both.boundElements, "r2.boundElements": both.boundElements });
  });
};

scenarios["arrows: a shape was moved from outside"] = (doc) => {
  boundShapes(doc);
  doc.undo();
  doc.update("NEVER", changed(doc, { r2: { x: 500, y: -500 } }));
  doc.redo();
  const [x, y] = doc.get("w").points[1];
  if (Math.round(x / 100) !== 5 || Math.round(y / 100) !== -4) throw new Error(`the arrow ends at ${x}, ${y}`);
  doc.undo();
};

scenarios["frames: deleted from outside"] = (doc) => {
  doc.update("NEVER", [element("frame", "f", { width: 500, name: null })]);
  doc.update("IMMEDIATELY", [rect("a", { x: 10, y: 10 }), doc.get("f")]);
  doc.update("IMMEDIATELY", changed(doc, { a: { frameId: "f" } }));
  doc.undo();
  expect(doc, 1, 1, { "a.frameId": null });
  doc.redo();
  expect(doc, 2, 0, { "a.frameId": "f" });
  doc.undo();
  doc.undo();
  doc.update("NEVER", changed(doc, { f: { isDeleted: true } }));
  doc.redo();
  doc.redo();
  expect(doc, 2, 0, { "a.frameId": null, "f.isDeleted": true });
};

/** Deletes the label of a container and undoes that; an entry that shows nothing is passed over. */
const deleteLabel = (type: string, content: string, visible: boolean) => (doc: TestDocument) => {
  const own = type === "arrow" ? arrow("c", { points: [[0, 0], [250, 0]], width: 250 }) : element(type, "c", { width: 250, height: 250, ...(type === "stickynote" ? { baseHeight: 250 } : {}) });
  doc.update("NEVER", [rect("a"), { ...own, ...listed("t") }, text("t", content, { containerId: "c", width: 0 })]);
  edit(doc, { a: { x: 10 } });
  edit(doc, { c: { boundElements: [] }, t: { isDeleted: true } });
  doc.undo();
  if (visible) expect(doc, 1, 1, { "t.isDeleted": false });
  else expect(doc, 0, 2, { "t.isDeleted": false, "a.x": 0 });
  doc.redo();
  doc.redo();
  expect(doc, 2, 0, { "t.isDeleted": true });
};
scenarios["visibility: an empty label on a rectangle"] = deleteLabel("rectangle", "", false);
scenarios["visibility: an empty label on a sticky note"] = deleteLabel("stickynote", "", false);
scenarios["visibility: a label"] = deleteLabel("stickynote", "hello", true);
scenarios["visibility: an empty label on an arrow"] = deleteLabel("arrow", "", true);

scenarios["visibility: an empty label makes its container grow"] = (doc) => {
  doc.update("NEVER", [rect("a"), rect("c", { width: 20, height: 10, ...listed("t") }), text("t", "", { containerId: "c", width: 0 })]);
  edit(doc, { a: { x: 10 } });
  edit(doc, { c: { boundElements: [] }, t: { isDeleted: true } });
  doc.undo();
  expect(doc, 1, 1, { "t.isDeleted": false });
  if (doc.get("c").height <= 10) throw new Error("the container is as it was");
};

scenarios["visibility: a layout change of a neighbour"] = (doc) => {
  const outer = rect("c", { width: 250, height: 250, ...listed("t") });
  doc.update("NEVER", [rect("a"), outer, text("t", "hello", { containerId: "c", x: -100, y: -100 }), rect("r", listed("w", "arrow")), arrow("w", { x: 300, y: 50, startBinding: binding("r", [1, 0.5]) })]);
  edit(doc, { a: { x: 10 } });
  edit(doc, { c: { version: 9 } });
  doc.undo();
  expect(doc, 1, 1);
  edit(doc, { r: { version: 9 } });
  doc.undo();
  expect(doc, 1, 1);
};

scenarios["visibility: the bindings of an empty text"] = (doc) => {
  doc.update("NEVER", [rect("a"), text("t", "", listed("w", "arrow")), arrow("w", { startBinding: binding("t", [1, 0.5]) })]);
  edit(doc, { a: { x: 10 } });
  edit(doc, { t: { isDeleted: true, boundElements: [] }, w: { startBinding: null } });
  doc.undo();
  expect(doc, 1, 1, { "t.isDeleted": false });
};

scenarios["an element taken out of the scene comes back from the snapshot"] = (doc) => {
  doc.update("NEVER", [rect("a"), rect("b"), rect("c")]);
  edit(doc, { b: { x: 10 } });
  doc.update("NEVER", [doc.get("a"), doc.get("c")]);
  doc.undo();
  doc.redo();
  edit(doc, { a: { isDeleted: true } });
  doc.update("NEVER", [doc.get("c")]);
  doc.undo();
  expect(doc, 1, 1, { "a.isDeleted": false, order: "ac" });
};

scenarios["collisions: indices taken by others"] = (doc) => {
  doc.update("NEVER", [rect("c", { index: "a1" }), rect("a", { index: "a2" }), rect("b", { index: "a3", isDeleted: true })]);
  doc.update("IMMEDIATELY", changed(doc, { a: { index: "a4" }, b: { index: "a5" } }));
  doc.update("NEVER", changed(doc, { c: { index: "a3" } }));
  doc.undo();
  doc.redo();
  doc.update("NEVER", [doc.get("c"), doc.get("a"), rect("d", { index: "a4V" }), doc.get("b")]);
  doc.undo();
  doc.redo();
  expect(doc, 1, 0);
};

scenarios["visibility: equal points count as a change, an equal color does not"] = (doc) => {
  const points = [[0, 0], [50, 50]];
  doc.update("NEVER", [rect("a"), arrow("w", { points })]);
  edit(doc, { a: { x: 10 } });
  edit(doc, { w: { points: [[0, 0], [90, 90]] } });
  doc.update("NEVER", changed(doc, { w: { points, width: 100, height: 0 } }));
  doc.undo();
  expect(doc, 1, 1, { "a.x": 10 });
  edit(doc, { a: { strokeColor: "red" } });
  doc.update("NEVER", changed(doc, { a: { strokeColor: "#1e1e1e" } }));
  doc.undo();
  expect(doc, 0, 2, { "a.x": 0 });
};

scenarios["visibility: an empty label that its arrow lists all along"] = (doc) => {
  doc.update("NEVER", [rect("a"), arrow("w", listed("t")), text("t", "", { containerId: "w" })]);
  edit(doc, { a: { x: 10 } });
  edit(doc, { t: { isDeleted: true } });
  doc.undo();
  expect(doc, 1, 1, { "a.x": 10, "t.isDeleted": false });
};

/** Lists an empty label and undoes that, which only an arrow shows. */
const listLabel = (owner: AnyElement, undo: number) => (doc: TestDocument) => {
  doc.update("NEVER", [rect("a"), owner, text("t", "", { boundElements: [{ id: "x", type: "arrow" }] })]);
  edit(doc, { a: { x: 10 } });
  edit(doc, { w: listed("t") });
  doc.undo();
  expect(doc, undo, 2 - undo);
};
scenarios["visibility: listing an empty label on an arrow"] = listLabel(arrow("w"), 1);
scenarios["visibility: listing an empty label on a rectangle"] = listLabel(rect("w"), 0);

scenarios["visibility: a deleted label that gets text"] = (doc) => {
  doc.update("NEVER", [rect("a"), rect("w", listed("t")), text("t", "", { containerId: "w", isDeleted: true })]);
  edit(doc, { a: { x: 10 } });
  edit(doc, { t: { text: "hello", originalText: "hello" } });
  doc.undo();
  expect(doc, 0, 2, { "a.x": 0, "t.text": "" });
};
