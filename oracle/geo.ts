import * as math from "@excalidraw/math";
import {
  BinaryHeap,
  easeOut,
  getCenterForBounds,
  getGridPoint,
  getSizeFromPoints,
  getSvgPathFromStroke,
  rescalePoints,
} from "@excalidraw/common";

import { rng, writeFixture } from "./fixture";

type P = math.LocalPoint;
type Case = [input: number[], output: (number | string)[]];

const r = rng(20261222);
const suites: Record<string, Case[]> = {};

/** Every case is a flat list of numbers in and out: points as x, y; booleans as 0 or 1; null as nothing. */
const flat = (value: unknown): (number | string)[] => {
  if (value === null || value === undefined) return [];
  if (typeof value === "number") return [value];
  if (typeof value === "string") return [value];
  if (typeof value === "boolean") return [value ? 1 : 0];
  if (Array.isArray(value)) return value.flatMap(flat);
  return Object.values(value).flatMap(flat);
};
const add = (name: string, input: unknown, output: unknown) => {
  (suites[name] ??= []).push([flat(input) as number[], flat(output)]);
};

const special = [0, 1, -1, 0.5, 100, 1e-5, -250.25];
/** Short inputs keep the fixture small; every output keeps full precision. */
const between = (min: number, max: number) => Number(r.range(min, max).toPrecision(5));
const n = (size = 500) => (r.next() < 0.15 ? r.pick(special) : between(-size, size));
const pos = (max = 300) => (r.next() < 0.1 ? 10 : between(0.5, max));
const p = (size?: number): P => math.pointFrom<P>(n(size), n(size));
const near = (a: P, size: number): P => math.pointFrom<P>(a[0] + between(-size, size), a[1] + between(-size, size));
const angle = () =>
  r.next() < 0.3 ? r.pick([0, Math.PI / 2, Math.PI, -Math.PI, (3 * Math.PI) / 2, 2 * Math.PI, 7]) : between(-10, 10);
const points = (count: number, size?: number) => Array.from({ length: count }, () => p(size));
const seg = () => math.lineSegment(p(), p());
const cubic = () => {
  const a = p();
  return r.next() < 0.1 ? math.curve(a, a, a, a) : math.curve(a, near(a, 300), near(a, 300), near(a, 300));
};

for (let i = 0; i < 80; i++) {
  const [a, b, c] = [angle(), angle(), angle()] as math.Radians[];
  add("normalizeRadians", a, math.normalizeRadians(a));
  add("isRightAngleRads", a, math.isRightAngleRads(a));
  add("radiansBetweenAngles", [a, b, c], math.radiansBetweenAngles(a, b, c));
  add("radiansDifference", [a, b], math.radiansDifference(a, b));
  const degrees = n(720) as math.Degrees;
  add("degreesToRadians", degrees, math.degreesToRadians(degrees));
  add("radiansToDegrees", a, math.radiansToDegrees(a));
  const [u, v, w] = [p(), p(), p()];
  add("cartesian2Polar", u, math.cartesian2Polar(u));
  add("pointRotateRads", [u, v, a], math.pointRotateRads(u, v, a));
  add("pointRotateDegs", [u, v, degrees], math.pointRotateDegs(u, v, degrees));
  add("pointCenter", [u, v], math.pointCenter(u, v));
  add("pointDistance", [u, v], math.pointDistance(u, v));
  add("pointDistanceSq", [u, v], math.pointDistanceSq(u, v));
  add("pointScaleFromOrigin", [u, v, degrees], math.pointScaleFromOrigin(u, v, degrees));
  add("isPointWithinBounds", [u, v, w], math.isPointWithinBounds(u, v, w));
  const close = near(u, 2e-4);
  add("pointsEqual", [u, close], math.pointsEqual(u, close));
  const [x, y] = [math.vectorFromPoint(u), math.vectorFromPoint(v)];
  add("vectorCross", [x, y], math.vectorCross(x, y));
  add("vectorDot", [x, y], math.vectorDot(x, y));
  add("vectorNormalize", x, math.vectorNormalize(x));
  add("vectorNormal", x, math.vectorNormal(x));
  const origin = near(u, 5);
  add("vectorFromPointThreshold", [u, origin, 4], math.vectorFromPoint(u, origin, 4));

  const value = r.next() < 0.3 ? r.int(-20, 20) / 8 : n(1000);
  const digits = r.int(0, 5);
  for (const [k, f] of (["round", "floor", "ceil"] as const).entries()) {
    add("round", [value, digits, k], math.round(value, digits, f));
    add("roundToStep", [value, 0.25, k], math.roundToStep(value, 0.25, f));
  }
  add("mathRound", value, Math.round(value));
  add("clamp", [value, -50, 80], math.clamp(value, -50, 80));
  add("easeOut", value / 1000, easeOut(value / 1000));
  const fixed = r.pick([value, value * 1e14, value * 1e17, r.int(-2000, 2000) / 200, value / 1e6]);
  add("toFixed", [fixed, digits], (fixed === 0 ? 0 : fixed).toFixed(digits));

  const ranges = [r.int(0, 9), r.int(0, 9), r.int(0, 9), r.int(0, 9)].map(Number);
  const [ra, rb] = [
    math.rangeInclusive(ranges[0]!, ranges[0]! + ranges[1]!),
    math.rangeInclusive(ranges[2]!, ranges[2]! + ranges[3]!),
  ];
  add("rangesOverlap", [ra, rb], math.rangesOverlap(ra, rb));
  add("rangeIntersection", [ra, rb], math.rangeIntersection(ra, rb));
  add("rangeIncludesValue", [5, ra], math.rangeIncludesValue(5, ra));
}

