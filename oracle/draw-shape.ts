import { convertToShape, convertToShapeHandlePointerMoveFromPointerDown, recognizeShape } from "@excalidraw/element/convertToShape";

import { rng, writeFixture } from "./fixture";
import { cut, elementMaker, type AnyElement } from "./shape-scene";
import { brief } from "./text-scene";

const { reseed } = await import("@excalidraw/common");
const r = rng(515151);
type P = [number, number];

const edge = (from: P, to: P, steps: number): P[] =>
  Array.from({ length: steps }, (_, i) => [from[0] + ((to[0] - from[0]) * i) / steps, from[1] + ((to[1] - from[1]) * i) / steps]);
const outline = (corners: P[], steps: number): P[] => [...corners.flatMap((c, i) => edge(c, corners[(i + 1) % corners.length]!, steps)), corners[0]!];
const smooth = (points: P[], window: number): P[] =>
  points.map((_, i) => {
    const near = Array.from({ length: 2 * window + 1 }, (_, k) => points[(i + k - window + 3 * points.length) % points.length]!);
    return [near.reduce((s, p) => s + p[0], 0) / near.length, near.reduce((s, p) => s + p[1], 0) / near.length];
  });

/** What people draw, from clean outlines to nothing in particular. The size is about 1 by up to 1. */
const drawings: Record<string, () => P[]> = {
  box: () => {
    const h = r.range(0.15, 1);
    const taper = r.next() < 0.5 ? 0.5 : r.range(0.2, 0.5);
    return outline([[-0.5, -h / 2], [0.5, -h / 2], [taper, h / 2], [-taper, h / 2]], r.int(4, 24));
  },
  diamond: () => {
    const h = r.range(0.2, 1);
    return outline([[0, -h / 2], [0.5, r.range(-0.1, 0.1)], [0, h / 2], [-0.5, r.range(-0.1, 0.1)]], r.int(4, 24));
  },
  oval: () => {
    const h = r.range(0.15, 0.5);
    const power = r.next() < 0.6 ? 1 : r.range(0.4, 1.2);
    const turn = Math.PI * 2 * r.range(0.8, 1.1);
    const bend = (x: number) => Math.sign(x) * Math.abs(x) ** power;
    return Array.from({ length: r.int(20, 80) }, (_, i) => i).map((i, _, { length }) => [bend(Math.cos((turn * i) / length)) / 2, bend(Math.sin((turn * i) / length)) * h]);
  },
  triangle: () => outline([[0, -0.5], [0.5, 0.4], [-0.5, 0.4]], 15),
  line: () => {
    const bow = r.next() < 0.5 ? 0 : r.range(-0.25, 0.25);
    const waves = r.int(1, 5);
    return Array.from({ length: r.int(3, 60) }, (_, i) => i).map((i, _, { length }) => [i / (length - 1) - 0.5, Math.sin((i / (length - 1)) * Math.PI * waves) * bow]);
  },
  arrow: () => {
    const head = r.range(0.05, 0.6);
    const spread = r.range(0.2, 1);
    const arm = (side: number): P => [0.5 - head * Math.cos(spread), side * head * Math.sin(spread)];
    const shaft = edge([-0.5, 0], [0.5, 0], r.int(6, 40));
    return r.next() < 0.7
      ? [...shaft, ...edge([0.5, 0], arm(1), 8), ...edge(arm(1), [0.5, 0], 8), ...edge([0.5, 0], arm(-1), 8)]
      : [...shaft, ...edge([0.5, 0], arm(1), 6), ...edge(arm(1), arm(-1), 6)];
  },
  elbow: () => [...edge([0, 0], [r.range(0, 0.8), 0.5], 20), ...edge([0.5, 0.5], [r.range(0.2, 1), r.range(-0.3, 0.5)], 20)],
  scribble: () => Array.from({ length: r.int(3, 60) }, (_, i) => [r.range(-0.5, 0.5) + i * 0.01, r.range(-0.5, 0.5)]),
  still: () => Array.from({ length: r.int(1, 6) }, () => [0.2, 0.1] as P),
};
const names = Object.keys(drawings);
const FAVOURITES = ["box", "box", "diamond", "oval", "oval", "line", "arrow", "arrow", ...names];

