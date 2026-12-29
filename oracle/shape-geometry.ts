import { arrayToMap } from "@excalidraw/common";
import * as bounds from "@excalidraw/element/bounds";
import * as collision from "@excalidraw/element/collision";
import * as utils from "@excalidraw/element/utils";
import { distanceToElement } from "@excalidraw/element/distance";
import { LinearElementEditor as Editor } from "@excalidraw/element/linearElementEditor";
import { ShapeCache } from "@excalidraw/element/shape";
import { getCurvePathOps } from "@excalidraw/element/geometricShapes";

import { rng, writeFixture } from "./fixture";
import { corners, cut, elementMaker, short, slim, TYPES, type AnyElement } from "./shape-scene";

const r = rng(9041);
const make = elementMaker(r);
const elements: AnyElement[] = [];
const labelled = ["arrow", "arrow", "arrow", "rectangle", "ellipse"] as const;
for (let i = 0; i < 11; i++) {
  for (const type of TYPES) elements.push(make(type));
  for (const type of labelled) {
    const e = make(type);
    const label = make("text", {
      containerId: e.id, angle: type === "arrow" ? 0 : e.angle, width: cut(r.range(10, 90)), height: 25,
      labelPosition: type === "arrow" && r.next() < 0.5 ? cut(r.next()) : null,
    });
    e.boundElements = [{ type: "text", id: label.id }];
    elements.push(e, label);
  }
}
elements.push(make("arrow", { points: [[0, 0]], width: 0, height: 0 }), make("line", { points: [[0, 0]], width: 0, height: 0 }));
// The outline of a constant two-point stroke is a symmetric capsule, whose simplification hangs on the last bit.
for (const e of elements) if (e.type === "freedraw" && e.points.length === 2) e.strokeOptions.variability = "variable";
const map = arrayToMap(elements) as any;

const cases: unknown[] = [];
const flat = (x: unknown): number[] => {
  if (x === null || x === undefined) return [];
  if (typeof x === "number") return [x];
  if (typeof x === "boolean") return [x ? 1 : 0];
  if (Array.isArray(x)) return x.flatMap(flat);
  return Object.values(x as object).flatMap(flat);
};
const add = (name: string, element: number, args: unknown, result: unknown) =>
  cases.push([name, element, flat(args), flat(result).map(short)]);
/** Long lists by their length and every ninth entry, starting anywhere. */
const sample = (list: unknown[], from: number) => [list.length, list.filter((_, i) => i % 9 === from)];

/** Without the empty segments upstream puts between those of a closed freedraw. */
const lineSegments = (e: AnyElement) =>
  bounds.getElementLineSegments(e, map).filter(([a, b]) => e.type !== "freedraw" || a[0] !== b[0] || a[1] !== b[1]);

/** A point that hit tests have something to decide about: on the outline, give or take, or around the element. */
const probe = (e: AnyElement): any => {
  const [x1, y1, x2, y2] = bounds.getElementBounds(e, map);
  const around = [cut(r.range(x1 - 12, x2 + 12)), cut(r.range(y1 - 12, y2 + 12))];
  if (r.next() < 0.35) return around;
  const segments = bounds.getElementLineSegments(e, map);
  if (!segments.length) return around;
  const [a, b] = r.pick(segments) as any;
  const t = r.next();
  return [cut(a[0] + (b[0] - a[0]) * t + r.range(-9, 9)), cut(a[1] + (b[1] - a[1]) * t + r.range(-9, 9))];
};

