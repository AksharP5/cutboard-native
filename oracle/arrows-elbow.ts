import { silence, bind, fixedPoint, sceneOf, shapes, stateOf, written } from "./arrows-scene";
import { rng, writeFixture } from "./fixture";
import { cut, elementMaker, short, type AnyElement } from "./shape-scene";

const { mutateElement } = await import("@excalidraw/element/mutateElement");
const { updateElbowArrowRoute, validateElbowPoints } = await import("@excalidraw/element/elbowArrow");
const { getArrowLocalFixedPoints } = await import("@excalidraw/element/binding");
silence();

const r = rng(20261224);
const HEADS = [null, "arrow", "arrow", "triangle", "bar", "circle", "diamond_outline", "cardinality_many"] as const;
const segmentsOf = (list: AnyElement[]) => list.map((s) => [s.index, ...s.start, ...s.end].map(short));
const near = (p: number[], reach: number) => p.map((v) => cut(v + r.range(-reach, reach)));

const cases: unknown[] = [];
const seen: Record<string, number> = {};
let thrown = 0;

for (let n = 0; n < 310; n++) {
  const make = elementMaker(r, 420);
  const list = shapes(r, r.int(1, 4), 420, make);
  const arrow = make("arrow", {
    elbowed: true, roundness: null, angle: 0, points: [[0, 0], [cut(r.range(-300, 300)), 0]],
    fixedSegments: null, startIsSpecial: null, endIsSpecial: null,
    startArrowhead: r.pick(HEADS), endArrowhead: r.pick(HEADS),
  });
  arrow.width = Math.abs(arrow.points[1][0]);
  arrow.height = 0;
  for (const end of ["startBinding", "endBinding"] as const) {
    if (r.next() < 0.3) continue;
    const mode = r.pick(["orbit", "orbit", "orbit", "inside"]);
    bind(arrow, end, r.pick(list), fixedPoint(r, mode), mode);
  }
  if (r.next() < 0.03) arrow.endBinding = { elementId: "gone", fixedPoint: [0.5, 1.1], mode: "orbit" };
  const elements = [...list, arrow];
  if (r.next() < 0.5) elements.reverse();
  const { scene, at } = sceneOf(elements);
  const map = scene.getNonDeletedElementsMap();
  const before = elements.map(written);
  const steps: unknown[] = [];

  // Fixed segments are written as what changes about them, so that the ones that stay compare exactly equal.
  const apply = (name: string, updates: AnyElement, options: AnyElement = {}, fixed: AnyElement = null) => {
    const plain = structuredClone(updates);
    let threw = false;
    try {
      scene.mutateElement(arrow, updates, options);
    } catch {
      threw = true;
      thrown++;
    }
    const { fixedSegments, startBinding, endBinding, ...rest } = plain;
    steps.push([
      "mutate",
      { ...rest, ...(fixed ?? (fixedSegments ? { fixedSegments: segmentsOf(fixedSegments) } : {})), ...(startBinding !== undefined ? { startBinding } : {}), ...(endBinding !== undefined ? { endBinding } : {}) },
      options, threw ? null : stateOf(arrow, at),
    ]);
    seen[name] = (seen[name] ?? 0) + 1;
  };
  const drag = () => ({
    ...(r.next() < 0.85 ? { isDragging: true } : {}),
    ...(r.next() < 0.15 ? { isBindingEnabled: false } : {}),
    ...(r.next() < 0.2 ? { isMidpointSnappingEnabled: false } : {}),
    ...(r.next() < 0.25 ? { startInside: r.next() < 0.5 } : {}),
    ...(r.next() < 0.25 ? { endInside: r.next() < 0.5 } : {}),
  });
  const bound = () => {
    const [a, b] = getArrowLocalFixedPoints(arrow, map);
    return { points: [a, b].map((p) => [short(p[0]), short(p[1])]) };
  };

  apply("bound", bound());
  for (let step = r.int(5, 9); step > 0; step--) {
    const last = arrow.points.length - 1;
    switch (r.pick(["ends", "drag", "drag", "fix", "fix", "fix", "release", "tidy", "shape", "shape", "resize", "move", "rebind", "route"])) {
      case "ends":
        apply("ends", { points: [near(arrow.points[0], 60), near(arrow.points[last], 160)] });
        break;
      case "drag": {
        // The dragged end mostly lands on or near a shape.
        const target = r.pick(list);
        const to = r.next() < 0.7
          ? [target.x + target.width * r.range(-0.15, 1.15) - arrow.x, target.y + target.height * r.range(-0.15, 1.15) - arrow.y]
          : near(arrow.points[last], 200);
        const end = r.next() < 0.5;
        const moved = to.map((v) => cut(v));
        apply("drag", { points: end ? [arrow.points[0], moved] : [moved, arrow.points[last]] }, drag());
        break;
      }
      case "fix": {
        const index = r.int(1, last);
        const [a, b] = [arrow.points[index - 1], arrow.points[index]];
        const by = cut(r.range(-90, 90));
        const across = Math.abs(a[0] - b[0]) > Math.abs(a[1] - b[1]);
        const shift = (p: number[]) => (across ? [p[0], (a[1] as number) + by] : [(a[0] as number) + by, p[1]]);
        const others = (arrow.fixedSegments ?? []).filter((s: AnyElement) => s.index !== index);
        const fixed = [...others, { index, start: shift(a), end: shift(b) }].sort((x, y) => x.index - y.index);
        apply("fix", { fixedSegments: fixed }, {}, { fix: [index, by] });
        break;
      }
      case "release": {
        if (!arrow.fixedSegments?.length) break;
        const out = step % arrow.fixedSegments.length;
        apply("release", { fixedSegments: arrow.fixedSegments.filter((_: unknown, i: number) => i !== out) }, {}, { release: out });
        break;
      }
      case "tidy":
        apply("tidy", {});
        break;
      case "shape": {
        const target = r.pick(list);
        const change = r.pick([
          { x: cut(target.x + r.range(-120, 120)), y: cut(target.y + r.range(-120, 120)) },
          { width: cut(r.range(1, 300)), height: cut(r.range(1, 300)) },
          { angle: cut(r.range(0, 6.2), 4) },
        ]);
        mutateElement(target, map, change);
        steps.push(["shape", at.get(target.id), change]);
        apply("shape", bound());
        break;
      }
      case "resize": {
        const [sx, sy] = [r.pick([-1, 1]) * cut(r.range(0.5, 2)), r.pick([-1, 1]) * cut(r.range(0.5, 2))];
        const points = arrow.points.map((p: number[]) => [short(p[0]! * sx), short(p[1]! * sy)]);
        apply("resize", {
          x: cut(arrow.x + r.range(-50, 50)), y: cut(arrow.y + r.range(-50, 50)), width: short(arrow.width * Math.abs(sx)), height: short(arrow.height * Math.abs(sy)), angle: 0, points,
          ...(arrow.fixedSegments ? { fixedSegments: arrow.fixedSegments.map((s: AnyElement) => ({ index: s.index, start: points[s.index - 1], end: points[s.index] })) } : {}),
        });
        break;
      }
      case "move":
        apply("move", { x: cut(arrow.x + r.range(-90, 90)), y: cut(arrow.y + r.range(-90, 90)), points: arrow.points.map((p: number[]) => [short(p[0]!), short(p[1]!)]) });
        break;
      case "rebind": {
        const end = r.pick(["startBinding", "endBinding"]);
        const mode = r.pick(["orbit", "orbit", "inside"]);
        const binding = r.next() < 0.35 ? null : { elementId: r.pick(list).id, fixedPoint: fixedPoint(r, mode), mode };
        const both = r.next() < 0.3 ? { startBinding: null, endBinding: null } : {};
        apply("rebind", { [end]: binding, ...both, points: [arrow.points[0], arrow.points[last]] });
        break;
      }
      case "route": {
        const heads = { startArrowhead: r.pick(HEADS), endArrowhead: r.pick(HEADS) };
        Object.assign(arrow, heads);
        let update: AnyElement = null;
        try {
          update = updateElbowArrowRoute(arrow, map);
        } catch {}
        if (update) Object.assign(arrow, update);
        steps.push(["route", heads, update ? stateOf(arrow, at) : null]);
        seen.route = (seen.route ?? 0) + 1;
        break;
      }
    }
  }
  cases.push({ elements: before, arrow: at.get(arrow.id), steps });
}

const checks: unknown[] = [];
for (let i = 0; i < 60; i++) {
  const points = [[0, 0]];
  for (let k = r.int(0, 5); k > 0; k--) points.push(points.at(-1)!.map((v) => cut(v + r.pick([0, 0, r.range(-1.5, 1.5), r.range(-50, 50)]))));
  checks.push([points, validateElbowPoints(points as never), validateElbowPoints(points as never, 0.1)]);
}

writeFixture("shape", "elbow", { cases, validate: checks });
console.log(seen, { thrown });
