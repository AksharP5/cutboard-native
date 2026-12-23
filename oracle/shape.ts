import { arrayToMap } from "@excalidraw/common";
import * as arcs from "@excalidraw/element/ellipseArc";
import * as compare from "@excalidraw/element/comparisons";
import * as geometric from "@excalidraw/element/geometricShapes";
import * as groups from "@excalidraw/element/groups";
import * as headings from "@excalidraw/element/heading";
import * as sizes from "@excalidraw/element/sizeHelpers";
import * as utils from "@excalidraw/element/utils";
import { getDiamondPoints } from "@excalidraw/element/bounds";

import { rng, writeFixture } from "./fixture";
import { cut, elementMaker, short, slim, TYPES, type AnyElement } from "./shape-scene";

const r = rng(20261223);
const make = elementMaker(r);
const elements: AnyElement[] = [];
for (let i = 0; i < 16; i++) for (const type of TYPES) elements.push(make(type));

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

elements.forEach((e, i) => {
  const near = (): any => [
    cut(e.x + e.width * r.range(-0.3, 1.3)),
    cut(e.y + e.height * r.range(-0.3, 1.3)),
  ];
  const flags = [
    compare.hasBackground, compare.hasFillStyle, compare.hasStrokeColor, compare.hasStrokeWidth, compare.hasStrokeStyle,
    compare.hasRoughness, compare.hasFreedrawMode, compare.canChangeRoundness, compare.canHaveArrowheads,
  ];
  add("comparisons", i, [], flags.map((f) => f(e.type)));
  add("isInvisiblySmallElement", i, [], sizes.isInvisiblySmallElement(e));
  const side = () => cut(r.range(-90, 90));
  const next = cut(r.range(5, 400));
  add("getPositionAfterHeightChange", i, next, (["top", "bottom", "center"] as const).map((a) => sizes.getPositionAfterHeightChange(e, next, a)));
  const [w, h] = r.next() < 0.15 ? [side(), 0] : r.next() < 0.1 ? [0, side()] : [side(), side()];
  add("getPerfectElementSize", i, [w, h], sizes.getPerfectElementSize(e.type, w!, h!));
  const custom = r.next() < 0.5 ? cut(r.range(-3.1, 3.1), 4) : 0;
  add("getLockedLinearCursorAlignSize", i, [e.x, e.y, w, h, custom], sizes.getLockedLinearCursorAlignSize(e.x, e.y, e.x + w!, e.y + h!, custom || undefined));
  const box = { x: e.x, y: e.y, width: w!, height: h! };
  const normal = sizes.getNormalizedDimensions(box);
  add("getNormalizedDimensions", i, [box.x, box.y, w, h], [normal.x, normal.y, normal.width, normal.height]);
  if (e.points) add("isPathALoop", i, 0.7, [utils.isPathALoop(e.points), utils.isPathALoop(e.points, 0.7 as never)]);
  add("getCornerRadius", i, w, utils.getCornerRadius(w!, e));

  if (["rectangle", "stickynote", "image", "iframe", "embeddable", "frame", "text"].includes(e.type)) {
    for (const offset of [0, 7]) {
      if (offset && i % 11) continue;
      add("deconstructRectanguloidElement", i, offset, utils.deconstructRectanguloidElement(e, offset));
    }
    add("getPolygonShape", i, [], geometric.getPolygonShape(e).data.slice(0, 4));
  }
  if (e.type === "diamond") {
    for (const offset of i % 3 ? [0] : [0, 7]) add("deconstructDiamondElement", i, offset, utils.deconstructDiamondElement(e, offset));
    add("getDiamondPoints", i, [], getDiamondPoints(e));
    add("getPolygonShape", i, [], geometric.getPolygonShape(e).data.slice(0, 4));
  }
  const s: any = [near(), near()];
  add("segmentIntersectRectangleElement", i, [s, 3], geometric.segmentIntersectRectangleElement(e, s, 3));

  const aabb: any = [e.x, e.y, e.x + e.width, e.y + e.height];
  const p = near();
  add("headingForPointFromElement", i, [aabb, p], headings.headingForPointFromElement(e, aabb, p));
  add("vectorToHeading", i, [w, h], headings.vectorToHeading([w, h] as any));

  if (e.type === "ellipse") {
    const angle = cut(r.range(-7, 7), 4);
    add("getEllipseArcPoint", i, angle, arcs.getEllipseArcPoint(e, angle));
    const arc = arcs.getEllipseArc(e);
    add("normalizeEllipseArc", i, [], arcs.normalizeEllipseArc({ start: arc.start * 3 - 9, sweep: arc.sweep }));
    for (const [k, [x, y]] of ([[true, false], [false, true], [true, true]] as const).entries()) add("flipEllipseArc", i, k, arcs.flipEllipseArc(arc, x, y));
    add("ellipseArcIncludesAngle", i, angle, arcs.ellipseArcIncludesAngle(arc, angle));
    add("isPartialEllipseArc", i, [], arcs.isPartialEllipseArc(e.arc));
    if (arcs.isPartialEllipseArc(e.arc)) for (const offset of [0, 6]) add("deconstructEllipseArcElement", i, offset, utils.deconstructEllipseArcElement(e, offset));
    const shape = geometric.getEllipseShape(e).data as geometric.Ellipse<any>;
    const [major, minor] = [e.width, e.height];
    add("getEllipseShape", i, [], [shape.center, shape.angle, shape.halfWidth, shape.halfHeight]);
    add("pointInEllipse", i, p, [geometric.pointInEllipse(p, shape), geometric.pointOnEllipse(p, shape, 12)]);
    if (major !== minor) {
      const { majorAxis, minorAxis } = geometric.ellipseAxes(shape);
      add("ellipseAxes", i, [], [majorAxis, minorAxis, geometric.ellipseFocusToCenter(shape), geometric.ellipseExtremes(shape)]);
    }
  }
});