for (let i = 0; i < 120; i++) {
  const s = seg();
  const t = r.next() < 0.2 ? math.lineSegment(s[0], p()) : r.next() < 0.1 ? s : seg();
  add("linesIntersectAt", [s, t], math.linesIntersectAt(s as never, t as never));
  add("segmentsIntersectAt", [s, t], math.segmentsIntersectAt(s, t));
  add("lineSegmentIntersectionPoints", [s, t], math.lineSegmentIntersectionPoints(s, t));
  add("lineSegmentIntersectionPointsWide", [s, t, 40], math.lineSegmentIntersectionPoints(s, t, 40));
  add("lineSegmentsDistance", [s, t], math.lineSegmentsDistance(s, t));
  const at = r.next() < 0.4 ? math.lineSegmentPointAt(s, r.range(-0.2, 1.2)) : p();
  add("distanceToLineSegment", [at, s], math.distanceToLineSegment(at, s));
  add("lineSegmentClosestParameter", [at, s], math.lineSegmentClosestParameter(at, s));
  add("pointOnLineSegment", [at, s], math.pointOnLineSegment(at, s));
  const turn = angle() as math.Radians;
  add("lineSegmentRotate", [s, turn], math.lineSegmentRotate(s, turn));
  const [x, y] = [n(), n()];
  const box = math.rectangleFromNumberSequence<P>(x, y, x + pos(600), y + pos(600));
  const [x2, y2] = [n(), n()];
  const box2 = math.rectangleFromNumberSequence<P>(x2, y2, x2 + pos(600), y2 + pos(600));
  add("rectangleIntersectLineSegment", [box, s], math.rectangleIntersectLineSegment(box, s));
  add("rectangleIntersectRectangle", [box, box2], math.rectangleIntersectRectangle(box, box2));
  add("getCenterForBounds", box, getCenterForBounds([...box[0], ...box[1]] as never));
  const tri = [p(), p(), p()] as unknown as math.Triangle<P>;
  const inside = r.next() < 0.5 ? math.pointFrom<P>((tri[0][0] + tri[1][0] + tri[2][0]) / 3, (tri[0][1] + tri[1][1] + tri[2][1]) / 3) : p();
  add("triangleIncludesPoint", [tri, inside], math.triangleIncludesPoint(tri, inside));

  const center = p();
  const round = r.next() < 0.2;
  const half = pos();
  const e = math.ellipse(center, half, round ? half : pos());
  const q = r.next() < 0.1 ? center : near(center, 300);
  const l = r.next() < 0.1
    ? math.lineSegment(math.pointFrom<P>(center[0] - 400, center[1] + e.halfHeight), math.pointFrom<P>(center[0] + 400, center[1] + e.halfHeight))
    : math.lineSegment(near(center, 400), near(center, 400));
  add("ellipseIncludesPoint", [e, q], math.ellipseIncludesPoint(q, e));
  add("ellipseDistanceFromPoint", [e, q], math.ellipseDistanceFromPoint(q, e));
  add("ellipseTouchesPoint", [e, q, 30], math.ellipseTouchesPoint(q, e, 30));
  add("ellipseSegmentInterceptPoints", [e, l], math.ellipseSegmentInterceptPoints(e, l));
  add("ellipseLineIntersectionPoints", [e, l], math.ellipseLineIntersectionPoints(e, l as never));
}

for (let i = 0; i < 90; i++) {
  const c = cubic();
  const t = between(0, 1);
  const at = near(c[0], 300);
  const l = math.lineSegment(near(c[0], 200), near(c[3], 200));
  add("bezierEquation", [c, t], math.bezierEquation(c, t));
  add("curveTangent", [c, t], math.curveTangent(c, t));
  add("curveIntersectLineSegment", [c, l], math.curveIntersectLineSegment(c, l));
  add("curveIntersectLineSegmentFine", [c, l], math.curveIntersectLineSegment(c, l, { tolerance: 1e-4, iterLimit: 10 }));
  add("curveClosestParameter", [c, at], math.curveClosestParameter(c, at));
  add("curveClosestPoint", [c, at], math.curveClosestPoint(c, at));
  add("curvePointDistance", [c, at], math.curvePointDistance(c, at));
  add("curveLength", c, math.curveLength(c));
  add("curveLengthAtParameter", [c, t], math.curveLengthAtParameter(c, t));
  const percent = r.next() < 0.1 ? r.pick([0, 1, -1, 2]) : t;
  add("curvePointAtLength", [c, percent], math.curvePointAtLength(c, percent));
}

