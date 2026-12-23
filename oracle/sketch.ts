import { getStroke, getStrokePoints } from "perfect-freehand";
import { rough } from "@excalidraw/sloppy";
import { parsePath, serialize, absolutize, normalize } from "@excalidraw/sloppy/pathData";
import { LaserPointer } from "@excalidraw/laser-pointer";
import { getSvgPathFromStroke } from "@excalidraw/common";
import { newFreeDrawElement } from "@excalidraw/element";
import {
  getFreedrawFillPolygon,
  getFreedrawMaxStrokeRadius,
  getFreedrawOutlinePoints,
  getFreedrawStrokeCenterPoints,
  ShapeCache,
} from "@excalidraw/element/shape";
import { AnimatedTrail } from "@excalidraw/excalidraw/animatedTrail";

import type { Drawable, OpSet, Options } from "@excalidraw/sloppy";

import { rng, writeFixture } from "./fixture";

type Point = [number, number];

const generator = rough.generator();
const realRandom = Math.random;

/** Stands in for `Math.random` so that unseeded shapes and the dots fill can be compared too. */
function withEntropy<T>(entropy: number, run: () => T): T {
  Math.random = rng(entropy).next;
  try {
    return run();
  } finally {
    Math.random = realRandom;
  }
}

function draw(kind: string, args: any[], options: Options, entropy: number): Drawable {
  return withEntropy(entropy, () => (generator as any)[kind](...structuredClone(args), { ...options }));
}

// ---------------------------------------------------------------------------
// digests: one hash of the exact bits and one of the values on a 1e-6 grid

const bits = new DataView(new ArrayBuffer(8));
const hashNumber = (hash: number, value: number) => {
  bits.setFloat64(0, value === 0 ? 0 : value);
  hash = Math.imul(hash ^ bits.getUint32(0), 16777619);
  return Math.imul(hash ^ bits.getUint32(4), 16777619);
};

/** The grid is shifted to where no value sits next to a boundary, so an error of an ulp can't change the hash. */
function digest(values: number[]) {
  let shift = 0;
  let clearance = -1;
  for (let step = 0; step < 32; step++) {
    let nearest = 1;
    for (const value of values) {
      const at = value * 1e6 + step / 32;
      const fraction = at - Math.floor(at);
      nearest = Math.min(nearest, fraction, 1 - fraction);
    }
    if (nearest > clearance) {
      clearance = nearest;
      shift = step / 32;
    }
  }
  let exact = 2166136261;
  let grid = 2166136261;
  for (const value of values) {
    exact = hashNumber(exact, value);
    grid = hashNumber(grid, Math.floor(value * 1e6 + shift));
  }
  return [values.length, exact >>> 0, grid >>> 0, shift];
}

const OPS = { move: 0, lineTo: 1, bcurveTo: 2 };
const flat = (set: OpSet) => set.ops.flatMap(({ op, data }) => [OPS[op], ...data]);

// ---------------------------------------------------------------------------
// random shapes

const FILLS = ["hachure", "cross-hatch", "solid", "zigzag", "zigzag-line", "dots", "dashed"] as const;
const round = (value: number, digits: number) => Number(value.toFixed(digits));