/** Scenes of nested groups, answered with element positions. */
const scenes: unknown[] = [];
for (let n = 0; n < 40; n++) {
  const make = elementMaker(r, 300);
  const all: AnyElement[] = [];
  const size = r.int(2, 14);
  for (let i = 0; i < size; i++) {
    const nested = r.pick([[], ["g1"], ["g2"], ["g1", "g3"], ["g4", "g1", "g3"], ["g2", "g3"]]);
    const e = make(r.pick(["rectangle", "ellipse", "diamond", "arrow", "text"] as const), { groupIds: nested, isDeleted: r.next() < 0.1 });
    if (e.type !== "text" && r.next() < 0.4) {
      const label = make("text", { containerId: e.id, groupIds: nested });
      e.boundElements = [{ type: "text", id: label.id }];
      all.push(e, label);
    } else all.push(e);
  }
  const live = all.filter((e) => !e.isDeleted);
  const at = new Map(all.map((e, i) => [e.id, i]));
  const ids = (list: readonly AnyElement[]) => list.map((e) => at.get(e.id)!);
  const map = arrayToMap(live) as any;
  const editing = r.pick([null, null, "g1", "g3", "g4"]);
  const chosen = live.filter(() => r.next() < 0.6);
  const selectedGroupIds = Object.fromEntries(["g1", "g2", "g3", "g4"].filter(() => r.next() < 0.4).map((g) => [g, true]));
  const group = r.pick(["g1", "g2", "g3", "g4", "none"]);
  const selected = groups.selectGroup(group, { editingGroupId: editing, selectedGroupIds: selectedGroupIds as any, selectedElementIds: {} }, live);
  scenes.push({
    elements: all.map(slim), editing, chosen: ids(chosen), groups: Object.keys(selectedGroupIds), group,
    selectGroup: [
      ids(live.filter((e) => selected.selectedElementIds[e.id])),
      groups.getSelectedGroupIds(selected).sort(),
      selected.editingGroupId,
    ],
    fromGiven: Object.entries(groups.selectGroupsFromGivenElements(chosen, { editingGroupId: editing, selectedGroupIds: {}, selectedElementIds: {} })).filter(([, on]) => on).map(([id]) => id).sort(),
    inGroup: ids(groups.getElementsInGroup(live as any, group)),
    maximum: groups.getMaximumGroups(chosen, map).map(ids),
    sameGroup: groups.elementsAreInSameGroup(chosen),
    liveGroups: [...groups.getNonDeletedGroupIds(arrayToMap(all) as any)],
    byGroup: groups.getSelectedElementsByGroup(chosen, map, { selectedGroupIds: selectedGroupIds as any, editingGroupId: editing }).map(ids),
    perElement: live.map((e) => [
      groups.getSelectedGroupForElement({ editingGroupId: editing, selectedGroupIds: selectedGroupIds as any }, e) ?? null,
      groups.getSelectedGroupIdForElement(e, selectedGroupIds as any) ?? null,
      groups.addToGroup(e.groupIds, "new", editing),
      groups.removeFromSelectedGroups(e.groupIds, selectedGroupIds as any),
      groups.getNewGroupIdsForDuplication(e.groupIds, editing, (id) => `${id}'`),
    ]),
  });
}

writeFixture("shape", "elements", { elements: elements.map(slim), cases });
writeFixture("shape", "groups", scenes);
