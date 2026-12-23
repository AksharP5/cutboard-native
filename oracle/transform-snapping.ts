import { arrayToMap } from "@excalidraw/common";
import * as snapping from "@excalidraw/excalidraw/snapping";
import { getCommonBounds } from "@excalidraw/element/bounds";
import { getSelectedElements } from "@excalidraw/element/selection";

import { rng, writeFixture } from "./fixture";
import { silence } from "./arrows-scene";
import { cut, elementMaker, short, slim, type AnyElement } from "./shape-scene";
import { complete, groupScene, HANDLES } from "./transform-scene";

const r = rng(55219);
silence();

/** Rows and columns of shapes, so that many points and gaps are equally close. */
function lattice() {
  const make = elementMaker(r, 10);
  const step = r.pick([50, 60, 84.5]);
  const all: AnyElement[] = [];
  for (let x = 0; x < r.int(3, 5); x++) {
    for (let y = 0; y < r.int(2, 5); y++) {
      if (r.next() < 0.25) continue;
      const size = () => r.pick([20, 30, 30, 40, 23, 27.5, 35]);
      const shift = () => r.pick([0, 0, 0, 0.25, 3]);
      all.push(make(r.pick(["rectangle", "rectangle", "ellipse", "diamond", "image"] as const), {
        x: x * step + shift() - 90, y: y * step + shift() - 70, width: size(), height: size(), angle: r.next() < 0.85 ? 0 : cut(r.range(0, 6), 4),
        groupIds: r.pick([[], [], [], [], ["a"], ["b"]]),
      }));
    }
  }
  if (!all.length) all.push(make("rectangle", { angle: 0 }));
  return all;
}

const lines = (list: snapping.SnapLine[]) => list.map((l) => [l.type, "direction" in l ? l.direction : "", l.points.flat().map((x) => short(x))]);
const result = (x: { snapLines: snapping.SnapLine[] } & Record<string, any>) => {
  const offset = x.snapOffset ?? x.originOffset;
  return [short(offset.x), short(offset.y), lines(x.snapLines)];
};

