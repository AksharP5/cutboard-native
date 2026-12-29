import type { getPolygonShape } from "@excalidraw/element/geometricShapes";
import type { rng } from "./fixture";

export function corners(shape: ReturnType<typeof getPolygonShape>) {
  if (shape.type !== "polygon") throw new Error("Expected a polygon, got " + shape.type);
  return shape.data.slice(0, 4);
}

type Rng = ReturnType<typeof rng>;
/** Loose on purpose: the literals below are complete documents, and cases tweak single properties. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyElement = any;

export const TYPES = [
  "rectangle", "stickynote", "diamond", "ellipse", "embeddable", "iframe", "image", "frame", "magicframe",
  "text", "line", "arrow", "freedraw",
] as const;
export type Type = (typeof TYPES)[number];

export const cut = (x: number, digits = 2) => Math.round(x * 10 ** digits) / 10 ** digits;

/** Random elements of every type, as complete Excalidraw documents. */
export function elementMaker(r: Rng, area = 500) {
  let count = 0;
  const size = () => cut(r.next() < 0.15 ? r.range(0.5, 18) : r.range(20, 320));

  const path = (count: number, reach: number) => {
    const points = [[0, 0]];
    for (let i = 1; i < count; i++) points.push([cut(r.range(-reach, reach)), cut(r.range(-reach, reach))]);
    return points;
  };
  const route = (count: number, reach: number) => {
    const points = [[0, 0]];
    let across = r.next() < 0.5;
    for (let i = 1; i < count; i++) {
      const step = cut(r.next() < 0.15 ? r.range(-0.9, 0.9) : r.range(-reach, reach));
      const [x, y] = points[i - 1]!;
      points.push(across ? [cut(x! + step), y!] : [x!, cut(y! + step)]);
      across = !across;
    }
    return points;
  };
  const ink = (count: number) => {
    const points = [[0, 0]];
    let heading = r.range(0, 7);
    const loop = r.next() < 0.5;
    for (let i = 1; i < count; i++) {
      heading += loop ? (Math.PI * 2) / count : r.range(-0.8, 0.8);
      const step = r.range(2, 22);
      const [x, y] = points[i - 1]!;
      points.push([cut(x! + Math.cos(heading) * step), cut(y! + Math.sin(heading) * step)]);
    }
    if (loop && count > 3) points.push([cut(r.range(-3, 3)), cut(r.range(-3, 3))]);
    return points;
  };
  const extent = (points: number[][]) => ({
    width: cut(Math.max(...points.map((p) => p[0]!)) - Math.min(...points.map((p) => p[0]!))),
    height: cut(Math.max(...points.map((p) => p[1]!)) - Math.min(...points.map((p) => p[1]!))),
  });

  return (type: Type, props: Record<string, unknown> = {}): AnyElement => {
    const id = `e${count++}`;
    const base = {
      id, type,
      x: cut(r.range(-area, area)), y: cut(r.range(-area, area)), width: size(), height: size(),
      angle: r.next() < 0.45 ? 0 : cut(r.range(0, Math.PI * 2), 4),
      strokeColor: "#1e1e1e",
      backgroundColor: r.pick(["transparent", "transparent", "#ffc9c9", "#a5d8ff80", "#a5d8ff00"]),
      fillStyle: r.pick(["solid", "hachure", "cross-hatch"]),
      strokeWidth: r.pick([1, 2, 4]),
      strokeStyle: r.pick(["solid", "solid", "dashed", "dotted"]),
      roughness: r.pick([0, 1, 2]),
      opacity: 100, groupIds: [], frameId: null, index: null,
      roundness: r.pick([null, null, { type: 1 }, { type: 2 }, { type: 3 }, { type: 3, value: 12 }]),
      seed: r.int(1, 2 ** 31 - 1), version: 1, versionNonce: count,
      isDeleted: false, boundElements: null, updated: 1, link: null, locked: false,
    };
    const own = ((): Record<string, unknown> => {
      switch (type) {
        case "stickynote":
          return { baseHeight: base.height };
        case "ellipse":
          return {
            arc: r.next() < 0.5 ? null : { start: cut(r.range(0, Math.PI * 2), 4), sweep: r.next() < 0.15 ? Math.PI * 2 : cut(r.range(0.05, 6.2), 4) },
          };
        case "image":
          return { status: "saved", fileId: null, scale: [1, 1], crop: null };
        case "frame":
        case "magicframe":
          return { name: null, angle: 0, roundness: null, backgroundColor: "transparent" };
        case "text":
          return {
            text: "label", originalText: "label", fontSize: 20, fontFamily: 5, textAlign: "left", verticalAlign: "top",
            containerId: null, autoResize: true, lineHeight: 1.25, labelPosition: null, roundness: null,
          };
        case "line": {
          const points = path(r.int(2, 6), 200);
          const closes = points.length > 2 && r.next() < 0.5;
          if (closes) points.push([cut(r.range(-4, 4)), cut(r.range(-4, 4))]);
          return {
            points, ...extent(points), startBinding: null, endBinding: null, startArrowhead: null, endArrowhead: null,
            polygon: closes && r.next() < 0.5, roundness: r.pick([null, { type: 2 }]),
          };
        }
        case "arrow": {
          const elbowed = r.next() < 0.35;
          const points = elbowed ? route(r.int(2, 7), 180) : path(r.int(2, 6), 200);
          return {
            points, ...extent(points), startBinding: null, endBinding: null, startArrowhead: null, endArrowhead: "arrow",
            elbowed, roundness: elbowed ? null : r.pick([null, { type: 2 }]),
            ...(elbowed ? { fixedSegments: null, startIsSpecial: null, endIsSpecial: null, angle: 0 } : {}),
          };
        }
        case "freedraw": {
          const points = ink(r.pick([1, 2, 5, 14, 25]));
          const simulatePressure = r.next() < 0.5;
          return {
            points, ...extent(points), simulatePressure, roundness: null,
            pressures: simulatePressure ? [] : points.map(() => cut(r.range(0.1, 1))),
            strokeOptions: { variability: r.pick(["constant", "variable"]), streamline: r.pick([0.2, 0.5]) },
          };
        }
        default:
          return {};
      }
    })();
    return { ...base, ...own, ...props };
  };
}

/** What the Blood reader assumes when a property is missing, left out to keep fixtures small. */
const UNSAID: Record<string, unknown> = {
  strokeColor: "#1e1e1e", opacity: 100, index: null, updated: 1, link: null, locked: false, isDeleted: false,
  boundElements: null, roundness: null, frameId: null, startBinding: null, endBinding: null, angle: 0,
  startArrowhead: null, name: null, containerId: null, labelPosition: null, arc: null, polygon: false, elbowed: false,
  text: "label", originalText: "label", fontSize: 20, fontFamily: 5, textAlign: "left", verticalAlign: "top",
  autoResize: true, lineHeight: 1.25, status: "saved", fileId: null, crop: null, fixedSegments: null,
  startIsSpecial: null, endIsSpecial: null, backgroundColor: "transparent", strokeStyle: "solid",
};
const NEVER = new Set(["scale", "baseHeight", "fillStyle", "versionNonce", "version"]);

export const slim = (e: AnyElement): AnyElement =>
  Object.fromEntries(
    Object.entries(e).filter(([key, value]) => !NEVER.has(key) && UNSAID[key] !== value && !(Array.isArray(value) && !value.length)),
  );

/** Twelve digits: more than the 1e-9 the tests compare at. */
export const short = (x: number) => (Number.isFinite(x) ? Number(x.toPrecision(12)) : String(x));