function shapeCase(r: ReturnType<typeof rng>, full: boolean) {
  const kind = r.pick(["line", "rectangle", "rectangle", "ellipse", "ellipse", "circle", "linearPath", "ellipseArc", "curve", "curve", "polygon", "path", "path"]);
  const options: Options = {};
  const maybe = (chance: number, set: () => void) => r.next() < chance && set();
  options.seed = r.next() < 0.04 ? 0 : r.int(1, 2 ** 31);
  options.roughness = r.pick([0, 1, 2, 1, 0.5, 2.5, 1 / 3, 4]);
  if (r.next() < 0.5) {
    // as `generateRoughOptions` sets them
    const width = r.pick([1, 2, 4, 1.25, 0.5]);
    Object.assign(options, { strokeWidth: width, fillWeight: width / 2, hachureGap: width * 4, curveFitting: 1 });
  } else {
    maybe(0.5, () => (options.strokeWidth = r.pick([1, 2, 3.7])));
    maybe(0.2, () => (options.hachureGap = r.pick([2, 5.5, 11, 0])));
    maybe(0.2, () => (options.fillWeight = r.pick([0.5, 3])));
    maybe(0.2, () => (options.curveFitting = r.next()));
  }
  maybe(0.75, () => {
    options.fill = "#ffc9c9";
    options.fillStyle = r.pick(FILLS);
  });
  maybe(0.05, () => (options.fill = "none"));
  maybe(0.1, () => (options.stroke = "none"));
  maybe(0.2, () => (options.bowing = r.pick([0, 0.5, 3, -2])));
  maybe(0.2, () => (options.maxRandomnessOffset = r.pick([0, 1, 5])));
  maybe(0.2, () => (options.curveTightness = r.pick([0.5, 1, -0.5])));
  maybe(0.2, () => (options.curveStepCount = r.pick([3, 5, 20])));
  maybe(0.2, () => (options.hachureAngle = r.pick([0, 45, -90, 90, 60, 17.3])));
  maybe(0.2, () => (options.dashOffset = r.pick([3, 10])));
  maybe(0.2, () => (options.dashGap = r.pick([0, 4, 9])));
  maybe(0.2, () => (options.zigzagOffset = r.pick([3, 8])));
  maybe(0.3, () => (options.disableMultiStroke = true));
  maybe(0.2, () => (options.disableMultiStrokeFill = true));
  maybe(0.35, () => (options.preserveVertices = true));
  maybe(0.1, () => (options.fillShapeRoughnessGain = r.pick([0, 2])));

  const dense = options.fill === "#ffc9c9" && ["dots", "dashed", "zigzag-line"].includes(options.fillStyle!);
  // Upstream never returns from a dashed or zigzag-line fill without a gap, and a gap of 0 means 0.1 elsewhere.
  if (dense && options.hachureGap === 0) options.hachureGap = 6;
  const limit = full ? 90 : dense || options.hachureGap === 0 ? 250 : r.pick([30, 200, 200, 800, 5000]);
  const size = () => {
    const chance = r.next();
    if (chance < 0.04) return 0;
    if (chance < 0.08) return r.pick([0.01, 0.5, 1]);
    if (chance < 0.16) return -round(r.range(0, limit), 2);
    return chance < 0.4 ? r.int(1, limit) : chance < 0.9 ? round(r.range(0, limit), 3) : r.range(0, limit);
  };
  const at = () => (r.next() < 0.5 ? 0 : round(r.range(-limit, limit), 2));
  const points = (min: number, max: number): Point[] => {
    const count = r.int(min, max);
    const spread = Math.abs(size()) || 10;
    const out = Array.from({ length: count }, (_, i): Point =>
      i === 0 && r.next() < 0.6 ? [0, 0] : [round(r.range(-spread, spread), 2), round(r.range(-spread, spread), 2)],
    );
    if (out.length && r.next() < 0.3) out.push([...out[0]]);
    if (out.length && r.next() < 0.1) out.push([...out[out.length - 1]]);
    return out;
  };

  let args: any[];
  switch (kind) {
    case "line":
      args = [at(), at(), size(), size()];
      break;
    case "rectangle":
    case "ellipse":
      args = [at(), at(), size(), size()];
      break;
    case "circle":
      args = [at(), at(), size()];
      break;
    case "ellipseArc":
      args = [at(), at(), size(), size(), r.pick([0, 1, -2.5, r.range(-7, 7)]), r.pick([0, Math.PI, -1, 9, r.range(-7, 7)])];
      break;
    case "linearPath":
      args = [points(0, full ? 5 : 12)];
      break;
    case "polygon":
      args = [points(1, full ? 5 : 12)];
      break;
    case "curve":
      args = [points(1, full ? 5 : 30)];
      break;
    default:
      maybe(0.25, () => (options.simplification = r.pick([0.2, 0.5, 0.9, 1])));
      args = [pathString(r, Math.abs(size()) || 10, full ? 4 : 8)];
  }
  return { kind, args, options, entropy: r.int(1, 2 ** 31) };
}

