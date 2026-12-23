import { arrayToMap, getSizeFromPoints } from "@excalidraw/common";
import { computeBucketFillPolygon, isRestylableFill, type BucketFillOptions } from "@excalidraw/element/bucketFill";

import { rng, writeFixture } from "./fixture";
import { cut, elementMaker, type AnyElement } from "./shape-scene";
import { brief } from "./text-scene";

const r = rng(770011);
type Maker = ReturnType<typeof elementMaker>;
type Scene = { elements: AnyElement[]; clicks: number[][]; options?: Partial<BucketFillOptions> };

const TYPES = ["rectangle", "rectangle", "diamond", "ellipse", "line", "line", "freedraw", "frame", "stickynote", "text", "image", "arrow", "magicframe", "embeddable"] as const;
const STROKES = ["#1e1e1e", "#1e1e1e", "#1e1e1e", "#1e1e1e", "transparent", "#e0313180"];

const painted = (e: AnyElement): AnyElement => {
  if (!["frame", "magicframe"].includes(e.type)) e.strokeColor = r.pick(STROKES);
  if (r.next() < 0.08) e.opacity = r.pick([0, 40]);
  return e;
};
const straight = (make: Maker, from: number[], to: number[], props: AnyElement = {}) =>
  make("line", { x: cut(from[0]!), y: cut(from[1]!), points: [[0, 0], [cut(to[0]! - from[0]!), cut(to[1]! - from[1]!)]], width: cut(Math.abs(to[0]! - from[0]!)), height: cut(Math.abs(to[1]! - from[1]!)), polygon: false, angle: 0, backgroundColor: "transparent", ...props });
const spots = (count: number, reach: number) => Array.from({ length: count }, () => [cut(r.range(-reach, reach)), cut(r.range(-reach, reach))]);

/** Clicks near the middle of elements, where there is more to find. */
const within = (count: number, elements: AnyElement[]) =>
  Array.from({ length: count }, () => {
    const e = r.pick(elements);
    const p = e.points ? e.points[Math.floor(e.points.length / 2)] : [e.width / 2, e.height / 2];
    return [cut(e.x + p[0] + r.range(-12, 12)), cut(e.y + p[1] + r.range(-12, 12))];
  });

/** Shapes, lines and strokes of every kind on top of each other. */
const pile = (): Scene => {
  const make = elementMaker(r, 130);
  const elements = Array.from({ length: r.int(2, 9) }, () => painted(make(r.pick(TYPES), r.next() < 0.6 ? { angle: 0 } : {})));
  return { elements, clicks: [...spots(1, 160), ...within(4, elements)] };
};

/** A net of lines whose ends stop short of each other by up to twice what counts as closed, or run past. */
const net = (): Scene => {
  const make = elementMaker(r, 200);
  const elements: AnyElement[] = [];
  const count = r.int(2, 4);
  const end = () => r.range(-9, 7);
  for (let i = 0; i <= count; i++) {
    const at = (i / count) * 300 - 150;
    const lean = r.range(-15, 15);
    elements.push(straight(make, [-150 + end(), at + lean], [150 + end(), at - lean], { roundness: null }));
    elements.push(straight(make, [at - lean, -150 + end()], [at + lean, 150 + end()], { roundness: null }));
  }
  if (r.next() < 0.4) elements.splice(r.int(0, elements.length), 0, painted(make(r.pick(TYPES))));
  return { elements, clicks: spots(4, 150) };
};

/**
 * Islands in a shape, some in each other, some touching its outline. Scenes with few points to spend have no
 * ellipses: which of two mirrored points is dropped there hangs on the last bit of a cosine.
 */
