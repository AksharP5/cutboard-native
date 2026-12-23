import { Scene } from "@excalidraw/element/Scene";

import type { rng } from "./fixture";
import { cut, elementMaker, short, slim, type AnyElement, type Type } from "./shape-scene";

// Production behaviour: upstream's development build throws on inputs that its production build routes.
process.env.PROD = "1";
process.env.MODE = "production";
(globalThis as { window?: unknown }).window ??= globalThis;
export const silence = () => { console.error = () => {}; console.warn = () => {}; };

type Rng = ReturnType<typeof rng>;

export const BINDABLES = [
  "rectangle", "stickynote", "diamond", "ellipse", "embeddable", "iframe", "image", "frame", "magicframe", "text",
] as const satisfies readonly Type[];

const MODES = ["inside", "orbit", "skip"];
const nullable = (value: boolean | null | undefined) => (value == null ? -1 : value ? 1 : 0);

/** Everything an arrow operation may change about an element, as numbers. `at` maps ids to scene positions. */
export function stateOf(e: AnyElement, at: Map<string, number>): (number | string)[] {
  const out: number[] = [e.version, e.x, e.y, e.width, e.height, e.angle, nullable(e.isDeleted)];
  const points: number[][] = e.points ?? [];
  out.push(points.length, ...points.flat());
  const fixed: AnyElement[] | null = e.fixedSegments ?? null;
  out.push(fixed ? fixed.length : -1, ...(fixed ?? []).flatMap((s) => [s.index, ...s.start, ...s.end]));
  out.push(nullable(e.startIsSpecial), nullable(e.endIsSpecial));
  for (const b of [e.startBinding, e.endBinding]) {
    if (b) out.push(at.get(b.elementId) ?? -2, MODES.indexOf(b.mode), ...b.fixedPoint);
    else out.push(-1);
  }
  const bound: AnyElement[] | null = e.boundElements ?? null;
  out.push(bound ? bound.length : -1, ...(bound ?? []).flatMap((b) => [at.get(b.id) ?? -2, b.type === "text" ? 1 : 0]));
  out.push(e.containerId ? at.get(e.containerId) ?? -2 : -1);
  return out.map(short);
}

/** A live scene of the elements as written to the fixture: versions start at 1. */
export function sceneOf(elements: AnyElement[]) {
  const scene = new Scene(elements, { skipValidation: true });
  for (const e of elements) e.version = 1;
  return { scene, at: new Map(elements.map((e, i) => [e.id as string, i])) };
}

const segments = (list: AnyElement[] | null | undefined) =>
  list ? { fixedSegments: list.map((s) => [s.index, ...s.start, ...s.end]) } : {};
const special = (e: AnyElement) => ({
  ...(e.startIsSpecial == null ? {} : { startIsSpecial: e.startIsSpecial }),
  ...(e.endIsSpecial == null ? {} : { endIsSpecial: e.endIsSpecial }),
});

/** An element for the fixture, with what `slim` leaves out of arrows. */
export const written = (e: AnyElement): AnyElement => {
  const { fixedSegments, startIsSpecial: _s, endIsSpecial: _e, seed, updated: _u, index: _i, ...rest } = slim(e);
  if (rest.endArrowhead === null) delete rest.endArrowhead;
  return JSON.parse(JSON.stringify({ ...rest, ...(e.roundness || e.type === "line" || e.type === "arrow" ? { seed } : {}), ...(e.boundElements ? { boundElements: e.boundElements } : {}), ...segments(fixedSegments), ...special(e) }));
};

export const bind = (arrow: AnyElement, end: "startBinding" | "endBinding", target: AnyElement, fixedPoint: number[], mode: string) => {
  arrow[end] = { elementId: target.id, fixedPoint, mode };
  target.boundElements = [...(target.boundElements ?? []).filter((b: AnyElement) => b.id !== arrow.id), { id: arrow.id, type: "arrow" }];
};

/** A fixed point as arrows get them: just off the outline, or anywhere inside. */
export const fixedPoint = (r: Rng, mode: string) => {
  if (mode === "inside" || r.next() < 0.15) return [cut(r.next(), 4), cut(r.next(), 4)];
  const along = r.next() < 0.4 ? 0.5001 : cut(r.next(), 4);
  const off = cut(r.pick([r.range(-0.12, -0.02), r.range(1.02, 1.12)]), 4);
  return r.next() < 0.5 ? [along, off] : [off, along];
};

export const shapes = (r: Rng, count: number, area = 400, make = elementMaker(r, area)) => {
  const list: AnyElement[] = [];
  for (let i = 0; i < count; i++) {
    const type = r.pick(["rectangle", "rectangle", "diamond", "ellipse", ...BINDABLES] as const);
    list.push(make(type, r.next() < 0.6 ? { angle: 0 } : {}));
  }
  return list;
};

/** What the editor's state has a say in: the grid, zoom, modes and how the gesture started. */
export const appStates = (r: Rng, ids: () => string[]): AnyElement => {
  const start: AnyElement = {};
  if (r.next() < 0.4) start.origin = [cut(r.range(-400, 400)), cut(r.range(-400, 400))];
  if (r.next() < 0.3) start.arrowStartIsInside = true;
  if (r.next() < 0.3) start.altFocusPoint = [cut(r.range(-400, 400)), cut(r.range(-400, 400))];
  if (r.next() < 0.4) start.arrowOtherEndpointInitialBinding = { elementId: ids()[0], fixedPoint: [0.3, 0.4], mode: r.pick(["inside", "orbit"]) };
  if (r.next() < 0.4) start.elbowDragEnclosingIds = ids();
  return {
    bindMode: r.pick(["orbit", "orbit", "inside", "skip"]),
    gridModeEnabled: r.next() < 0.2,
    gridSize: r.pick([10, 20, 35]),
    isBindingEnabled: r.next() < 0.92,
    isMidpointSnappingEnabled: r.next() < 0.7,
    zoom: { value: r.pick([0.1, 0.4, 1, 1, 2, 6]) },
    selectedLinearElement: r.next() < 0.85
      ? { initialState: { origin: null, arrowStartIsInside: false, altFocusPoint: null, arrowOtherEndpointInitialBinding: null, elbowDragEnclosingIds: null, ...start } }
      : null,
  };
};

/** Every element's place, version and `boundElements`; elements are named by the number in their id. */
export const worldOf = (scene: Scene): number[] =>
  scene.getElementsIncludingDeleted().flatMap((e: AnyElement) => {
    const bound: AnyElement[] | null = e.boundElements ?? null;
    return [Number(e.id.slice(1)), e.version, bound ? bound.length : -1, ...(bound ?? []).map((b) => Number(b.id.slice(1)))];
  });
