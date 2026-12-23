import { ShapeCache } from "@excalidraw/element/shape";

import { rng, writeFixture } from "./fixture";
import { cut, elementMaker, TYPES, type AnyElement } from "./shape-scene";

const r = rng(7741);
const make = elementMaker(r);
const HEADS = [
  null, "arrow", "bar", "circle", "circle_outline", "triangle", "triangle_outline", "diamond", "diamond_outline",
  "cardinality_one", "cardinality_many", "cardinality_one_or_many", "cardinality_exactly_one", "cardinality_zero_or_one",
  "cardinality_zero_or_many",
] as const;
const COLORS = ["#1e1e1e", "#e03131", "#1971c280", "transparent", "rgb(10, 200, 30)", "teal"];

/** Compares within a tolerance, unlike a hash, and still notices any one value being off. */
const digest = (values: number[]) => {
  let sum = 0;
  values.forEach((v, i) => (sum += v * (1 + (i % 97) / 97)));
  return sum;
};
const hash = (text: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619) >>> 0;
  return h;
};

const describe = (shape: any) =>
  (shape === null ? [] : [shape].flat()).map((part: any) => {
    if (typeof part === "string") return { ink: [part.length, hash(part)] };
    const { stroke, strokeWidth, fill, fillStyle, fillWeight, strokeLineDash } = part.options;
    return {
      shape: part.shape,
      options: [stroke, strokeWidth, fill ?? "", fill ? fillStyle : "", fillWeight, strokeLineDash ?? []],
      sets: part.sets.map((s: any) => [s.type, s.ops.map((o: any) => o.op[0]).join(""), digest(s.ops.flatMap((o: any) => o.data))]),
    };
  });

const cases: unknown[] = [];
const add = (element: AnyElement) => {
  const config = {
    isExporting: r.next() < 0.3,
    theme: r.next() < 0.35 ? "dark" : "light",
    canvasBackgroundColor: r.pick(["#ffffff", "#f5faff", "transparent"]),
    valid: r.next() < 0.5,
  };
  ShapeCache.destroy();
  const shape = ShapeCache.generateElementShape(element, {
    ...config,
    embedsValidationStatus: new Map([[element.id, config.valid]]),
  } as any);
  cases.push({ element, config, shape: describe(shape) });
};

for (let i = 0; i < 24; i++) {
  for (const type of TYPES) {
    add(make(type, {
      strokeColor: r.pick(COLORS), fillStyle: r.pick(["solid", "hachure", "cross-hatch", "zigzag"]),
      ...(type === "embeddable" || type === "iframe" ? { strokeColor: r.pick(["transparent", "#1e1e1e"]) } : {}),
    }));
  }
}
for (let i = 0; i < 90; i++) {
  const arrow = make("arrow", { strokeColor: r.pick(COLORS), startArrowhead: HEADS[i % HEADS.length], endArrowhead: r.pick(HEADS) });
  if (i % 4 === 0) arrow.points = arrow.points.map(([x, y]: number[]) => [cut(x! / 12), cut(y! / 12)]);
  add(arrow);
}
add(make("arrow", { points: [], width: 0, height: 0, elbowed: false }));
add(make("arrow", { points: [[0, 0], [2e6, 0], [2e6, 40]], elbowed: true, roundness: null, startArrowhead: "bar" }));
add(make("line", { points: [[0, 0]], width: 0, height: 0 }));
add(make("rectangle", { width: 0, height: 0 }));
add(make("ellipse", { width: 0, height: 0 }));

writeFixture("shape", "shapes", cases);
