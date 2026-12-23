import { arrayToMap } from "@excalidraw/common";
import * as bounds from "@excalidraw/element/bounds";
import * as collision from "@excalidraw/element/collision";
import * as frames from "@excalidraw/element/frame";
import * as selection from "@excalidraw/element/selection";
import * as sort from "@excalidraw/element/sortElements";
import * as utils from "@excalidraw/element/utils";
import * as viewport from "@excalidraw/element/viewport";
import { getGlobalFixedPointForBindableElement, normalizeFixedPoint, maxBindingDistance_simple } from "@excalidraw/element/binding";
import { LinearElementEditor } from "@excalidraw/element/linearElementEditor";
import { sceneCoordsToViewportCoords, viewportCoordsToSceneCoords } from "@excalidraw/common";
import { pointRotateRads } from "@excalidraw/math";

import { rng, writeFixture } from "./fixture";
import { cut, elementMaker, short, slim, TYPES, type AnyElement } from "./shape-scene";

const r = rng(77123);
console.error = () => {};
const BINDABLE = ["rectangle", "stickynote", "diamond", "ellipse", "image", "embeddable", "iframe", "frame", "magicframe", "text"];
const numbers = (x: unknown): (number | string)[] => {
  if (x === null || x === undefined) return [];
  if (typeof x === "number") return [short(x)];
  if (typeof x === "boolean") return [x ? 1 : 0];
  if (Array.isArray(x)) return x.flatMap(numbers);
  return Object.values(x as object).flatMap(numbers);
};

/** Frames with children, nested groups, labels, bound arrows, locked and deleted elements, close together. */
function scene() {
  const make = elementMaker(r, 260);
  const all: AnyElement[] = [];
  const frameIds: string[] = [];
  for (let i = r.int(0, 3); i > 0; i--) {
    const frame = make(r.pick(["frame", "magicframe"] as const), {
      width: cut(r.range(80, 420)), height: cut(r.range(80, 420)), backgroundColor: r.next() < 0.2 ? "#a5d8ff" : "transparent",
      isDeleted: r.next() < 0.08, groupIds: r.next() < 0.12 ? ["g3"] : [], name: r.pick([null, "", "Plan"]),
    });
    frameIds.push(frame.id);
    all.push(frame);
  }
  for (let i = r.int(3, 11); i > 0; i--) {
    const type = r.pick(TYPES.filter((t) => t !== "frame" && t !== "magicframe"));
    const e = make(type, {
      groupIds: r.pick([[], [], [], ["g1"], ["g2"], ["g1", "g3"], ["g4", "g1", "g3"], ["g2", "g3"]]),
      frameId: frameIds.length && r.next() < 0.5 ? r.pick(frameIds) : r.next() < 0.04 ? "gone" : null,
      isDeleted: r.next() < 0.08, locked: r.next() < 0.1,
    });
    if (e.points && r.next() < 0.6) {
      const k = r.range(0.1, 0.8);
      e.points = e.points.map(([x, y]: number[]) => [cut(x! * k), cut(y! * k)]);
      e.width = cut(e.width * k);
      e.height = cut(e.height * k);
    }
    all.splice(r.int(0, all.length), 0, e);
    if (["rectangle", "stickynote", "diamond", "ellipse", "arrow"].includes(type) && r.next() < 0.35) {
      const label = make("text", { containerId: e.id, frameId: e.frameId, groupIds: e.groupIds, angle: 0, width: cut(r.range(20, 90)), height: 25, isDeleted: r.next() < 0.1 });
      e.boundElements = [{ type: "text", id: label.id }];
      all.splice(r.next() < 0.8 ? all.indexOf(e) + 1 : r.int(0, all.length), 0, label);
    }
  }
  // Upstream reads an arrow's label by its own coordinates in some places and by the arrow in others; the editor
  // keeps the two together.
  for (const label of all) {
    const arrow = label.containerId && all.find((e) => e.id === label.containerId);
    if (arrow?.type === "arrow") Object.assign(label, LinearElementEditor.getBoundTextElementPosition(arrow, label, arrayToMap(all) as any));
  }
  const targets = all.filter((e) => BINDABLE.includes(e.type) && !e.containerId);
  for (const arrow of all) {
    if (arrow.type !== "arrow" || !targets.length) continue;
    for (const end of ["startBinding", "endBinding"]) {
      if (r.next() < 0.5) continue;
      const target = r.pick(targets);
      arrow[end] = { elementId: target.id, fixedPoint: [cut(r.range(-0.2, 1.2), 3), cut(r.range(-0.2, 1.2), 3)], mode: r.pick(["orbit", "inside"]) };
      target.boundElements = [...(target.boundElements ?? []).filter((b: AnyElement) => b.id !== arrow.id), { type: "arrow", id: arrow.id }];
    }
  }
  return all;
}