const cases = [];
for (let n = 0; n < 150; n++) {
  const even = r.next() < 0.7;
  const all = (even ? lattice() : groupScene(r, { area: 180, count: [3, 9], elbows: false })).filter((e) => !e.isDeleted);
  const map = arrayToMap(all) as any;
  for (const e of all) if (e.frameId && !map.has(e.frameId)) e.frameId = null;
  const zoom = r.pick([0.5, 1, 1, 1, 2]);
  const lasso = r.next() < 0.1;
  const state = {
    scrollX: cut(r.range(80, 260)), scrollY: cut(r.range(80, 260)), zoom: { value: zoom }, width: 420, height: 400, offsetLeft: 0, offsetTop: 0,
    selectedElementIds: {}, selectedGroupIds: {}, editingGroupId: null, activeTool: { type: lasso ? "lasso" : "selection" },
    selectedElementsAreBeingDragged: r.next() < 0.5, objectsSnapModeEnabled: r.next() < 0.85, gridModeEnabled: r.next() < 0.3,
  } as any;
  const event = { ctrlKey: state.objectsSnapModeEnabled ? r.next() < 0.05 : r.next() < 0.8, metaKey: false } as any;
  const app = { state, props: {}, scene: { getNonDeletedElementsMap: () => map } } as any;
  const chosen = r.next() < 0.6 ? [r.pick(all)] : all.filter(() => r.next() < 0.35);
  state.selectedElementIds = Object.fromEntries(chosen.map((e) => [e.id, true]));
  const selected = getSelectedElements(all, state) as AnyElement[];
  snapping.SnapCache.setVisibleGaps(snapping.getVisibleGaps(all, selected as any, state, map));
  snapping.SnapCache.setReferenceSnapPoints(snapping.getReferenceSnapPoints(all, selected as any, state, map));
  const at = (e: AnyElement) => all.indexOf(e);
  const others = all.filter((e) => !selected.includes(e));

  const near = () => {
    // Towards lining up with something, or between or past two others.
    if (!selected.length || !others.length || r.next() < 0.15) return [cut(r.range(-90, 90)), cut(r.range(-90, 90))];
    const b = getCommonBounds(selected as any, map);
    const [p, q] = [getCommonBounds([r.pick(others)], map), getCommonBounds([r.pick(others)], map)];
    const along = (k: 0 | 1) => {
      const [lo, hi] = [b[k], b[k + 2]!];
      const gap = Math.abs(q[k] - p[k + 2]!);
      const target = r.next() < 0.6
        ? r.pick([(p[k + 2]! + q[k]) / 2 - (lo + hi) / 2, q[k + 2]! + gap - lo, p[k] - gap - hi])
        : r.pick([p[k] - lo, p[k] - hi, p[k + 2]! - lo, p[k + 2]! - hi]);
      return target + r.pick([0, 0, r.range(-7, 7), r.range(-20, 20)]) / zoom;
    };
    // Beside the first of them, where the gap to the next is.
    const beside = (k: 0 | 1) => r.range(p[k] - b[k + 2]!, p[k + 2]! - b[k]);
    return r.pick([() => [along(0), along(1)], () => [along(0), beside(1)], () => [beside(0), along(1)]])();
  };
  const drags = [];
  for (let k = 0; k < 10; k++) {
    const offset = near().map((x) => cut(x, 4));
    const moved = { x: offset[0]!, y: offset[1]! };
    const out = snapping.snapDraggedElements(all, moved, app, event, map);
    drags.push([offset, [moved.x, moved.y], result(out)]);
  }
  const resizes = [];
  for (let k = 0; k < 6 && selected.length; k++) {
    const handle = k ? r.pick(HANDLES) : null;
    const [dx, dy] = near().map((x) => cut(x, 4)) as [number, number];
    const [mx, my] = r.next() < 0.5 ? [dx, dy] : [Math.round(dx), Math.round(dy)];
    const latest = selected.map((e) => ({ ...e, x: e.x + mx, y: e.y + my, version: 2 }));
    resizes.push([handle ?? "", [dx, dy], [mx, my], result(snapping.snapResizingElements(latest as any, selected as any, app, event, { x: dx, y: dy }, handle ?? false))]);
  }
  const news = [];
  for (let k = 0; k < 4; k++) {
    const e = r.pick(all);
    const o = r.pick(all);
    const [origin, offset] = [[e.x, e.y], [o.x - e.x + r.range(-9, 9), o.y - e.y + r.range(-9, 9)].map((x) => cut(x))] as [number[], number[]];
    news.push([at(e), origin, offset, result(snapping.snapNewElement(e, app, event, { x: origin[0]!, y: origin[1]! }, { x: offset[0]!, y: offset[1]! }, map))]);
  }
  const pointers = [];
  for (let k = 0; k < 5; k++) {
    const e = r.pick(all);
    const p = [e.x + r.pick([0, e.width / 2, e.width]) + r.range(-12, 12), e.y + r.pick([0, e.height / 2, e.height]) + r.range(-12, 12)].map((x) => cut(x));
    pointers.push([p, result(snapping.getSnapLinesAtPointer(all, app, { x: p[0]!, y: p[1]! }, event, map))]);
  }
  cases.push({
    elements: all.map(complete).map(({ seed, index, ...e }) => (e.points ? { ...e, seed } : e)), selected: selected.map(at),
    view: [state.scrollX, state.scrollY, zoom], ctrl: event.ctrlKey, lasso, dragged: state.selectedElementsAreBeingDragged, on: state.objectsSnapModeEnabled, grid: state.gridModeEnabled,
    drags, resizes, news, pointers,
  });
}
writeFixture("shape", "transform-snapping", cases);
