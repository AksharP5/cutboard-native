import { bind, fixedPoint, sceneOf, shapes, silence, stateOf, worldOf, written } from "./arrows-scene";
import { rng, writeFixture } from "./fixture";
import { cut, elementMaker, short, type AnyElement } from "./shape-scene";

const { setFeatureFlag } = await import("@excalidraw/common");
const { LinearElementEditor: L } = await import("@excalidraw/element/linearElementEditor");
const Focus = await import("@excalidraw/element/arrows/focus");
const { maybeHandleArrowPointlikeDrag } = await import("@excalidraw/element/arrows/helpers");
const { bindOrUnbindBindingElement } = await import("@excalidraw/element/binding");
silence();

const r = rng(Number(process.env.SEED ?? 20261226));
const cases: unknown[] = [];
const seen: Record<string, number> = {};
const count = (name: string) => (seen[name] = (seen[name] ?? 0) + 1);
const number = (id: string) => Number(id.slice(1));
const pair = (p: AnyElement) => (p ? [short(p[0]), short(p[1])] : [-1]);
const extent = (points: number[][], k: number) => Math.max(...points.map((p) => p[k]!)) - Math.min(...points.map((p) => p[k]!));

/** The selected editor and the suggestion, as numbers. */
const editorOf = (state: AnyElement) => {
  const e = state.selectedLinearElement;
  const s = state.suggestedBinding;
  const start = e.initialState;
  const other = start.arrowOtherEndpointInitialBinding;
  const list = (v: readonly number[] | null) => (v ? [v.length, ...v] : [-1]);
  return [
    ...list(e.selectedPointsIndices), ...list(start.prevSelectedPointsIndices), start.lastClickedPoint, ...pair(start.origin),
    ...pair(start.segmentMidpoint.value), start.segmentMidpoint.index ?? -1, start.segmentMidpoint.added ? 1 : 0,
    start.arrowStartIsInside ? 1 : 0, ...pair(start.altFocusPoint), other ? number(other.elementId) : -1, other ? ["inside", "orbit", "skip"].indexOf(other.mode) : -1,
    ...(start.elbowDragEnclosingIds ? [start.elbowDragEnclosingIds.length, ...start.elbowDragEnclosingIds.map(number)] : [-1]),
    e.isDragging ? 1 : 0, ...pair(e.lastUncommittedPoint), ...pair(e.lastCommittedPoint), short(e.pointerOffset.x), short(e.pointerOffset.y),
    e.hoverPointIndex, ...pair(e.segmentMidPointHoveredCoords), e.customLineAngle == null ? -99 : short(e.customLineAngle), e.isEditing ? 1 : 0,
    ["start", "end"].indexOf(e.hoveredFocusPointBinding), ["start", "end"].indexOf(e.draggedFocusPointBinding),
    ...(s ? [number(s.element.id), ...pair(s.midPoint), s.inside ? 1 : 0] : [-1]),
  ];
};

type Mode = "gesture" | "create" | "place" | "edit" | "focus";
const MODES: Mode[] = ["gesture", "gesture", "gesture", "create", "create", "place", "edit", "edit", "focus"];

