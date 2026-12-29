import { appStates, bind, fixedPoint, sceneOf, shapes, silence, stateOf, worldOf, written } from "./arrows-scene";
import { rng, writeFixture } from "./fixture";
import { cut, elementMaker, short, type AnyElement } from "./shape-scene";

import type { NullableGridSize } from "@excalidraw/common";

const { setFeatureFlag, DEFAULT_GRID_SIZE } = await import("@excalidraw/common");
const B = await import("@excalidraw/element/binding");
const { moveArrowAboveBindable } = await import("@excalidraw/element/arrowStacking");
silence();

const r = rng(20261225);
const cases: unknown[] = [];
const seen: Record<string, number> = {};
const count = (name: string) => (seen[name] = (seen[name] ?? 0) + 1);
const point = (p: AnyElement) => (p ? [short(p[0]), short(p[1])] : null);

for (let n = 0; n < 300; n++) {
  const make = elementMaker(r, 330);
  const list = shapes(r, r.int(2, 4), 330, make);
  // One shape in another, as nesting has rules of its own.
  if (r.next() < 0.35) {
    const [outer, inner] = [list[0], list[1]];
    Object.assign(outer, { width: 300, height: 260, angle: 0 });
    Object.assign(inner, { x: outer.x + 60, y: outer.y + 50, width: 120, height: 100 });
  }
  const elbowed = r.next() < 0.3;
  const points = [[0, 0]];
  for (let k = elbowed ? 1 : r.pick([1, 1, 1, 2, 3]); k > 0; k--) points.push([cut(r.range(-250, 250)), elbowed ? 0 : cut(r.range(-250, 250))]);
  const arrow = make("arrow", {
    elbowed, points, roundness: elbowed ? null : r.pick([null, { type: 2 }]), angle: elbowed || r.next() < 0.5 ? 0 : cut(r.range(0, 6.2), 4),
    startArrowhead: r.pick([null, null, "arrow"]), endArrowhead: r.pick([null, "arrow", "arrow"]),
    ...(elbowed ? { fixedSegments: null, startIsSpecial: null, endIsSpecial: null } : {}),
  });
  arrow.width = Math.max(...points.map((p) => p[0]!)) - Math.min(...points.map((p) => p[0]!));
  arrow.height = Math.max(...points.map((p) => p[1]!)) - Math.min(...points.map((p) => p[1]!));
  for (const end of ["startBinding", "endBinding"] as const) {
    if (r.next() < 0.5) continue;
    const mode = r.pick(["orbit", "orbit", "inside"]);
    bind(arrow, end, r.pick(list), fixedPoint(r, mode), mode);
  }
  const elements = [...list, arrow];
  if (r.next() < 0.5) elements.unshift(elements.pop());
  const { scene } = sceneOf(elements);
  const map = scene.getNonDeletedElementsMap();
  const before = elements.map((e) => ({ ...written(e), index: e.index }));
  const steps: unknown[] = [];
  const state = () => {
    const at = new Map(scene.getElementsIncludingDeleted().map((e, i) => [e.id as string, i]));
    return [stateOf(arrow, at), worldOf(scene)];
  };
  const record = (name: string, args: unknown, act: () => unknown) => {
    const plain = JSON.parse(JSON.stringify(args));
    let result: unknown;
    try {
      result = act() ?? null;
    } catch (error) {
      count(`${name} threw ${String(error).slice(0, 60)}`);
      return false;
    }
    count(name);
    steps.push([name, plain, result, ...state()]);
    return true;
  };
  const strategy = (s: AnyElement) =>
    s.mode === undefined ? [0] : s.mode === null ? [1] : [2, ["inside", "orbit", "skip"].indexOf(s.mode), Number(s.element.id.slice(1)), ...point(s.focusPoint)!];

  for (let step = r.int(4, 7); step > 0; step--) {
    const target = r.pick(list);
    const last = arrow.points.length - 1;
    const end = r.pick(["start", "end"] as const);
    const kind = r.pick(["drag", "drag", "drag", "drag", "shape", "shape", "shape", "unbind", "bind", "fixed", "update", "reanchor", "flip", "frame", "above", "query"]);
    const nearTarget = () => [
      cut(target.x + target.width * r.range(-0.2, 1.2)), cut(target.y + target.height * r.range(-0.2, 1.2)),
    ];
    if (kind === "drag") {
      const to = r.next() < 0.85 ? nearTarget() : [cut(r.range(-400, 400)), cut(r.range(-400, 400))];
      const both = r.next() < 0.05;
      const none = r.next() < 0.03;
      const local = [cut(to[0]! - arrow.x), cut(to[1]! - arrow.y)];
      const moves = none ? [] : both ? [[0, ...local], [last, ...local]] : [[end === "start" ? 0 : last, ...local]];
      const state = appStates(r, () => list.map((e) => e.id).filter(() => r.next() < 0.7).concat(target.id));
      const complex = r.next() < 0.35;
      const options = {
        newArrow: r.next() < 0.35, altKey: r.next() < 0.15, angleLocked: r.next() < 0.2, initialBinding: r.next() < 0.2,
        ...(r.next() < 0.3 ? { gridSize: DEFAULT_GRID_SIZE as NullableGridSize } : {}), ...(r.next() < 0.5 ? { finalize: true } : {}),
      };
      const pointer = r.next() < 0.7 ? to : nearTarget();
      setFeatureFlag("COMPLEX_BINDINGS", complex);
      const dragged = new Map(moves.map(([i, x, y]) => [i!, { point: [x, y] }])) as AnyElement;
      record("drag", [moves, pointer, state, { ...options, complex }], () => {
        const plan = B.getBindingStrategyForDraggingBindingElementEndpoints(arrow, dragged, pointer[0]!, pointer[1]!, map, scene.getNonDeletedElements(), state, options);
        const { finalize: _, ...rest } = options;
        const done = B.bindOrUnbindBindingElement(arrow, dragged, pointer[0]!, pointer[1]!, scene, state, rest);
        return [strategy(plan.start), strategy(plan.end), strategy(done.start), strategy(done.end)];
      });
      setFeatureFlag("COMPLEX_BINDINGS", false);
    } else if (kind === "shape") {
      const change = r.pick([
        { x: cut(target.x + r.range(-120, 120)), y: cut(target.y + r.range(-120, 120)) },
        { x: cut(target.x + r.range(-12, 12)), y: cut(target.y + r.range(-12, 12)) },
        { width: cut(r.range(0.2, 300)), height: cut(r.range(0.2, 300)) },
        { angle: cut(r.range(0, 6.2), 4) },
      ]);
      const along = r.next() < 0.08;
      record("shape", [target.id, change, along], () => {
        scene.mutateElement(target, change as AnyElement);
        B.updateBoundElements(target, scene, along ? { simultaneouslyUpdated: [arrow] } : {});
      });
    } else if (kind === "unbind") {
      record("unbind", [end], () => B.unbindBindingElement(arrow, end, scene));
    } else if (kind === "bind") {
      const mode = r.pick(["inside", "orbit"] as const);
      const focus = r.next() < 0.6 ? nearTarget() : undefined;
      const [zoom, midpoints] = [r.pick([0.2, 1, 3]), r.next() < 0.7];
      record("bind", [end, target.id, mode, zoom, midpoints, ...(focus ? [focus] : [])], () =>
        B.bindBindingElement(arrow, target, mode, end, scene, { value: zoom } as AnyElement, focus as AnyElement, true, midpoints));
    } else if (kind === "fixed") {
      const at = [cut(r.range(-0.2, 1.2), 3), r.pick([0.5, cut(r.range(-14, 14), 3), cut(r.next(), 3)])];
      record("fixed", [end, target.id, at], () => B.bindBindingElementToFixedPoint(arrow, target, end, at as AnyElement, scene));
    } else if (kind === "update") {
      const by = r.next() < 0.5 ? 8 : 90;
      const to = { x: cut(arrow.x + r.range(-by, by)), y: cut(arrow.y + r.range(-by, by)) };
      const state = appStates(r, () => [target.id]);
      if (elbowed) continue;
      record("update", [to, state], () => {
        scene.mutateElement(arrow, to);
        B.updateBindings(arrow, scene, state);
      });
    } else if (kind === "reanchor") {
      const change: AnyElement = r.pick([
        { width: cut(r.range(5, 300)), height: cut(r.range(5, 300)) },
        ...(target.type === "ellipse" ? [{ arc: null }, { arc: { start: cut(r.range(0, 6.2), 4), sweep: cut(r.range(0.3, 5), 4) } }] : []),
      ]);
      const [zoom, byBinding] = [r.pick([0.2, 1, 3]), r.next() < 0.5];
      record("reanchor", [target.id, change, zoom, byBinding], () => {
        scene.mutateElement(target, change);
        B.reanchorBindingsToOutline(target, scene, { value: zoom } as AnyElement, byBinding);
      });
    } else if (kind === "flip") {
      const [x, y] = [r.next() < 0.5, r.next() < 0.5];
      const original = structuredClone({ ...arrow });
      record("flip", [target.id, x, y], () => B.flipBindingsToElement(target, x, y, scene, new Map([[arrow.id, original]]) as AnyElement));
    } else if (kind === "frame") {
      const frame = list.find((e) => e.type === "frame" || e.type === "magicframe");
      if (!frame) continue;
      const offset = { x: cut(r.range(-90, 90)), y: cut(r.range(-90, 90)) };
      const others = list.filter((e) => e !== frame && r.next() < 0.3);
      const fromOriginal = r.next() < 0.5;
      record("frame", [frame.id, others.map((e) => e.id), offset, fromOriginal], () => {
        scene.mutateElement(arrow, { frameId: frame.id });
        const original = structuredClone({ ...arrow });
        const ids = B.getFrameArrowIdsToReattach([frame, arrow, ...others]);
        for (const e of [frame, ...others]) scene.mutateElement(e, { x: cut(e.x + offset.x), y: cut(e.y + offset.y) });
        B.moveFrameArrows(ids, offset, scene, fromOriginal ? { originalElements: new Map([[arrow.id, original]]) as AnyElement } : undefined);
        const size = ids.size;
        scene.mutateElement(arrow, { frameId: null });
        return size;
      });
    } else if (kind === "above") {
      record("above", [target.id], () => moveArrowAboveBindable(arrow, target, scene));
    } else {
      const zoom = r.pick([0.2, 1, 3]);
      record("query", [zoom], () => [
        ...(["start", "end"] as const).map((side) => {
          const binding = side === "start" ? arrow.startBinding : arrow.endBinding;
          return [
            binding ? point(B.getBindingSideMidPoint(binding, map)) : null,
            B.isEndBoundBeyondBindingArea(arrow, side, map, { value: zoom } as AnyElement),
            point(B.getBoundEndExtension(arrow, side, map)),
          ];
        }),
        B.getGlobalFixedPoints(arrow, map).map(point),
        B.getArrowLocalFixedPoints(arrow, map).map(point),
      ]);
    }
  }
  // Deleting some of it, or copying it.
  if (r.next() < 0.5) {
    const gone = elements.filter(() => r.next() < 0.4);
    record("delete", [gone.map((e) => e.id)], () => {
      for (const e of gone) scene.mutateElement(e, { isDeleted: true });
      B.fixBindingsAfterDeletion(scene.getElementsIncludingDeleted(), gone);
    });
  } else {
    const copied = elements.filter((e) => e === arrow || r.next() < 0.7);
    const copies = copied.map((e) => structuredClone({ ...e, id: `${e.id}0` }));
    const input = copies.map(written);
    const ids = new Map(copied.map((e, i) => [e.id, copies[i]!.id]));
    const at = new Map(copies.map((e, i) => [e.id as string, i]));
    try {
      for (const e of copies) e.version = 1;
      B.fixDuplicatedBindingsAfterDuplication(copies, ids, new Map(copies.map((e) => [e.id, e])) as AnyElement);
      steps.push(["duplicate", [input, [...ids].flat()], copies.map((e) => stateOf(e, at))]);
      count("duplicate");
    } catch (error) {
      count(`duplicate threw ${String(error).slice(0, 60)}`);
    }
  }
  cases.push({ elements: before, arrow: arrow.id, steps });
}

writeFixture("shape", "binding", { cases });
console.log(seen);
