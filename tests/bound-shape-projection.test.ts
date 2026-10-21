import { expect, test } from "bun:test";
import { toBrandedType } from "@excalidraw/common";
import { renderLayers } from "../engine/render";
import { convertToExcalidrawElements, syncInvalidIndices, type AppState } from "../engine/upstream";
import { sourceBoundShapeProjectionCases } from "./fixtures/bound-shape-projection";

const cases = sourceBoundShapeProjectionCases();
function state(zoom = 1): Partial<AppState> {
  return { zoom: { value: toBrandedType<AppState["zoom"]["value"]>(zoom) } };
}

test("bound diamond and ellipse projection metadata matches actual source cached body and label placements", async () => {
  expect(cases).toHaveLength(56);
  expect(new Set(cases.map(value => value.kind))).toEqual(new Set(["diamond", "ellipse"]));
  expect(new Set(cases.map(value => value.zoom))).toEqual(new Set([0.25, 1, 4]));
  expect(new Set(cases.map(value => value.scale))).toEqual(new Set([1, 1.25, 1.5, 2]));
  for (const fixture of cases) {
    const before = structuredClone(fixture.elements), layers = await renderLayers(fixture.elements, state(fixture.zoom), {});
    expect(layers.map(layer => layer.id), fixture.name).toEqual([fixture.bodyId, fixture.labelId]);
    const layer = layers.find(layer => layer.id === fixture.element.id)!, snap = layer.pixelSnap;
    expect(snap, fixture.name).toBeDefined();
    expect(snap!.origin, fixture.name).toEqual(fixture.snap.origin);
    expect(snap!.center, fixture.name).toEqual(fixture.snap.center);
    expect(snap!.angle, fixture.name).toBe(fixture.snap.angle);
    expect(snap!.padding, fixture.name).toBeCloseTo(fixture.snap.padding, 10);
    expect(snap!.sharedAnchor?.origin, fixture.name).toEqual(fixture.snap.sharedAnchor?.origin);
    if (fixture.snap.sharedAnchor) expect(snap!.sharedAnchor?.padding, fixture.name).toBeCloseTo(fixture.snap.sharedAnchor.padding, 10);
    else expect(snap!.sharedAnchor, fixture.name).toBeUndefined();
    expect(layer.fixedHole, fixture.name).toBeUndefined();
    expect(fixture.elements, fixture.name).toEqual(before);
    expect(fixture.elements.map(element => Reflect.get(element, "vendorProjection")), fixture.name).toEqual([
      { retained: true, kind: fixture.kind }, { retained: true, kind: fixture.kind },
    ]);
  }
  for (const kind of ["diamond", "ellipse"]) {
    const body = cases.find(value => value.name === `bound-${kind}-gpu-body`)!, label = cases.find(value => value.name === `bound-${kind}-gpu-label`)!;
    expect(body.scroll).toEqual([0, 0]);
    expect(label.scroll).toEqual([0, 0]);
    expect(body.snap.padding).toBe(20);
    expect(label.snap.padding).toBe(10);
    expect(body.offset.every(value => Math.abs(value) > 0.001)).toBe(true);
    expect(label.offset.every(value => Math.abs(value) > 0.001)).toBe(true);
    expect(body.offset).not.toEqual(label.offset);
    expect(cases.find(value => value.name === `bound-${kind}-zoom-1-dpr-1.25-label`)!.snap.padding).toBe(11.5);
    expect(cases.find(value => value.name === `bound-${kind}-quarter-turn-label`)!.snap.sharedAnchor).toBeUndefined();
  }
});

test("bound diamond and ellipse labels paint once beside their bodies without changing canonical order", async () => {
  for (const kind of ["diamond", "ellipse"]) {
    const fixture = cases.find(value => value.name === `bound-${kind}-gpu-body`)!;
    const body = fixture.elements.find(element => element.id === fixture.bodyId)!, label = fixture.elements.find(element => element.id === fixture.labelId)!;
    const [cover] = convertToExcalidrawElements([{ id: "cover", type: "rectangle", x: 390, y: 280, width: 340, height: 170 }], { regenerateIds: false });
    const elements = syncInvalidIndices(structuredClone([label, cover!, body])), before = structuredClone(elements);
    const layers = await renderLayers(elements, state(), {});
    expect(layers.map(layer => layer.id)).toEqual(["cover", fixture.bodyId, fixture.labelId]);
    expect(elements).toEqual(before);
  }
});

test("bound diamond and ellipse caches reuse source vectors across camera changes and publish cache-ignore metadata changes", async () => {
  for (const kind of ["diamond", "ellipse"]) {
    const fixture = cases.find(value => value.name === `bound-${kind}-gpu-body`)!;
    const before = structuredClone(fixture.elements), initial = await renderLayers(fixture.elements, state(), {});
    for (const zoom of [0.25, 1, 4]) {
      const layers = await renderLayers(fixture.elements, { ...state(zoom), scrollX: -3.125, scrollY: 2.625 }, {});
      for (const [index, layer] of layers.entries()) expect(layer).toBe(initial[index]);
    }
    const ignored = await renderLayers(fixture.elements, { ...state(), shouldCacheIgnoreZoom: true }, {});
    expect(ignored.map(layer => layer.id)).toEqual(initial.map(layer => layer.id));
    for (const [index, layer] of ignored.entries()) {
      expect(layer.pixelSnap).toBeUndefined();
      expect(layer.fixedHole).toBeUndefined();
      expect(layer.svg).toBe(initial[index]!.svg);
      expect(layer.version).not.toBe(initial[index]!.version);
    }
    expect(fixture.elements).toEqual(before);
  }
});

test("bound diamond and ellipse frame clips stay combined while oblique unclipped source passes stay unsnapped", async () => {
  for (const kind of ["diamond", "ellipse"]) {
    const fixture = cases.find(value => value.name === `bound-${kind}-gpu-body`)!;
    const oblique = fixture.elements.map(element => ({ ...element, angle: toBrandedType<typeof element.angle>(0.37) })), original = structuredClone(oblique);
    const passes = await renderLayers(oblique, state(), {});
    expect(passes.map(layer => layer.id)).toEqual([fixture.bodyId, fixture.labelId]);
    expect(passes.every(layer => layer.pixelSnap === undefined && layer.fixedHole === undefined)).toBe(true);
    expect(oblique).toEqual(original);
    const [frame] = convertToExcalidrawElements([{ id: "frame", type: "frame", x: 400, y: 290, width: 100, height: 60, children: [] }], { regenerateIds: false });
    const framed = syncInvalidIndices([...fixture.elements.map(element => ({ ...element, frameId: frame!.id })), frame!]), before = structuredClone(framed);
    const clipped = await renderLayers(framed, state(), {}), body = clipped.find(layer => layer.id === fixture.bodyId)!;
    expect(body.pixelSnap).toBeUndefined();
    expect(body.fixedHole).toBeUndefined();
    expect(clipped.find(layer => layer.id === fixture.labelId)).toBeUndefined();
    expect(framed).toEqual(before);
  }
});
