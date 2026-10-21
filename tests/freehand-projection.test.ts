import { expect, test } from "bun:test";
import { getSizeFromPoints, toBrandedType } from "@excalidraw/common";
import { renderLayers } from "../engine/render";
import { getElementAbsoluteCoords, newFreeDrawElement, pointFrom, restoreElements, type AppState, type LocalPoint, type Radians } from "../engine/upstream";
import { sourceFreehandProjectionCases } from "./fixtures/freehand-projection";

const cases = sourceFreehandProjectionCases();

test("freehand projection metadata matches actual source cached placement across pressure, widths, zoom, DPR, quarter turns and dots", async () => {
  expect(cases).toHaveLength(153);
  expect(new Set(cases.map(fixture => fixture.name)).size).toBe(153);
  expect(cases.filter(fixture => fixture.kind === "stroke")).toHaveLength(144);
  expect(cases.filter(fixture => fixture.kind === "negative")).toHaveLength(4);
  expect(cases.filter(fixture => fixture.kind === "dot")).toHaveLength(4);
  expect(new Set(cases.map(fixture => fixture.pressureMode))).toEqual(new Set(["simulated", "explicit"]));
  expect(new Set(cases.map(fixture => fixture.element.strokeWidth))).toEqual(new Set([1, 2, 4]));
  expect(new Set(cases.map(fixture => fixture.zoom))).toEqual(new Set([0.25, 1, 4]));
  expect(new Set(cases.map(fixture => fixture.scale))).toEqual(new Set([1, 1.25, 1.5, 2]));
  expect(new Set(cases.map(fixture => fixture.element.angle))).toEqual(new Set([toBrandedType<Radians>(0), toBrandedType<Radians>(Math.PI / 2)]));
  for (const fixture of cases) {
    const before = structuredClone(fixture.elements);
    const layers = await renderLayers(fixture.elements, { zoom: { value: toBrandedType<AppState["zoom"]["value"]>(fixture.zoom) } }, {});
    expect(layers.map(layer => layer.id), fixture.name).toEqual([fixture.element.id]);
    const snap = layers[0]!.pixelSnap;
    expect(snap, fixture.name).toBeDefined();
    expect(snap!.origin, fixture.name).toEqual(fixture.snap.origin);
    expect(snap!.center, fixture.name).toEqual(fixture.snap.center);
    expect(snap!.angle, fixture.name).toBe(fixture.snap.angle);
    expect(snap!.padding, fixture.name).toBeCloseTo(fixture.snap.padding, 10);
    expect(fixture.snap.padding, fixture.name).toBe(fixture.element.strokeWidth * 12);
    expect(snap!.sharedAnchor, fixture.name).toBeUndefined();
    expect(layers[0]!.fixedHole, fixture.name).toBeUndefined();
    expect(fixture.elements, fixture.name).toEqual(before);
    expect(fixture.element.customData, fixture.name).toEqual({ projection: { retained: true, pressureMode: fixture.pressureMode } });
    expect(Reflect.get(fixture.element, "vendorProjection"), fixture.name).toEqual({ retained: true, kind: fixture.kind });
    expect(fixture.element.pressures, fixture.name).toHaveLength(fixture.pressureMode === "simulated" ? 0 : fixture.element.points.length);
  }
  const gpu = cases.find(fixture => fixture.name === "freehand-gpu-half-tie")!;
  expect(gpu.scroll).toEqual([0, 0]);
  expect(gpu.element.x).toBe(401);
  expect(gpu.element.y).toBe(301);
  expect(gpu.zoom).toBe(1);
  expect(gpu.scale).toBe(1.5);
  expect(gpu.offset.every(value => Math.abs(value) > 0.001)).toBe(true);
});

test("positive-only imported freehand paths retain source coordinates and stay outside the SVG origin-snap slice", async () => {
  for (const simulatePressure of [true, false]) for (const angle of [0, Math.PI / 2]) {
    const points = [[7, 9], [27, 12], [61, 47], [101, 61]].map(([x, y]) => pointFrom<LocalPoint>(x!, y!));
    const original = { ...newFreeDrawElement({ type: "freedraw", x: 101, y: 103, ...getSizeFromPoints(points),
      strokeWidth: 2, angle: toBrandedType<Radians>(angle), points, simulatePressure,
      pressures: simulatePressure ? [] : [0.15, 0.85, 0.3, 0.95],
    }), vendorProjection: { retained: true } };
    const [restored] = restoreElements([original], null);
    if (!restored || restored.type !== "freedraw") throw new Error("Source restore discarded the positive-only freehand fixture");
    expect(restored.points).toEqual(points);
    expect([restored.x, restored.y]).toEqual([original.x, original.y]);
    const [x1, y1] = getElementAbsoluteCoords(restored, new Map([[restored.id, restored]]));
    expect(x1).toBeGreaterThan(restored.x);
    expect(y1).toBeGreaterThan(restored.y);
    const before = structuredClone(restored), layers = await renderLayers([restored], {}, {});
    expect(layers.map(layer => layer.id)).toEqual([restored.id]);
    expect(layers[0]!.pixelSnap).toBeUndefined();
    expect(layers[0]!.svg).toContain("<path");
    expect(restored).toEqual(before);
    expect(Reflect.get(restored, "vendorProjection")).toEqual({ retained: true });
  }
});