function pathString(r: ReturnType<typeof rng>, spread: number, max: number) {
  const n = () => (r.next() < 0.3 ? r.int(-spread, spread) : round(r.range(-spread, spread), r.int(0, 6)));
  const pair = () => `${n()}${r.pick([" ", ",", ", "])}${n()}`;
  if (r.next() < 0.3) {
    const [w, h] = [spread, round(spread * r.next(), 2)];
    const c = round(Math.min(w, h) / 4, 3);
    return `M ${c} 0 L ${w - c} 0 Q ${w} 0, ${w} ${c} L ${w} ${h - c} Q ${w} ${h}, ${w - c} ${h} L ${c} ${h} Q 0 ${h}, 0 ${h - c} L 0 ${c} Q 0 0, ${c} 0`;
  }
  let d = r.next() < 0.9 ? `${r.pick(["M", "m"])}${pair()}` : "";
  for (let i = r.int(1, max); i > 0; i--) {
    const key = r.pick([..."LlLlCcQqSsTtHhVvAaZzMm"]);
    const repeat = "Zz".includes(key) || r.next() < 0.8 ? 1 : 2;
    d += `${r.pick([" ", ""])}${key}`;
    for (let j = 0; j < repeat; j++) {
      const lower = key.toLowerCase();
      if (j) d += " ";
      if ("lmt".includes(lower)) d += pair();
      if ("hv".includes(lower)) d += n();
      if ("qs".includes(lower)) d += `${pair()} ${pair()}`;
      if (lower === "c") d += `${pair()} ${pair()} ${pair()}`;
      if (lower === "a") d += `${r.next() < 0.1 ? 0 : Math.abs(n())} ${Math.abs(n())} ${r.pick([0, 30, -45])} ${r.int(0, 1)} ${r.int(0, 1)} ${pair()}`;
    }
  }
  return d;
}

const setTypes = { path: 0, fillPath: 1, fillSketch: 2 };

{
  const r = rng(1);
  const cases = Array.from({ length: 420 }, () => {
    const input = shapeCase(r, true);
    const drawable = draw(input.kind, input.args, input.options, input.entropy);
    return {
      ...input,
      sets: drawable.sets.map((set) => [setTypes[set.type], flat(set)]),
    };
  });
  writeFixture("sketch", "shapes", cases.filter((c) => JSON.stringify(c.sets).length < 9000));
}

for (const part of [1, 2]) {
  const r = rng(100 + part);
  const cases = Array.from({ length: 2500 }, () => {
    const input = shapeCase(r, false);
    const drawable = draw(input.kind, input.args, input.options, input.entropy);
    return { ...input, sets: drawable.sets.map((set) => [setTypes[set.type], ...digest(flat(set))]) };
  });
  writeFixture("sketch", `shape_digests_${part}`, cases);
}

// ---------------------------------------------------------------------------
// path strings

{
  const r = rng(7);
  const strings = [
    "", "  ", "M0 0", "M0,0Z", "M0 0 L10 10z l5 5", "5 5 5", "L5 5", "l5 5 5 5", "M1-2-3-4", "M.5.5.25.75", "M1. 2.L3 4",
    "M1e2 1E-2 L+5 -0.0", "M0 0 L5", "M0 0 5", "M0 0 X5", "M0 0 L5 5 # 3", "M0 0Z5", "M- 5 -\t6 L-\n7 8", "M0 0 a 1 1 0 01 5 5",
    "M0 0 A 5 5 0 1 0 10 0", "M10 10 A 0 5 0 1 0 10 0", "M10 10 A 5 5 0 1 0 10 10", "M0 0 A 1 1 30 0 1 100 50", "M0 0 L", "MM", "M0 0 L 5 L 5",
    "M0 0 L1e 5", "M0 0 L1e999 5", "M0 0 L--5 5", "M0 0L5 5M1 1m2 2 3 3zL9 9", "Z", "M1 2 3 4 T 5 6 7 8 S 1 2 3 4 Q 1 1 2 2 T 3 3",
    ...Array.from({ length: 280 }, () => pathString(r, r.pick([1, 50, 3000]), 8)),
  ];
  const attempt = <T>(run: () => T): T | null => {
    try {
      return run();
    } catch {
      return null;
    }
  };
  const unbounded = new Set(["M0 0Z5"]);
  const cases = strings.map((d) => {
    const segments = unbounded.has(d) ? null : attempt(() => parsePath(d));
    if (!segments) return { d };
    const options: Options = { seed: 5, roughness: 0.7 };
    const drawable = attempt(() => generator.path(d, options));
    const decimals = r.int(0, 3);
    return {
      d,
      parsed: serialize(segments),
      absolute: serialize(absolutize(segments)),
      normal: normalize(absolutize(segments)).flatMap(({ key, data }) => [{ M: 0, L: 1, C: 2, Z: 3 }[key], ...data]),
      decimals,
      svg: drawable && drawable.sets.map((set) => [generator.opsToPath(set), generator.opsToPath(set, decimals)]),
    };
  });
  writeFixture("sketch", "path_data", cases);
}