const scenes: unknown[] = [];
for (let n = 0; n < 130; n++) {
  const all = scene();
  const at = new Map(all.map((e, i) => [e.id, i]));
  const ids = (list: Iterable<AnyElement>) => [...list].map((e) => at.get(e.id)!);
  const live = all.filter((e) => !e.isDeleted);
  const map = arrayToMap(live) as any;
  for (const e of live) bounds.getElementBounds(e, map);
  const some = (chance: number) => live.filter(() => r.next() < chance);
  const near = (): [number, number] => {
    const e = r.pick(live);
    return [cut(e.x + e.width * r.range(-0.4, 1.4)), cut(e.y + e.height * r.range(-0.4, 1.4))];
  };

  // Boxes
  const boxes = [];
  for (let k = 0; k < 6; k++) {
    const [a, b] = [near(), near()];
    const pad = r.pick([0, 0, 150]);
    const box = [Math.min(a[0], b[0]) - pad, Math.min(a[1], b[1]) - pad, Math.max(a[0], b[0]) + pad, Math.max(a[1], b[1]) + pad].map((x) => cut(x)) as any;
    const marquee = { type: "selection", x: box[2], y: box[1], width: box[0] - box[2], height: box[3] - box[1], angle: 0 } as any;
    const row = [];
    for (const mode of ["contain", "overlap"] as const) {
      row.push(ids(selection.getElementsWithinSelection(live, marquee, map, true, mode)));
      row.push(ids(bounds.elementsOverlappingBBox({ elements: live, elementsMap: map, bounds: box, type: mode, shouldIgnoreElementFromSelection: selection.shouldIgnoreElementFromSelection, includeStroke: false })));
    }
    boxes.push([box, row]);
  }

  // Selection
  const chosen = all.filter(() => r.next() < 0.4);
  const selectedElementIds = Object.fromEntries(chosen.map((e) => [e.id, true])) as any;
  const selected = [[false, false], [true, false], [false, true], [true, true]].map(([includeBoundTextElement, includeElementsInFrames]) =>
    ids(selection.getSelectedElements(all, { selectedElementIds }, { includeBoundTextElement, includeElementsInFrames })));
  const picks = some(0.5);
  const view = { scrollX: cut(r.range(-200, 300)), scrollY: cut(r.range(-200, 300)), zoom: { value: r.pick([0.5, 1, 1.7]) as any }, width: 400, height: 260, offsetLeft: 12, offsetTop: 7 };
  const padding = { top: 1, right: 20, bottom: 3, left: 4 };

  // Frames
  const groupIds = r.pick([["g1"], ["g2"], ["g3", "g4"], ["none"], []]);
  const editingGroupId = r.pick([null, null, "g1", "g3", "g4"]);
  const perFrame = live.filter((e) => e.type === "frame" || e.type === "magicframe").map((frame) => {
    const cursor = near();
    const others = live.filter((e) => e !== frame);
    const drag = {
      selectedElementIds, editingGroupId, selectedElementsAreBeingDragged: r.next() < 0.7,
      frameToHighlight: r.next() < 0.5 ? frame : null, frameRendering: { enabled: true, clip: true, name: true, outline: true },
    } as any;
    const checked = new Map<string, boolean>();
    return {
      frame: at.get(frame.id), cursor, dragged: drag.selectedElementsAreBeingDragged, highlight: !!drag.frameToHighlight,
      lists: [
        frames.getElementsCompletelyInFrame(live, frame, map),
        frames.getElementsIntersectingFrame(live, frame),
        frames.getElementsInNewFrame(live, frame, map),
        frames.getElementsInResizingFrame(live, frame, { selectedGroupIds: {}, selectedElementIds, editingGroupId } as any, map),
        frames.filterElementsEligibleAsFrameChildren(live, frame),
        frames.filterElementsEligibleAsFrameChildren(others, frame),
        frames.getElementsOverlappingFrame(live, frame, map),
        frames.omitPartialGroups(picks, frame, map),
      ].map(ids),
      flags: numbers([
        frames.isCursorInFrame({ x: cursor[0], y: cursor[1] }, frame, map),
        frames.groupsAreAtLeastIntersectingTheFrame(live, groupIds, frame),
        frames.groupsAreCompletelyOutOfFrame(live, groupIds, frame),
        frames.elementsAreInFrameBounds(picks, frame, map),
      ]),
      insertion: frames.getFrameChildrenInsertionIndex(all, frame.id),
      title: [frames.getFrameLikeTitle(frame), frames.getDefaultFrameName(frame)],
      perElement: live.map((e) => numbers([
        frames.isElementIntersectingFrame(e, frame, map),
        frames.isElementContainingFrame(e, frame, map),
        frames.elementOverlapsWithFrame(e, frame, map),
        frames.isFrameClippable(e, map),
        frames.isElementInFrame(e, map, drag),
        at.get(frames.getTargetFrame(e, map, drag)?.id as string) ?? -1,
        frames.shouldApplyFrameClip(e, frame, drag, map, checked),
        e.type === "arrow" ? frames.isArrowEndInFrame(e, frame, map) : false,
      ])),
      // Every change starts from the scene as it was.
      changes: (() => {
        const change = (act: (elements: AnyElement[], own: (list: AnyElement[]) => AnyElement[]) => AnyElement[] | void) => {
          const copy = structuredClone(all);
          const result = act(copy, (list) => list.map((e) => copy[at.get(e.id)!])) || copy;
          // Version bumps less those of syncing fractional indices, which callers do.
          const bumps = result.map((e) => e.version - 1 - (e.index === all[at.get(e.id)!].index ? 0 : 1));
          return [ids(result), result.map((e) => at.get(e.frameId) ?? (e.frameId ? -1 : null)), bumps];
        };
        const same = (elements: AnyElement[]) => elements[at.get(frame.id)!];
        return [
          change((elements, own) => frames.addElementsToFrame(elements, own(picks), same(elements))),
          change((elements, own) => frames.removeElementsFromFrame(new Set(own(picks)), arrayToMap(elements) as any)),
          change((elements, own) => frames.removeArrowsWithoutEndInFrame(own(picks), arrayToMap(elements.filter((e) => !e.isDeleted)) as any)),
          change((elements) => { frames.removeAllElementsFromFrame(elements, same(elements)); }),
          change((elements, own) => frames.replaceAllElementsInFrame(elements, own(picks), same(elements))),
          change((elements) => {
            const state = { ...drag, frameToHighlight: drag.frameToHighlight && same(elements) };
            const app = { scene: { getSelectedElements: (o: any) => selection.getSelectedElements(o.elements, o) } } as any;
            frames.updateFrameMembershipOfSelectedElements(elements, state, app);
          }),
        ];
      })(),
    };
  });
  const byFrame = [...frames.groupByFrameLikes(all)].map(([id, list]) => [id, ids(list)]);

  // Order
  const shuffled = [...all].sort(() => r.next() - 0.5);

  // Binding
  const targets = live.filter((e) => BINDABLE.includes(e.type) && !e.containerId);
  const arrows = live.filter((e) => e.type === "arrow" && e.points.length > 1);
  const hovers = [];
  const snaps = [];
  for (let k = 0; k < 8 && targets.length; k++) {
    const target = r.pick(targets);
    const middles = utils.getAllMidpoints(target, map);
    const edge = () => {
      // Where elbow arrows snap to a diamond's edge.
      const [dx, dy] = r.pick([[-1, -1], [1, -1], [-1, 1], [1, 1]] as const);
      const gap = 5 + target.strokeWidth / 2;
      const local: any = [target.x + target.width * (0.5 + dx / 4) + dx * gap + r.range(-4, 4), target.y + target.height * (0.5 + dy / 4) + dy * gap + r.range(-4, 4)];
      return (pointRotateRads(local, bounds.elementCenterPoint(target, map), target.angle) as any).map((x: number) => cut(x));
    };
    const p: any = target.type === "diamond" && r.next() < 0.5 ? edge() : middles.length && r.next() < 0.5 ? (([x, y]) => [cut(x + r.range(-14, 14)), cut(y + r.range(-14, 14))])(r.pick(middles) as any) : near();
    const zoom = { value: r.pick([0.4, 1, 3]) as any };
    const dragged = r.next() < 0.5 ? null : { elementId: r.next() < 0.1 ? "gone" : r.pick(targets).id, fixedPoint: [0.4, 0.4], mode: r.pick(["orbit", "inside"]) } as any;
    const other = r.pick(targets);
    const hovered = collision.getHoveredElementForBinding(p, live as any, map, zoom);
    hovers.push([
      p, zoom.value, at.get(target.id), at.get(other.id), dragged && [dragged.elementId, dragged.mode],
      hovered ? at.get(hovered.id) : -1,
      ids(collision.getAllHoveredElementAtPoint(p, live as any, map, zoom)),
      (collision.getElbowDragEnclosingIds(p, dragged, live as any, map, zoom) ?? []).map((id) => at.get(id)),
      numbers([
        collision.isPointInBindingArea(p, target, map, zoom), collision.isPointInsideBindable(p, target, map), collision.isOpaqueForBinding(target),
        collision.isBindableElementInsideOtherBindable(target, other, map),
      ]),
    ]);
    const fixed: any = [r.pick([0.5, cut(r.range(-0.5, 1.5), 3), 40]), cut(r.next(), 3)];
    const point = numbers([middles, getGlobalFixedPointForBindableElement(normalizeFixedPoint(fixed), target, map), maxBindingDistance_simple(zoom)]);
    const elbow = utils.getElbowArrowSnapMidPoint(p, target, map, zoom);
    const arrow = arrows.length ? r.pick(arrows) : null;
    const end = r.pick(["start", "end"] as const);
    snaps.push([
      p, zoom.value, at.get(target.id), fixed, point,
      numbers([elbow?.point, elbow?.onAxis]),
      numbers([utils.getSnapOutlineMidPoint(p, target, map, zoom, { elbowed: false })]),
      arrow && [at.get(arrow.id), end, ...[true, false].map((on) => numbers(utils.projectFixedPointOntoDiagonal(arrow, p, target, end, map, zoom, on)))],
    ]);
  }

  scenes.push({
    elements: all.map(slim), boxes,
    chosen: ids(chosen), selected, picks: ids(picks),
    outsideFrames: ids(selection.excludeElementsInFramesFromSelection(picks)),
    view: numbers([view.scrollX, view.scrollY, view.zoom.value, view.width, view.height, view.offsetLeft, view.offsetTop]),
    inView: ids(live.filter((e) => viewport.isElementInViewport(e, view.width, view.height, view, map))),
    snapTo: ids(selection.getVisibleAndNonSelectedElements(live, picks, view, map)),
    viewFlags: numbers([
      viewport.isElementCompletelyInViewport(picks, view.width, view.height, view, map),
      picks.slice(0, 1).concat(live.slice(0, 1)).map((e) => viewport.isElementCompletelyInViewport([e], view.width, view.height, view, map, padding)),
      bounds.getVisibleSceneBounds(view), viewportCoordsToSceneCoords({ clientX: 31, clientY: 45 }, view), sceneCoordsToViewportCoords({ sceneX: 31, sceneY: 45 }, view),
    ]),
    groupIds, editing: editingGroupId, perFrame, byFrame,
    roots: ids(frames.getRootElements(all)), rootsOfPicks: ids(frames.getRootElements(picks)),
    common: at.get(frames.getCommonFrameId(picks) as string) ?? -1, commonOfFew: at.get(frames.getCommonFrameId(picks.slice(0, 2)) as string) ?? -1,
    together: frames.frameAndChildrenSelectedTogether(picks),
    ungrouped: ids(frames.omitGroupsContainingFrameLikes(live, picks)),
    shuffled: ids(shuffled), ordered: ids(sort.normalizeElementOrder(shuffled)), labelled: ids(sort.normalizeBoundElementsOrder(shuffled)),
    hovers, snaps,
  });
}
writeFixture("shape", "scenes", scenes);