const stroke = (at: P = [cut(r.range(-600, 600)), cut(r.range(-600, 600))]): P[] => {
  let points = drawings[r.pick(FAVOURITES)]!();
  if (r.next() < 0.3) points = smooth(points, r.int(1, 3));
  if (r.next() < 0.3) points = points.slice(0, Math.max(1, Math.round(points.length * r.range(0.6, 1))));
  if (r.next() < 0.2) points = points.flatMap((p) => (r.next() < 0.2 ? [p, p, p] : [p]));
  const scale = r.next() < 0.1 ? r.range(5, 40) : r.range(30, 700);
  const noise = r.pick([0, 0, 1, 3, 8]);
  const angle = r.pick([0, 0, 0, Math.PI / 2, Math.PI / 4, r.range(0, 6.28)]);
  return points.map(([x, y]) => {
    const px = x * scale + r.range(-0.5, 0.5) * noise;
    const py = y * scale + r.range(-0.5, 0.5) * noise;
    return [cut(px * Math.cos(angle) - py * Math.sin(angle) + at[0], 1), cut(px * Math.sin(angle) + py * Math.cos(angle) + at[1], 1)];
  });
};

const styles = () => ({
  zoom: { value: r.pick([1, 1, 1, 0.1, 0.5, 3, 10]) },
  currentItemRoundness: r.pick(["round", "sharp"]),
  currentItemRoughness: r.pick([0, 1, 2]),
  currentItemBackgroundColor: r.pick(["transparent", "#ffc9c9"]),
  currentItemStrokeColor: r.pick(["#1e1e1e", "#e03131"]),
  currentItemFillStyle: r.pick(["solid", "hachure"]),
  currentItemOpacity: r.pick([100, 40]),
  currentItemStrokeStyle: r.pick(["solid", "dashed"]),
  currentItemStrokeWidthKey: r.pick(["thin", "medium", "bold"]),
  currentItemStartArrowhead: r.pick([null, "circle", "triangle"]),
  currentItemEndArrowhead: r.pick([null, "arrow", "bar"]),
});

const kinds: Record<string, number> = {};
const recognized = Array.from({ length: 1000 }, () => {
  const points = stroke();
  const previous = r.next() < 0.1 ? "arrow" : null;
  const zoom = r.pick([1, 1, 1, 0.1, 5]);
  const { type } = recognizeShape(points as never, (previous ? { type: previous } : null) as never, zoom);
  kinds[type] = (kinds[type] ?? 0) + 1;
  return { points: points.flat(), previous, zoom, type };
});

const converted = Array.from({ length: 300 }, () => {
  const make = elementMaker(r, 300);
  const elements = Array.from({ length: r.int(0, 3) }, () => make(r.pick(["frame", "magicframe", "rectangle"]), { width: 900, height: 900, angle: 0 }));
  for (const e of elements) e.isDeleted = r.next() < 0.1;
  const live = elements.filter((e) => !e.isDeleted);
  const points = stroke([0, 0]);
  const state = styles();
  reseed(1);
  const shape = convertToShape(points as never, state as never, new Map(live.map((e) => [e.id, e])) as never, null) as AnyElement | undefined;
  return { elements: elements.map(brief), points: points.flat(), state, shape: shape ? brief(shape) : null };
});

/** A stroke as it grows, and what the preview becomes after each few points. */
const previews = Array.from({ length: 60 }, () => {
  const points = stroke([0, 0]);
  const state = { ...styles(), activeTool: { type: "autoshape" }, newElement: null as AnyElement | null };
  reseed(1);
  const trail: P[] = [];
  const steps: unknown[] = [];
  const chunk = Math.max(1, Math.ceil(points.length / 12));
  for (let i = 0; i < points.length; i += chunk) {
    trail.push(...points.slice(i, i + chunk));
    const last = trail.pop()!;
    let change: unknown = "same";
    convertToShapeHandlePointerMoveFromPointerDown({
      state, scene: { getNonDeletedElementsMap: () => new Map(), getNonDeletedFramesLikes: () => [] },
      drawShape: { trail: { addPointToPath: (x: number, y: number) => trail.push([x, y]), getCurrentPoints: () => trail } },
      setState: (next: { newElement: AnyElement | null }) => {
        state.newElement = next.newElement;
        change = next.newElement ? brief(next.newElement) : null;
      },
    } as never, { x: last[0], y: last[1] });
    steps.push({ count: trail.length, change });
  }
  const { activeTool, newElement, ...given } = state;
  return { points: points.flat(), state: given, steps };
});

writeFixture("shape", "draw_shape", { recognized, converted, previews });
console.log(kinds);