const NUMBERS = [
  0, -0, 1, -1, 0.1, 0.005, 1.005, 1.045, -0.125, 0.125, 0.375, 2.675, 1e-3, 1e-4, 1.5e-4, 1e-5, 1.23456e-5, 1e-6, 9.5e-7, 1e-7, 1.5e-7, -1.234e-9, 5e-324,
  999999.995, 1e14, 1e15, 123456789012345.67, 1e16, 1.5e16, 123456789012345680, 1e17, 1e20, 1.2345e20, 1e21, 1.5e21, -1.2345e22, 1e25, 1e300, 1.7976931348623157e308,
  35184372088831.995, 35184372088832.125, 70368744177664.015, 0.0009765625, 0.004999999999999999, 0.29, 0.57, 1.15, 4.35, 100.01, 8.0, 16.999999999999996,
];
{
  const r = rng(11);
  const values = [
    ...NUMBERS,
    ...Array.from({ length: 1500 }, () => r.pick([1, -1]) * r.range(0, 1) * 10 ** r.int(-9, 18)),
    ...Array.from({ length: 500 }, () => r.int(-100000, 100000) / 1000),
    ...Array.from({ length: 500 }, () => (r.int(-100000, 100000) * 2 + 1) / 8),
  ];
  const TO_FIXED_PRECISION = /(\s?[A-Z]?,?-?[0-9]*\.[0-9]{0,2})(([0-9]|e|-)*)/g;
  writeFixture("sketch", "numbers", values.map((x) => [x, `${x}`, x.toFixed(2), `${+x.toFixed(3)}`, `${x}`.replace(TO_FIXED_PRECISION, "$1")]));
}

{
  const r = rng(12);
  const cases = Array.from({ length: 60 }, () => {
    const input = shapeCase(r, true);
    const drawable = draw(input.kind, input.args, input.options, input.entropy);
    return { ...input, infos: generator.toPaths(drawable).map((info) => [info.d, info.stroke, info.strokeWidth, info.fill]) };
  });
  writeFixture("sketch", "path_infos", cases.filter((c) => JSON.stringify(c.infos).length < 12000));
}

// ---------------------------------------------------------------------------
// freehand strokes

function gesture(r: ReturnType<typeof rng>, count: number): Point[] {
  const points: Point[] = [[0, 0]];
  let heading = r.range(-3, 3);
  const speed = r.pick([0.4, 3, 12, 40]);
  const wobble = r.pick([0.1, 0.5, 2.5]);
  const digits = r.pick([0, 2, 4, 15]);
  while (points.length < count) {
    const [x, y] = points[points.length - 1];
    heading += r.range(-wobble, wobble);
    const step = r.next() < 0.05 ? 0 : speed * r.next();
    points.push([round(x + Math.cos(heading) * step, digits), round(y + Math.sin(heading) * step, digits)]);
  }
  return points;
}

const EASINGS = {
  Linear: (t: number) => t,
  OutSine: (t: number) => Math.sin((t * Math.PI) / 2),
  OutQuad: (t: number) => t * (2 - t),
  OutCubic: (t: number) => --t * t * t + 1,
};
const strokeSize = (r: ReturnType<typeof rng>, full: boolean) => (full ? r.pick([1, 1, 2, 3, 5, 12]) : r.pick([0, 1, 2, 3, 4, 8, 20, 60, 200]));
const flatPoints = (points: number[][]) => points.flatMap(([x, y]) => [x, y]);