elements.forEach((e) => bounds.getElementBounds(e, map));
elements.forEach((e, i) => {
  add("getElementAbsoluteCoords", i, [], bounds.getElementAbsoluteCoords(e, map));
  add("getElementAbsoluteCoordsWithText", i, [], bounds.getElementAbsoluteCoords(e, map, true));
  add("getElementBounds", i, [], bounds.getElementBounds(e, map));
  add("getElementBoundsNonRotated", i, [], bounds.getElementBounds(e, map, true));
  add("getElementVisibleBounds", i, [], bounds.getElementVisibleBounds(e, map));
  add("elementCenterPoint", i, [], bounds.elementCenterPoint(e, map));
  add("getSelectionBoxShape", i, 7, corners(bounds.getSelectionBoxShape(e, map, 7)));
  add("aabbForElement", i, [1, 2, 3, 4], bounds.aabbForElement(e, map, [1, 2, 3, 4]));
  const [w, h] = [cut(r.range(5, 300)), cut(r.range(5, 300))];
  for (const normalize of [false, true]) add("getResizedElementAbsoluteCoords", i, [w, h, normalize], bounds.getResizedElementAbsoluteCoords(e, w, h, normalize));
  const from = r.int(0, 8);
  add("getElementLineSegments", i, from, sample(lineSegments(e), from));
  add("shouldTestInside", i, [], collision.shouldTestInside(e));

  const linear = e.type === "line" || e.type === "arrow";
  if (linear || e.type === "freedraw") {
    const [lines, curves] = utils.deconstructLinearOrFreeDrawElement(e, map);
    add("deconstructLinearOrFreeDrawElement", i, from, [sample(lines, from), sample(curves, from)]);
  }
  if (linear) {
    const p = probe(e);
    add("getElementPointsCoords", i, [], bounds.getElementPointsCoords(e, [[3, 4], [50, 90], [-20, 11]] as any));
    add("getPointsGlobalCoordinates", i, [], Editor.getPointsGlobalCoordinates(e, map));
    add("getPointAtIndexGlobalCoordinates", i, -2, Editor.getPointAtIndexGlobalCoordinates(e, -2, map));
    if (e.points.length > 1) {
      add("getPathLength", i, [], Editor.getPathLength(e, map));
      add("getPathParameterAtPoint", i, p, Editor.getPathParameterAtPoint(e, p, map));
      const t = cut(r.next());
      add("getPointAtPathParameter", i, t, Editor.getPointAtPathParameter(e, t, map));
      const index = r.int(1, e.points.length - 1);
      add("getSegmentMidPoint", i, index, Editor.getSegmentMidPoint(e, index, map));
      add("getBoundTextElementCenter", i, [], Editor.getBoundTextElementCenter(e, map));
    }
    const label = elements[i + 1];
    if (label?.containerId === e.id) add("getBoundTextElementPosition", i, i + 1, Editor.getBoundTextElementPosition(e, label, map));
  }

  if (e.type === "frame" || e.type === "magicframe") {
    for (let k = 0; k < 6; k++) {
      const p: any = [cut(r.range(e.x - 6, e.x + 66)), cut(r.range(e.y - 40, e.y + 6))];
      const frameNameBound = { x: e.x, y: e.y - 30, width: 60, height: 20, angle: 0 } as any;
      const name = [frameNameBound.x, frameNameBound.y, frameNameBound.x + 60, frameNameBound.y + 20];
      add("hitFrameName", i, [p, name], collision.hitElementItself({ point: p, element: e, threshold: 3, elementsMap: map, frameNameBound }));
    }
  }

  for (let k = 0; k < 7; k++) {
    const p = probe(e);
    const threshold = r.pick([0, 1, 5, 10]);
    add("hitElementItself", i, [p, threshold], [
      collision.hitElementItself({ point: p, element: e, threshold, elementsMap: map }),
      collision.hitElementItself({ point: p, element: e, threshold, elementsMap: map, overrideShouldTestInside: true }),
      collision.hitElementBoundingBox(p, e, map, threshold),
      collision.hitElementBoundingBoxOnly({ point: p, element: e, threshold, elementsMap: map }, map),
      collision.hitElementBoundText(p, e, map, threshold),
      collision.isPointInElement(p, e, map),
    ]);
    if (k < 5) add("distanceToElement", i, p, distanceToElement(e, map, p));
    const s: any = [p, probe(e)];
    const offset = k % 2 ? 6 : 0;
    if (k < 5) {
      add("intersectElementWithLineSegment", i, [s, offset], collision.intersectElementWithLineSegment(e, map, s, offset));
      add("intersectElementWithLineSegmentOnce", i, [s, offset], collision.intersectElementWithLineSegment(e, map, s, offset, true));
    }
    if (e.type === "ellipse" && e.arc && e.arc.sweep < 6.28) add("getClosestPointOnEllipseArcOutline", i, p, utils.getClosestPointOnEllipseArcOutline(e, map, p));
  }
});
const chosen = elements.map((_, i) => i).filter((i) => i % 5 === 0);
add("getCommonBounds", 0, chosen, bounds.getCommonBounds(chosen.map((i) => elements[i]), map));
add("getDraggedElementsBounds", 0, [9, -4, chosen], bounds.getDraggedElementsBounds(chosen.map((i) => elements[i]), { x: 9, y: -4 }));

const HEADS = [
  "arrow", "bar", "circle", "circle_outline", "triangle", "triangle_outline", "diamond", "diamond_outline", "cardinality_one",
  "cardinality_many", "cardinality_one_or_many", "cardinality_exactly_one", "cardinality_zero_or_one", "cardinality_zero_or_many",
] as const;
const heads: unknown[] = [];
const arrows: AnyElement[] = [];
for (let n = 0; n < 60; n++) {
  // Short last segments are where sizes get decided.
  const e = make("arrow", { strokeWidth: r.pick([1, 2, 4]) });
  const reach = r.pick([6, 25, 60, 200]);
  if (!e.elbowed) {
    const last = e.points.at(-1);
    e.points = [[0, 0], [cut(r.range(-reach, reach)), cut(r.range(-reach, reach))], ...e.points.slice(1, -1), [cut(last[0] / 5), cut(last[1] / 5)]].slice(0, r.int(2, 6));
  }
  const [head, tail] = [r.pick(HEADS), r.pick(HEADS)];
  Object.assign(e, { startArrowhead: head, endArrowhead: tail });
  arrows.push(e);
  const shape = [{ sets: [{ type: "path", ops: getCurvePathOps((ShapeCache.generateElementShape({ ...e, startArrowhead: null, endArrowhead: null }, null) as any)[0]) }] }] as any;
  const row = [];
  for (const [position, first] of [["start", head], ["end", tail]] as const) {
    for (const arrowhead of new Set([first, r.pick(HEADS), r.pick(HEADS)])) {
      for (const offset of [0, r.pick([-0.25, -0.5, 1.5])]) {
        row.push([position, arrowhead, offset, flat(bounds.getArrowheadPoints(e, shape, position, arrowhead, offset)).map(short)]);
      }
    }
  }
  heads.push(row);
}
const sizes = HEADS.map((h) => [h, bounds.getArrowheadSize(h), bounds.getArrowheadAngle(h, 3), bounds.getArrowheadAngle(h, 14), bounds.getArrowheadAngle(h)]);

writeFixture("shape", "geometry", { elements: elements.map(slim), cases });
writeFixture("shape", "arrowheads", { elements: arrows.map(slim), heads, sizes });
