import { reseed } from "@excalidraw/common";
import { duplicateElements } from "@excalidraw/element/duplicate";
import { syncInvalidIndices, syncMovedIndices } from "@excalidraw/element/fractionalIndex";
import { arrayToMap } from "@excalidraw/common";
import { getSelectedElements } from "@excalidraw/element/selection";
import { positionElementsOnGrid } from "@excalidraw/element/positionElementsOnGrid";

import { rng, writeFixture } from "./fixture";
import { groupScene } from "./transform-scene";
import { brief, differences, round } from "./text-scene";
import { cut } from "./shape-scene";

const r = rng(31337);
// Ids that count up and a clock that stands still.
process.env.MODE = "test";

const cases = [];
for (let n = 0; n < 150; n++) {
  // Pasted and library elements, which are duplicated whole, are never deleted ones.
  const everything = r.next() < 0.3;
  const all = groupScene(r, { count: [2, 8], frames: [0, 2], deleted: everything ? 0 : 0.08 });
  for (const e of all) if (e.type === "text") Object.assign(e, { width: 50, height: 25 });
  // Labels that came apart from their containers.
  if (r.next() < 0.3) all.splice(r.int(0, all.length - 1), 0, ...all.splice(r.int(0, all.length - 1), 1));
  for (const e of all) e.index = null;
  syncInvalidIndices(all);
  for (const e of all) Object.assign(e, { version: 1, versionNonce: 0 });
  const before = structuredClone(all);
  const at = new Map(all.map((e, i) => [e.id, i]));
  const live = all.filter((e) => !e.isDeleted);
  const preserveFrameChildrenOrder = r.next() < 0.5;
  const randomizeSeed = r.next() < 0.5;
  const chosen = live.filter(() => r.next() < 0.45);
  const editingGroupId = r.pick([null, null, "g1", "g3"]);
  const groups = r.pick([[], [], ["g1"], ["g2"], ["g3"], ["g1", "g4"]]);
  const state = { selectedElementIds: Object.fromEntries(chosen.map((e) => [e.id, true])), editingGroupId, selectedGroupIds: Object.fromEntries(groups.map((g) => [g, true])) } as any;
  const picked = getSelectedElements(live as any, state, { includeBoundTextElement: r.next() < 0.8, includeElementsInFrames: r.next() < 0.8 });
  const ids = picked.map((e) => e.id);
  reseed(1);
  const out = everything
    ? duplicateElements({ type: "everything", elements: all, randomizeSeed, preserveFrameChildrenOrder })
    : duplicateElements({ type: "in-place", elements: all, idsOfElementsToDuplicate: arrayToMap(picked) as any, appState: state, randomizeSeed });
  const copies = structuredClone(out.duplicatedElements);
  const order = out.elementsWithDuplicates.map((e) => at.get(e.id) ?? copies.findIndex((c) => c.id === e.id) + 1000);
  const final = syncMovedIndices(out.elementsWithDuplicates, arrayToMap(out.duplicatedElements));
  cases.push({
    before: before.map(brief), everything, preserveFrameChildrenOrder, randomizeSeed, ids, editingGroupId, groups,
    copies: copies.map(brief), originals: out.duplicatedElements.map((e) => at.get(out.duplicateIdToOrigId.get(e.id)!)), order,
    indices: final.map((e) => e.index), untouched: differences(before, all).length,
  });
}

const grids = [];
for (let n = 0; n < 60; n++) {
  const all = groupScene(r, { count: [1, 9], frames: [0, 1], deleted: 0 });
  // A library item always holds a label together with its container.
  const roots = all.filter((e) => !e.containerId);
  const units = [];
  for (let i = 0; i < roots.length; ) {
    const size = r.next() < 0.5 ? 1 : r.int(1, 3);
    units.push(roots.slice(i, i + size).flatMap((e) => [e, ...all.filter((label) => label.containerId === e.id)]));
    i += size;
  }
  const [x, y] = [cut(r.range(-300, 300)), cut(r.range(-300, 300))];
  const padding = r.pick([50, 50, 12.5]);
  grids.push({ before: all.map(brief), units: units.map((u) => u.map((e) => all.indexOf(e))), center: [x, y], padding, out: positionElementsOnGrid(units as any, x, y, padding).map((e) => [round(e.x), round(e.y)]) });
}
writeFixture("shape", "transform-duplicate", { cases, grids });