for (const full of [true, false]) {
  const r = rng(full ? 21 : 22);
  const result = (values: number[]) => (full ? values : digest(values));
  const cases = Array.from({ length: full ? 120 : 600 }, () => {
    const points = gesture(r, strokeSize(r, full)).slice(0, r.next() < 0.03 ? 0 : undefined);
    const pressures = r.next() < 0.5 ? points.map(() => round(r.next(), 3)) : [];
    if (pressures.length > 2 && r.next() < 0.2) pressures.length -= 2;
    const easing = r.pick(Object.keys(EASINGS)) as keyof typeof EASINGS;
    const taper = () => r.pick([undefined, undefined, undefined, false, true, 0, 30]);
    const cap = () => r.pick([undefined, true, false]);
    const input = {
      size: r.pick([1, 4.25, 8.5, 16, 17, 40, 0]),
      thinning: r.pick([0, 0.6, 0.5, -0.5, 0.98]),
      smoothing: r.pick([0, 0.5, 0.9]),
      streamline: r.pick([0, 0.2, 0.5, 0.8]),
      simulatePressure: r.next() < 0.5,
      last: r.next() < 0.7,
      start: { cap: cap(), taper: taper() },
      end: { cap: cap(), taper: taper() },
    };
    const options = { ...input, easing: EASINGS[easing] };
    const ink = points.map(([x, y], i) => (i < pressures.length ? [x, y, pressures[i]] : [x, y]));
    return {
      points: flatPoints(points),
      pressures,
      easing,
      options: input,
      center: result(getStrokePoints(ink, options).flatMap((p) => [...p.point.slice(0, 2), p.pressure, ...p.vector, p.distance, p.runningLength])),
      outline: result(flatPoints(getStroke(ink, options))),
    };
  });
  writeFixture("sketch", full ? "strokes" : "stroke_digests", cases);
}

// `getSvgPathFromStroke` in shape.ts is private: the shape generator returns what it makes.
const freedrawSvgPath = (element: any): string => (ShapeCache.generateElementShape(element, null) as any[]).at(-1);

for (const full of [true, false]) {
  const r = rng(full ? 31 : 32);
  const cases = Array.from({ length: full ? 60 : 500 }, () => {
    const points = gesture(r, Math.max(1, strokeSize(r, full))).slice(0, r.next() < 0.04 ? 0 : undefined);
    if (points.length > 4 && r.next() < 0.4) points.push([...points[0]]);
    const simulatePressure = r.next() < 0.5;
    const pressures = simulatePressure ? [] : points.map(() => round(r.next(), 3));
    const constant = r.next() < 0.5;
    const streamline = r.pick([0.5, 0.2, 0, 0.35]);
    const strokeWidth = r.pick([0.5, 1, 1.25, 2, 4]);
    const element = newFreeDrawElement({
      type: "freedraw", x: 0, y: 0, points: points as any, pressures, simulatePressure, strokeWidth,
      strokeOptions: { variability: constant ? "constant" : "variable", streamline },
    } as any);
    const outline = getFreedrawOutlinePoints(element);
    const center = flatPoints(getFreedrawStrokeCenterPoints(element));
    const polygon = points.length > 2 ? flatPoints(getFreedrawFillPolygon(element) as any) : [];
    const values = (list: number[]) => (full ? list : digest(list));
    return {
      points: flatPoints(points), pressures, simulatePressure, constant, streamline, strokeWidth,
      radius: getFreedrawMaxStrokeRadius(element),
      outline: values(flatPoints(outline)),
      center: values(center),
      polygon: values(polygon),
      ...(full ? { svg: points.length || !simulatePressure ? freedrawSvgPath(element) : "" } : {}),
    };
  });
  writeFixture("sketch", full ? "freedraw" : "freedraw_digests", cases);
}

// ---------------------------------------------------------------------------
// laser

