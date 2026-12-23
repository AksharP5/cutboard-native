import { arrayToMap } from "@excalidraw/common";
import { Scene } from "@excalidraw/element/Scene";
import * as zindex from "@excalidraw/element/zindex";
import { getCommonBounds } from "@excalidraw/element/bounds";
import { getCursorForResizingElement, getElementWithTransformHandleType, getTransformHandleTypeFromCoords, resizeTest } from "@excalidraw/element/resizeTest";
import { getTransformHandles, hasBoundingBox } from "@excalidraw/element/transformHandles";

import { rng, writeFixture } from "./fixture";
import { silence } from "./arrows-scene";
import { cut, elementMaker, short, TYPES, type AnyElement } from "./shape-scene";
import { complete, groupScene, HANDLES } from "./transform-scene";

const r = rng(90817);
silence();
const desktop = { formFactor: "desktop", userAgent: { isMobileDevice: false } } as any;
const POINTERS = ["mouse", "pen", "touch"] as const;

const make = elementMaker(r, 300);
const handles = [];
for (let n = 0; n < 260; n++) {
  const type = TYPES[n % TYPES.length]!;
  const e = make(type, { locked: r.next() < 0.04 });
  if (r.next() < 0.1) e.width = -e.width;
  if (r.next() < 0.1) e.height = -e.height;
  if (r.next() < 0.1) e.angle = -e.angle;
  if (e.points?.length === 2 && r.next() < 0.3) e.points[1][r.int(0, 1)] = 0;
  const elements = [e];
  if (["rectangle", "arrow"].includes(type) && r.next() < 0.4) {
    const label = make("text", { containerId: e.id, angle: 0, width: 70, height: 25 });
    e.boundElements = [{ type: "text", id: label.id }];
    elements.push(label);
  }
  const map = arrayToMap(elements) as any;
  const pointer = r.pick(POINTERS);
  const zoom = r.pick([0.3, 1, 1, 2.5]);
  const found = getTransformHandles(e, { value: zoom as any }, map, pointer);
  const every = getTransformHandles(e, { value: zoom as any }, map, pointer, {});
  const boxes = HANDLES.flatMap((h) => [...(found[h] ?? [null]), ...(every[h] ?? [null])]).map((x) => (x === null ? "none" : short(x)));
  const cropping = r.next() < 0.2;
  const hits = [];
  for (let k = 0; k < 14; k++) {
    const box = r.pick(Object.values(every).filter(Boolean) as number[][]) ?? [e.x, e.y, 20, 20];
    const p = r.next() < 0.6 ? [box[0]! + box[2]! * r.range(-0.2, 1.2), box[1]! + box[3]! * r.range(-0.2, 1.2)] : [e.x + e.width * r.range(-0.1, 1.1), e.y + e.height * r.pick([0, 1, r.next()])];
    const [x, y] = p.map((v) => cut(v)) as [number, number];
    hits.push([x, y, resizeTest(e, map, { selectedElementIds: { [e.id]: true }, croppingElementId: cropping ? "x" : null } as any, x, y, { value: zoom as any }, pointer, desktop) || ""]);
  }
  handles.push({ elements: elements.map(complete), pointer, zoom, boxes, cropping, hits, cursors: HANDLES.map((h) => getCursorForResizingElement({ element: e, transformHandleType: h })) });
}

const selections = [];
for (let n = 0; n < 60; n++) {
  const all = groupScene(r).filter((e) => !e.isDeleted);
  const map = arrayToMap(all) as any;
  const zoom = { value: r.pick([0.5, 1, 2]) as any };
  const pointer = r.pick(POINTERS);
  const picked = all.filter(() => r.next() < r.pick([0.1, 0.3, 0.6]));
  const selectedElementIds = Object.fromEntries(picked.map((e) => [e.id, true])) as any;
  const b = getCommonBounds(all, map);
  const hits = [];
  for (let k = 0; k < 16; k++) {
    const e = r.pick(all);
    const p = r.next() < 0.5
      ? [r.pick([b[0], b[2], (b[0] + b[2]) / 2]) + r.range(-14, 14) / zoom.value, r.pick([b[1], b[3], (b[1] + b[3]) / 2, b[1] - 16]) + r.range(-14, 14) / zoom.value]
      : [e.x + e.width * r.pick([0, 1]) + r.range(-6, 6), e.y + e.height * r.pick([0, 1]) + r.range(-6, 6)];
    const [x, y] = p.map((v) => cut(v)) as [number, number];
    const grabbed = getElementWithTransformHandleType(all, { selectedElementIds, croppingElementId: null } as any, x, y, zoom, pointer, map, desktop);
    hits.push([x, y, grabbed ? all.indexOf(grabbed.element) : -1, grabbed ? grabbed.transformHandleType : "", getTransformHandleTypeFromCoords(b, x, y, zoom, pointer, desktop) || ""]);
  }
  const editor = (isEditing: boolean, isDragging: boolean) => ({ selectedLinearElement: { isEditing, isDragging } }) as any;
  const boxed = [{ selectedLinearElement: null } as any, editor(false, false), editor(true, false), editor(false, true)].map((state) => hasBoundingBox(picked, state, desktop));
  selections.push({ elements: all.map(complete), picked: picked.map((e) => all.indexOf(e)), zoom: zoom.value, pointer, bounds: b.map(short), hits, boxed });
}
writeFixture("shape", "transform-handles", { handles, selections });

const order = [];
for (let n = 0; n < 220; n++) {
  const all = groupScene(r, { frames: [0, 3], count: [3, 12], deleted: 0.12, types: ["rectangle", "ellipse", "arrow", "text"] });
  const chance = r.pick([0.1, 0.3, 0.6]);
  const picked = all.filter((e) => r.next() < chance);
  if (!picked.length) picked.push(r.pick(all));
  const editing = r.pick([null, null, null, "g1", "g3", "g4"]);
  const state = { selectedElementIds: Object.fromEntries(picked.map((e) => [e.id, true])), editingGroupId: editing } as any;
  const at = new Map(all.map((e, i) => [e.id, i]));
  const change = (move: (elements: AnyElement[], scene: Scene) => readonly AnyElement[]) => {
    const copy = structuredClone(all);
    const scene = new Scene(copy, { skipValidation: true });
    const result = move(copy, scene);
    return [result.map((e) => at.get(e.id)), result.map((e) => at.get(e.frameId) ?? null), result.map((e) => e.version - 1), result.map((e) => e.index)];
  };
  order.push({
    elements: all.map(({ id, type, x, y, width, height, groupIds, frameId, isDeleted, containerId, boundElements, startBinding, endBinding, index, points, elbowed, seed, roundness }) =>
      complete({ id, type, x, y, width, height, groupIds, frameId, isDeleted, containerId, boundElements, startBinding, endBinding, index, points, elbowed, seed, roundness, fontSize: 20, fontFamily: 5, autoResize: true })),
    picked: picked.map((e) => at.get(e.id)), editing,
    changes: [
      change((elements, scene) => zindex.moveOneLeft(elements, state, scene)),
      change((elements, scene) => zindex.moveOneRight(elements, state, scene)),
      change((elements) => zindex.moveAllLeft(elements, state)),
      change((elements) => zindex.moveAllRight(elements, state)),
    ],
  });
}
writeFixture("shape", "transform-order", order);