for (let i = 0; i < 40; i++) {
  const c = cubic();
  add("curveOffsetPoints", [c, 7.5, 6], math.curveOffsetPoints(c as never, 7.5, 6));
  add("offsetPointsForQuadraticBezier", [c[0], c[1], c[2], -4, 5], math.offsetPointsForQuadraticBezier(c[0] as never, c[1] as never, c[2] as never, -4, 5));
  const line = points(r.int(0, 7), 200);
  add("curveCatmullRomQuadraticApproxPoints", line, math.curveCatmullRomQuadraticApproxPoints(line as never));
  add("curveCatmullRomCubicApproxPoints", line, math.curveCatmullRomCubicApproxPoints(line));
  const chain = points(r.int(3, 6), 120);
  const bezier = math.curveToBezier(chain as never, 0.25);
  add("curveToBezier", chain, bezier);
  add("pointsOnBezierCurves", bezier, math.pointsOnBezierCurves(bezier, 20));
  add("pointsOnBezierCurvesSimplified", bezier, math.pointsOnBezierCurves(bezier, 1, 6));

  const cloud = r.next() < 0.2 ? Array.from({ length: 8 }, () => math.pointFrom<P>(r.int(0, 3), r.int(0, 3))) : points(r.int(1, 12), 200);
  add("simplify", cloud, math.simplify(cloud as never, 40));
  add("polygonFromPoints", cloud, math.polygonFromPoints([...cloud]));
  add("polygonIsClosed", cloud, math.polygonIsClosed(cloud));
  add("polygonSignedArea", cloud, math.polygonSignedArea(cloud));
  const hull = math.convexHull(cloud);
  add("convexHull", cloud, hull);
  add("simplifyConvexPolygon", hull, math.simplifyConvexPolygon(hull, 0.9));
  for (let k = 0; k < 3; k++) {
    const at = k === 0 && cloud.length ? cloud[0]! : p(200);
    const closed = math.polygonFromPoints([...cloud]);
    add("polygonIncludesPoint", [at, closed], math.polygonIncludesPoint(at, closed));
    add("polygonIncludesPointNonZero", [at, closed], math.polygonIncludesPointNonZero(at as never, closed as never));
  }
  if (cloud.length > 1) {
    const axes = math.principalAxes(cloud);
    add("principalAxes", cloud, axes);
    add("orientPrincipalAxes", cloud, math.orientPrincipalAxes(cloud, axes));
    add("principalCoords", cloud, math.principalCoords(cloud, axes, 1.5));
    add("elongation", cloud, math.elongation(axes));
    const xs = cloud.map(([x]) => x);
    add("skewness", xs, math.skewness(xs));
    add("kurtosis", xs, math.kurtosis(xs));
  }
  add("getSizeFromPoints", cloud, getSizeFromPoints(cloud));
  for (const dimension of [0, 1] as const) {
    for (const normalize of [false, true]) {
      const size = pos();
      add("rescalePoints", [dimension, size, normalize, cloud], rescalePoints(dimension, size, cloud, normalize));
    }
  }
  const grid = r.pick([0, 5, 20, 12.5]);
  const [gx, gy] = [n(), n()];
  add("getGridPoint", [gx, gy, grid], getGridPoint(gx, gy, (grid || null) as never));
  add("getSvgPathFromStroke", [i % 2, cloud], getSvgPathFromStroke(cloud as never, i % 2 === 1));

  const seed = r.int(1, 2 ** 31);
  const random = new math.Random(seed);
  add("random", seed, [random.next(), random.next(), random.next(), random.next()]);
}

/** Heap scripts: 0 push node score, 1 pop, 2 remove node, 3 rescore node score. Output is each popped node, then the drain. */
for (let i = 0; i < 25; i++) {
  const scores: number[] = [];
  const heap = new BinaryHeap<number>((node) => scores[node]!);
  const script: number[] = [];
  const popped: number[] = [];
  const live = new Set<number>();
  for (let step = 0; step < 40; step++) {
    const op = r.pick([0, 0, 0, 1, 2, 3]);
    if (op === 0) {
      const node = scores.length;
      scores.push(r.int(0, 12));
      script.push(0, node, scores[node]!);
      heap.push(node);
      live.add(node);
    } else if (op === 1) {
      script.push(1, 0, 0);
      const node = heap.pop();
      popped.push(node ?? -1);
      if (node !== null) live.delete(node);
    } else if (live.size) {
      const node = r.pick([...live]);
      if (op === 2) {
        script.push(2, node, 0);
        heap.remove(node);
        live.delete(node);
      } else {
        scores[node]! -= r.int(0, 5);
        script.push(3, node, scores[node]!);
        heap.rescoreElement(node);
      }
    }
  }
  while (heap.size()) popped.push(heap.pop()!);
  add("binaryHeap", script, popped);
}

writeFixture("geo", "geo", suites);