for (let n = 0; n < 250; n++) {
  const mode = r.pick(MODES);
  const make = elementMaker(r, 260);
  const list = shapes(r, r.int(1, 3), 260, make);
  const type = mode === "focus" || r.next() < 0.7 ? "arrow" : "line";
  const elbowed = type === "arrow" && (mode === "gesture" || mode === "create") && r.next() < 0.35;
  const points = [[0, 0]];
  const inner = mode === "create" || mode === "place" || mode === "focus" || elbowed ? 1 : r.pick([1, 1, 2, 2, 3, 5]);
  for (let k = inner; k > 0; k--) points.push(mode === "create" ? [cut(r.range(-3, 3)), cut(r.range(-3, 3))] : [cut(r.range(-250, 250)), elbowed ? 0 : cut(r.range(-250, 250))]);
  const polygon = type === "line" && points.length > 3 && r.next() < 0.4;
  if (polygon) points.push([0, 0]);
  const line = make(type, {
    points, polygon, roundness: elbowed ? null : r.pick([null, { type: 2 }]), angle: elbowed || mode === "create" || r.next() < 0.6 ? 0 : cut(r.range(0, 6.2), 4),
    ...(type === "arrow" ? { elbowed, startArrowhead: r.pick([null, null, "arrow"]), endArrowhead: r.pick([null, "arrow", "arrow"]) } : {}),
    ...(elbowed ? { fixedSegments: null, startIsSpecial: null, endIsSpecial: null } : {}),
    locked: r.next() < 0.03, width: extent(points, 0), height: extent(points, 1),
  });
  if (mode === "create" && r.next() < 0.6) {
    const on = r.pick(list);
    Object.assign(line, { x: cut(on.x + on.width * r.range(-0.05, 1.05)), y: cut(on.y + on.height * r.range(-0.05, 1.05)) });
  }
  if (type === "arrow" && (mode === "gesture" || mode === "focus")) {
    for (const end of ["startBinding", "endBinding"] as const) {
      if (r.next() < (mode === "focus" ? 0.15 : 0.5)) continue;
      const bindMode = r.pick(["orbit", "orbit", "inside"]);
      const at = bindMode === "orbit" && mode === "focus" ? [cut(r.next(), 3), cut(r.next(), 3)] : fixedPoint(r, bindMode);
      bind(line, end, r.pick(list), at, bindMode);
    }
  }
  const elements = [...list, line];
  let label: AnyElement = null;
  if (type === "arrow" && mode === "gesture" && r.next() < 0.3) {
    label = make("text", { containerId: line.id, angle: r.next() < 0.3 ? cut(r.range(0.1, 6), 3) : 0, width: 50, height: 25, ...(r.next() < 0.5 ? { labelPosition: cut(r.next(), 3) } : {}) });
    line.boundElements = [{ id: label.id, type: "text" }];
    elements.push(label);
  }
  // Undo can leave an arrow bound to something that is gone.
  if (type === "arrow" && r.next() < 0.12) {
    const gone = elements.findIndex((e) => e.id === (line.startBinding ?? line.endBinding)?.elementId);
    if (gone >= 0) {
      elements.splice(gone, 1);
      count("bound to nothing");
    }
  }
  if (r.next() < 0.5) elements.reverse();
  const { scene } = sceneOf(elements);
  const map = scene.getNonDeletedElementsMap();
  const before = elements.map((e) => ({ ...written(e), index: e.index }));

  const creating = mode === "create" || mode === "place";
  const bindMode = r.pick(["orbit", "orbit", "orbit", "inside", "skip"]);
  const state: AnyElement = {
    bindMode, gridModeEnabled: r.next() < 0.2, gridSize: r.pick([10, 20]),
    isBindingEnabled: r.next() < 0.93, isMidpointSnappingEnabled: r.next() < 0.7, zoom: { value: r.pick([0.3, 1, 1, 1, 2.5]) },
    newElement: creating ? line : null, multiElement: mode === "place" ? line : null, suggestedBinding: null, selectionElement: null,
    selectedLinearElement: new L(line, map, mode === "edit"),
  };
  const complex = r.next() < 0.2;
  setFeatureFlag("COMPLEX_BINDINGS", complex);
  let grabbable = false;
  let captured = false;
  const app: AnyElement = {
    state, scene, renderEnvironment: { textMetrics: { getLineWidth: (text: string) => text.length * 10 } },
    getEffectiveGridSize: () => (state.gridModeEnabled ? state.gridSize : null),
    arrowText: { isBoundTextGrabbable: () => grabbable },
    setState: (next: AnyElement) => Object.assign(state, next),
  };
  const setEditor = (next: AnyElement) => (state.selectedLinearElement = { ...state.selectedLinearElement, ...next });
  if (creating) {
    const inside = bindMode === "inside" || bindMode === "skip" || r.next() < 0.3;
    setEditor({
      selectedPointsIndices: [1],
      initialState: { ...state.selectedLinearElement.initialState, lastClickedPoint: 1, origin: [line.x, line.y], arrowStartIsInside: inside },
    });
  }
  const { bindMode: _b, newElement: _n, multiElement: _m, suggestedBinding: _s, selectionElement: _x, selectedLinearElement: _l, ...plain } = state;
  const setup = { ...plain, bindMode, zoom: state.zoom.value, complex, creating, placing: mode === "place", editor: editorOf(state) };

  const steps: unknown[] = [];
  let failed = false;
  const record = (name: string, args: unknown, act: () => unknown) => {
    if (failed) return;
    const plainArgs = JSON.parse(JSON.stringify(args));
    captured = false;
    let result: unknown;
    try {
      result = act() ?? null;
    } catch (error) {
      count(`${name} threw ${String(error).slice(0, 70)}`);
      failed = true;
      return;
    }
    count(name);
    const at = new Map(scene.getElementsIncludingDeleted().map((e, i) => [e.id as string, i]));
    steps.push([name, plainArgs, result, stateOf(line, at), worldOf(scene), editorOf(state), ...(label ? [[short(label.width), short(label.height), label.version, short(label.x), short(label.y), label.labelPosition ?? -1]] : [])]);
  };
  const keys = () => ({ shift: r.next() < 0.15, alt: r.next() < 0.12, ctrl: r.next() < 0.1 });
  const eventOf = (k: AnyElement): AnyElement => ({ shiftKey: k.shift, altKey: k.alt, ctrlKey: k.ctrl, metaKey: false });
  const somewhere = () => {
    const on = r.pick(list);
    return r.next() < 0.75
      ? [cut(on.x + on.width * r.range(-0.25, 1.25)), cut(on.y + on.height * r.range(-0.25, 1.25))]
      : [cut(r.range(-350, 350)), cut(r.range(-350, 350))];
  };
  const globals = () => L.getPointsGlobalCoordinates(line, map) as AnyElement as number[][];
  const jitter = (p: number[], by = 4) => p.map((v) => cut(v + r.range(-by, by)));

  const hover = (p: number[]) =>
    record("hover", [p], () => {
      const middle = L.getSegmentMidpointHitCoords(state.selectedLinearElement, { x: p[0]!, y: p[1]! }, state, map);
      const index = middle ? L.getSegmentMidPointIndex(state.selectedLinearElement, state, middle, map) : -1;
      setEditor({ segmentMidPointHoveredCoords: middle });
      const middles = L.getEditorMidPoints(line, map, state).map(pair);
      return [index, L.getPointIndexUnderCursor(line, map, state.zoom, p[0]!, p[1]!), middles, line.type === "arrow" ? ["start", "end"].indexOf(Focus.handleFocusPointHover(line, p[0]!, p[1]!, scene, state) as string) : -1];
    });
  const down = (p: number[], k = keys(), grabs = false) =>
    record("down", [p, k, grabs], () => {
      grabbable = grabs;
      const ret = L.handlePointerDown(eventOf(k), app, { scheduleCapture: () => (captured = true) }, { x: p[0]!, y: p[1]! }, state.selectedLinearElement, scene);
      if (ret.linearElementEditor) state.selectedLinearElement = ret.linearElementEditor;
      return [ret.didAddPoint, !!ret.hitElement, ret.hitBoundText, captured];
    });
  const drag = (p: number[], k = keys()) =>
    record("drag", [p, k], () => {
      const next = L.handlePointDragging(eventOf(k), app, p[0]!, p[1]!, state.selectedLinearElement);
      if (next) Object.assign(state, next);
    });
  const move = (p: number[], k = keys()) =>
    record("move", [p, k], () => {
      const next = L.handlePointerMove(eventOf(k), app, p[0]!, p[1]!, state.selectedLinearElement);
      if (next) Object.assign(state, next);
      return !!next;
    });
  const up = (shift = r.next() < 0.15) =>
    record("up", [shift], () => {
      state.selectedLinearElement = L.handlePointerUp({ shiftKey: shift } as AnyElement, state.selectedLinearElement, state, scene);
    });
  // A turned line lands on the exact same points only if sines are rounded alike, and they aren't: a repeat there is
  // a small move.
  const rekey = (last: number[], k = keys()) => {
    const p = line.angle ? jitter(last, 2) : last;
    record("rekey", [p, k], () => {
      app.lastPointerMoveCoords = { x: p[0], y: p[1] };
      app.lastPointerMoveEvent = {};
      return maybeHandleArrowPointlikeDrag({ app, event: eventOf(k) });
    });
  };

  const draw = (p: number[], k: AnyElement) =>
    record("draw", [p, k], () => {
      const next = L.handlePointerMoveInEditMode(eventOf(k), p[0]!, p[1]!, app);
      if (next) state.selectedLinearElement = next;
      return !!next;
    });

  if (mode === "create") {
    if (type === "arrow") {
      const k = keys();
      record("begin", [[line.x, line.y], k], () => {
        const point = [line.x, line.y];
        bindOrUnbindBindingElement(line, new Map([[0, { point: [0, 0], isDragging: false }]]) as AnyElement, point[0]!, point[1]!, scene, state, { newArrow: true, altKey: k.alt, initialBinding: true, angleLocked: k.shift });
      });
    }
    let p = [line.x, line.y];
    for (let k = r.int(3, 6); k > 0; k--) drag((p = r.next() < 0.4 ? jitter(p, 20) : somewhere()));
    if (r.next() < 0.4) rekey(p);
    up(false);
  } else if (mode === "place") {
    for (let clicks = r.int(1, 3); clicks > 0; clicks--) {
      let p = somewhere();
      for (let k = r.int(1, 3); k > 0; k--) move((p = r.next() < 0.5 ? jitter(p, 15) : somewhere()));
      if (r.next() < 0.3) rekey(p);
      if (clicks > 1) {
        const by = [cut(r.range(-9, 9)), cut(r.range(-9, 9))];
        record("commit", [by], () => {
          const last = line.points.at(-1);
          setEditor({ lastCommittedPoint: last });
          scene.mutateElement(line, { points: [...line.points, [last[0] + by[0]!, last[1] + by[1]!]] });
        });
      }
    }
  } else if (mode === "focus") {
    for (let k = r.int(1, 2); k > 0; k--) {
      const spots = (["startBinding", "endBinding"] as const).flatMap((end) => {
        const b = line[end];
        const e = b && map.get(b.elementId);
        return e ? [[cut(e.x + e.width * b.fixedPoint[0]), cut(e.y + e.height * b.fixedPoint[1])]] : [];
      });
      const p = spots.length && r.next() < 0.9 ? jitter(r.pick(spots), 2) : somewhere();
      let held = false;
      record("focus down", [p], () => {
        const hit = Focus.handleFocusPointPointerDown(line, { origin: { x: p[0]!, y: p[1]! } }, map, state);
        if (hit.hitFocusPoint) {
          held = true;
          setEditor({
            hoveredFocusPointBinding: hit.hitFocusPoint, draggedFocusPointBinding: hit.hitFocusPoint, pointerOffset: hit.pointerOffset,
            initialState: { ...state.selectedLinearElement.initialState, arrowOtherEndpointInitialBinding: hit.arrowOtherEndpointInitialBinding },
          });
        }
        return ["start", "end"].indexOf(hit.hitFocusPoint as string);
      });
      // The pointer finds few of them, so the rest are taken by force.
      if (!held && (line.startBinding || line.endBinding)) {
        const end = line.startBinding && (!line.endBinding || r.next() < 0.5) ? "start" : "end";
        record("focus take", [end], () => setEditor({ hoveredFocusPointBinding: end, draggedFocusPointBinding: end, pointerOffset: { x: 0, y: 0 }, initialState: { ...state.selectedLinearElement.initialState, arrowOtherEndpointInitialBinding: end === "start" ? line.endBinding : line.startBinding } }) && null);
        held = true;
      }
      if (!held) continue;
      let to = p;
      for (let i = r.int(2, 4); i > 0; i--) {
        to = r.next() < 0.4 ? jitter(to, 25) : somewhere();
        const inside = r.next() < 0.25;
        if (r.next() < 0.2) {
          rekey(to, { shift: false, alt: inside, ctrl: false });
          continue;
        }
        record("focus drag", [to, inside], () => Focus.handleFocusPointDrag(state.selectedLinearElement, map, { x: to[0]!, y: to[1]! }, scene, state, app.getEffectiveGridSize(), inside));
      }
      record("focus up", [], () => {
        Focus.handleFocusPointPointerUp(state.selectedLinearElement, scene);
        setEditor({ hoveredFocusPointBinding: null, draggedFocusPointBinding: null, initialState: { ...state.selectedLinearElement.initialState, arrowOtherEndpointInitialBinding: null } });
      });
    }
  } else {
    for (let gesture = r.int(1, 3); gesture > 0; gesture--) {
      const at = globals();
      const kind = mode === "edit" ? r.pick(["point", "point", "middle", "draw", "draw", "box", "duplicate", "delete", "nothing"]) : r.pick(["point", "point", "point", "middle", "middle", "nothing", ...(label ? ["label", "label"] : [])]);
      const middles = (L.getEditorMidPoints(line, map, state) as AnyElement[]).filter(Boolean);
      if (kind === "label") {
        const { x, y } = L.getBoundTextElementPosition(line, label, map);
        const p = jitter([x + label.width / 2, y + label.height / 2], 9);
        down(p, { shift: false, alt: false, ctrl: false }, true);
        if (failed || !(state.selectedLinearElement.pointerOffset.x || state.selectedLinearElement.pointerOffset.y)) continue;
        for (let k = r.int(1, 2); k > 0; k--) {
          const to = jitter(r.pick(at), 60);
          record("label", [to], () => {
            const next = L.handleBoundTextDragging(state.selectedLinearElement, scene, to[0]!, to[1]!);
            if (next) state.selectedLinearElement = next;
            return !!next;
          });
        }
        up(false);
      } else if (kind === "draw") {
        let p = jitter(at.at(-1)!, 80);
        for (let k = r.int(1, 3); k > 0; k--) draw((p = jitter(p, 60)), { ...keys(), alt: r.next() < 0.8 });
        if (r.next() < 0.6) {
          down(p, { shift: false, alt: true, ctrl: false });
          up();
        }
      } else if (kind === "box") {
        const p = somewhere();
        const box = { x: p[0], y: p[1], width: cut(r.range(10, 400)), height: cut(r.range(10, 400)), type: "selection", angle: 0 };
        const shift = r.next() < 0.4;
        record("box", [[box.x, box.y, box.width, box.height], shift], () => {
          state.selectionElement = box;
          L.handleBoxSelection({ shiftKey: shift } as AnyElement, state, (next: AnyElement) => Object.assign(state, next), map);
          state.selectionElement = null;
        });
      } else if (kind === "duplicate") {
        if (state.selectedLinearElement.selectedPointsIndices) record("duplicate", [], () => {
          Object.assign(state, L.duplicateSelectedPoints(state, scene));
        });
      } else if (kind === "delete") {
        const gone = line.points.map((_: unknown, i: number) => i).filter(() => r.next() < 0.3);
        if (gone.length < line.points.length - 1) record("delete", [gone], () => L.deletePoints(line, app, gone));
      } else {
        const p = kind === "point" ? jitter(r.pick(at)) : kind === "middle" && middles.length ? jitter(r.pick(middles)) : somewhere();
        if (r.next() < 0.7) hover(p);
        down(p, { shift: r.next() < 0.2, alt: r.next() < 0.1, ctrl: r.next() < 0.1 });
        if (failed) break;
        const start = state.selectedLinearElement.initialState;
        if (elbowed && start.segmentMidpoint.value && start.lastClickedPoint < 0) {
          for (let k = r.int(1, 3); k > 0; k--) {
            const to = jitter(p, 90);
            record("segment", [state.selectedLinearElement.initialState.segmentMidpoint.index, to], () => {
              const ret = L.moveFixedSegment(state.selectedLinearElement, state.selectedLinearElement.initialState.segmentMidpoint.index, to[0]!, to[1]!, scene);
              setEditor({ segmentMidPointHoveredCoords: ret.segmentMidPointHoveredCoords, initialState: ret.initialState });
            });
          }
          if (r.next() < 0.3 && line.fixedSegments?.length) {
            const index = r.pick(line.fixedSegments as AnyElement[]).index;
            record("unfix", [index], () => L.deleteFixedSegment(line, scene, index));
          }
        } else {
          let to = p;
          for (let k = r.int(1, 4); k > 0; k--) {
            const turn = r.next();
            to = turn < 0.35 ? jitter(to, 30) : turn < 0.6 ? jitter(r.pick([globals()[0]!, globals().at(-1)!]), 3) : somewhere();
            const snap = r.next() < 0.7;
            record("middle", [to, snap], () => {
              if (!L.shouldAddMidpoint(state.selectedLinearElement, { x: to[0]!, y: to[1]! }, state, map)) return false;
              const ret = L.addMidpoint(state.selectedLinearElement, { x: to[0]!, y: to[1]! }, app, snap, scene)!;
              setEditor({ initialState: ret.pointerDownState, selectedPointsIndices: ret.selectedPointsIndices, segmentMidPointHoveredCoords: null });
              return true;
            });
            if (failed || state.selectedLinearElement.initialState.lastClickedPoint < 0 || !state.selectedLinearElement.selectedPointsIndices) break;
            drag(to);
            if (r.next() < 0.15) rekey(to);
          }
        }
        up();
      }
      if (failed) break;
    }
  }
  cases.push({ setup, elements: before, line: line.id, ...(label ? { label: label.id } : {}), steps });
}

writeFixture("shape", "linear-editor", { cases });
console.log(seen);