const easeOut = (k: number) => 1 - Math.pow(1 - k, 4);
const decay = (now: number, time: number, length: number) => (c: any) =>
  Math.min(
    easeOut((length - Math.min(length, c.totalLength - c.currentIndex)) / length),
    easeOut(Math.max(0, 1 - (now - c.pressure) / time)),
  );

for (const full of [true, false]) {
  const r = rng(full ? 41 : 42);
  const cases = Array.from({ length: full ? 90 : 700 }, () => {
    const points = gesture(r, strokeSize(r, full) || 1);
    const now = r.pick([0, 400, 1500]);
    const mapping = r.pick(["one", "pressure", "fixed", "decay", "decay"]);
    const times = points.map((_, i) => (mapping === "decay" ? i * 5 : r.pick([0, 0.05, 0.6, 1])));
    const options = {
      size: r.pick([0.3, 2, 5, 14]),
      streamline: r.pick([0, 0.2, 0.4, 0.45]),
      simplify: r.pick([0, 0, 0.1, 1]),
      simplifyPhase: r.pick(["output", "input"] as const),
      keepHead: r.next() < 0.3,
    };
    const override = r.pick([null, 1.5, 9]);
    const pointer = new LaserPointer({
      ...options,
      sizeMapping: {
        one: () => 1,
        pressure: (c: any) => Math.max(0.1, c.pressure),
        fixed: () => 1.75,
        decay: decay(now, 1000, 50),
      }[mapping]!,
    });
    points.forEach(([x, y], i) => pointer.addPoint([x, y, times[i]]));
    if (r.next() < 0.5) pointer.close();
    const values = (list: number[]) => (full ? list : digest(list.map((x) => (Number.isNaN(x) ? 1e9 : x))));
    return {
      points: flatPoints(points), times, now, mapping, options, override,
      center: values(pointer.getStrokeCenterline().flat()),
      outline: values(flatPoints(pointer.getStrokeOutline(override ?? undefined))),
      ...(full ? { svg: getSvgPathFromStroke(points), open: getSvgPathFromStroke(points, false) } : {}),
    };
  });
  writeFixture("sketch", full ? "laser" : "laser_digests", cases);
}

{
  const r = rng(51);
  const realNow = performance.now;
  let clock = 0;
  performance.now = () => clock;
  const window = { requestAnimationFrame: () => 0, cancelAnimationFrame: () => {} };
  const cases = Array.from({ length: 25 }, () => {
    const state = { zoom: { value: r.pick([1, 0.5, 2.3]) }, scrollX: r.int(-90, 90), scrollY: r.int(-90, 90), offsetLeft: 7, offsetTop: 11 };
    const attributes: Record<string, string> = {};
    const element = { setAttribute: (key: string, value: string) => (attributes[key] = value), parentNode: undefined };
    const app = { state, ownerDocument: { createElementNS: () => element }, ownerWindow: window };
    const [time, length] = r.pick([[1000, 50], [200, 10]]);
    const keepHead = r.next() < 0.4;
    clock = 0;
    const trail = new AnimatedTrail(app as any, {
      size: 5, simplify: 0, streamline: 0.4, keepHead, sizeMapping: (c) => decay(clock, time, length)(c),
    });
    const steps: any[] = [];
    for (let stroke = 0; stroke < 2; stroke++) {
      const points = gesture(r, r.int(3, 14));
      points.forEach(([x, y], i) => {
        clock += r.int(1, 20);
        i ? trail.addPointToPath(x, y) : trail.startPath(x, y);
        steps.push([i ? "add" : "start", clock, x, y]);
      });
      if (r.next() < 0.8) {
        trail.endPath();
        steps.push(["end", clock]);
      }
      for (let frame = 0; frame < 3; frame++) {
        clock += r.pick([5, 90, 700]);
        const more = (trail as any).onFrame();
        steps.push(["frame", clock, more, more ? attributes.d : "", (trail as any).pastTrails.length]);
      }
    }
    return { view: [state.zoom.value, state.scrollX, state.scrollY, 7, 11], time, length, keepHead, steps };
  });
  performance.now = realNow;
  writeFixture("sketch", "trails", cases);
}
process.exit(0);