const islands = (): Scene => {
  const make = elementMaker(r, 90);
  const maxGeneratedPoints = r.next() < 0.3 ? r.pick([4, 6, 12, 30]) : undefined;
  const round = maxGeneratedPoints ? [] : (["ellipse"] as const);
  const outer = make(r.pick(["rectangle", "diamond", ...round]), { x: -200, y: -200, width: 400, height: 400, angle: 0, roundness: r.pick([null, { type: 3 }]), arc: null });
  const elements = [outer, ...Array.from({ length: r.int(1, 6) }, () => painted(make(r.pick(["rectangle", "diamond", "line", "freedraw", "text", ...round]), { width: cut(r.range(10, 90)), height: cut(r.range(10, 90)) })))];
  if (r.next() < 0.3) elements.push(elements.shift()!);
  return { elements, clicks: [...spots(3, 150), ...within(1, elements)], ...(maxGeneratedPoints ? { options: { maxGeneratedPoints } } : {}) };
};

/** Squares of four lines, near the edges of the boxes that are searched. */
const farAway = (): Scene => {
  const make = elementMaker(r, 200);
  const half = r.pick([300, 505, 508, 512, 700, 1000, 1030, 2100, 4000, 4096, 5000]);
  const corners = [[-half, -half], [half, -half], [half, half], [-half, half]];
  const elements = corners.map((corner, i) => straight(make, corner, corners[(i + 1) % 4]!, { roundness: null }));
  if (r.next() < 0.6) elements.push(painted(make(r.pick(TYPES))));
  if (r.next() < 0.5) elements.push(straight(make, [-half, r.range(-half, half)], [half, r.range(-half, half)]));
  return { elements, clicks: [[0, 0], ...spots(2, half)] };
};

const strict = (): Scene => ({ ...pile(), options: { maxBoundarySegments: r.pick([3, 20, 60]), minArea: r.pick([4, 3000]), snapEpsilon: r.pick([0.5, 2]), gapTolerance: r.pick([0, 6, 20]) } });

const makers = [pile, pile, pile, net, net, islands, islands, farAway, strict];
const failed: Record<string, number> = {};
const scenes = Array.from({ length: 190 }, (_, i) => {
  const { elements, clicks, options } = makers[i % makers.length]!();
  const drawn = elements.map(brief);
  if (r.next() < 0.2) elements[0].isDeleted = drawn[0]!.isDeleted = true;
  const live = () => elements.filter((e) => !e.isDeleted);
  const place = (id: string) => elements.findIndex((e) => e.id === id);
  const fills = clicks.map((point, k) => {
    const map = arrayToMap(live());
    const result = computeBucketFillPolygon({ point: point as never, elements: live() as never, elementsMap: map as never, options });
    if (!result.ok) {
      failed[result.reason] = (failed[result.reason] ?? 0) + 1;
      return { point, reason: result.reason };
    }
    const points = result.scenePoints;
    const out = {
      point, owner: result.ownerId === null ? null : place(result.ownerId), boundaries: result.boundaryElementIds.map(place),
      index: place(result.insertion.elementId) + (result.insertion.placement === "above" ? 1 : 0), points: points.flat(),
      same: live().filter((e) => e.type === "line").map((e) => isRestylableFill({ hitElement: e, scenePoints: points, elementsMap: map as never })),
    };
    // Later clicks see this fill, as they would in the editor.
    if (k < clicks.length - 1 && r.next() < 0.6) {
      const [x, y] = points[0]!;
      const { width, height } = getSizeFromPoints(points);
      elements.splice(out.index, 0, {
        ...elementMaker(r)("line", { id: `fill${k}`, x, y, width, height, points: points.map((p) => [p[0] - x, p[1] - y]), polygon: true, roundness: null, angle: 0 }),
        strokeColor: r.next() < 0.8 ? "transparent" : "#1e1e1e", backgroundColor: r.pick(["#ffc9c9", "#a5d8ff80"]), fillStyle: "solid", strokeStyle: "solid", opacity: 100, strokeWidth: 1, roughness: 1, seed: 77, isDeleted: false, boundElements: null,
      });
      const fill = elements[out.index]!;
      return { ...out, fill: [fill.strokeColor, fill.backgroundColor] };
    }
    return out;
  });
  return { elements: drawn, options: options ?? null, fills };
});
writeFixture("shape", "bucket_fill", scenes);
console.log(scenes.flatMap((s) => s.fills).length, "clicks,", failed);
