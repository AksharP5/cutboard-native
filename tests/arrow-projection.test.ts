import { expect, test } from "bun:test";
import { toBrandedType } from "@excalidraw/common";
import { renderLayers, type RenderLayer } from "../engine/render";
import { convertToExcalidrawElements, syncInvalidIndices, type AppState } from "../engine/upstream";
import { sourceArrowProjectionCases } from "./fixtures/arrow-projection";

const cases = sourceArrowProjectionCases();

function state(zoom = 1): Partial<AppState> {
  return { zoom: { value: toBrandedType<AppState["zoom"]["value"]>(zoom) } };
}

function expectSourceMetadata(layer: RenderLayer, fixture: typeof cases[number]) {
  const snap = layer.pixelSnap;
  expect(snap, fixture.name).toBeDefined();
  expect(snap!.origin, fixture.name).toEqual(fixture.snap.origin);
  expect(snap!.center, fixture.name).toEqual(fixture.snap.center);
  expect(snap!.angle, fixture.name).toBe(fixture.snap.angle);
  expect(snap!.padding, fixture.name).toBeCloseTo(fixture.snap.padding, 10);
  expect(snap!.sharedAnchor?.origin, fixture.name).toEqual(fixture.snap.sharedAnchor?.origin);
  if (fixture.snap.sharedAnchor) expect(snap!.sharedAnchor?.padding, fixture.name).toBeCloseTo(fixture.snap.sharedAnchor.padding, 10);
  else expect(snap!.sharedAnchor, fixture.name).toBeUndefined();
  if (fixture.hole) {
    expect(layer.fixedHole, fixture.name).toHaveLength(4);
    for (const axis of [0, 1, 2, 3] as const) expect(layer.fixedHole![axis], fixture.name).toBeCloseTo(fixture.hole[axis], 4);
  } else expect(layer.fixedHole, fixture.name).toBeUndefined();
}

test("arrow body and label metadata follows actual cached source origins and fixed clips across zoom, DPR, paths and arrowheads", async () => {
  expect(cases).toHaveLength(114);
  expect(new Set(cases.map(value => value.kind))).toEqual(new Set(["straight", "curved", "elbow"]));
  expect(new Set(cases.map(value => value.heads))).toEqual(new Set(["none", "start-only", "end-only", "both"]));
  expect(new Set(cases.map(value => value.zoom))).toEqual(new Set([0.25, 1, 4]));
  expect(new Set(cases.map(value => value.scale))).toEqual(new Set([1, 1.25, 1.5, 2]));
  for (const fixture of cases) {
    const before = structuredClone(fixture.elements);
    const layers = await renderLayers(fixture.elements, state(fixture.zoom), {});
    expect(layers.map(layer => layer.id), fixture.name).toEqual([fixture.bodyId, fixture.labelId]);
    const layer = layers.find(layer => layer.id === fixture.element.id)!;
    expectSourceMetadata(layer, fixture);
    expect(fixture.elements, fixture.name).toEqual(before);
    expect(fixture.elements.map(element => Reflect.get(element, "vendorProjection")), fixture.name).toEqual([
      { retained: true, role: "body" }, { retained: true, role: "label" },
    ]);
  }
  for (const kind of ["straight", "curved", "elbow"]) {
    const startOnly = cases.find(value => value.name === `arrow-${kind}-heads-start-only-body`)!;
    const both = cases.find(value => value.name === `arrow-${kind}-heads-both-body`)!;
    expect(startOnly.snap.padding).toBe(20);
    expect(both.snap.padding).toBe(40);
    const rotatedLabel = cases.find(value => value.name === `arrow-${kind}-quarter-turn-label`)!;
    expect(rotatedLabel.snap.sharedAnchor).toBeUndefined();
    const body = cases.find(value => value.name === `arrow-gpu-${kind}-body`)!;
    const label = cases.find(value => value.name === `arrow-gpu-${kind}-label`)!;
    expect(body.scroll).toEqual([0, 0]);
    expect(label.scroll).toEqual([0, 0]);
    expect(body.offset.every(value => Math.abs(value) > 0.001)).toBe(true);
    expect(label.offset.every(value => Math.abs(value) > 0.001)).toBe(true);
    expect(label.offset).not.toEqual(body.offset);
    expect(body.hole).not.toBeNull();
    expect(label.hole).toBeNull();
  }
});

test("split arrow layers stay adjacent at their body's paint position and preserve canonical order and unknown fields", async () => {
  const fixture = cases.find(value => value.name === "arrow-gpu-curved-body")!;
  const body = fixture.elements.find(element => element.id === fixture.bodyId)!, label = fixture.elements.find(element => element.id === fixture.labelId)!;
  const [cover] = convertToExcalidrawElements([{ id: "cover", type: "rectangle", x: 390, y: 280, width: 340, height: 170 }], { regenerateIds: false });
  const elements = syncInvalidIndices(structuredClone([label, cover!, body])), before = structuredClone(elements);
  const layers = await renderLayers(elements, state(), {});
  expect(layers.map(layer => layer.id)).toEqual(["cover", fixture.bodyId, fixture.labelId]);
  expect(elements).toEqual(before);
});

test("arrow vector caches and fixed holes survive camera changes while cache-ignore metadata remains observable", async () => {
  for (const kind of ["straight", "curved", "elbow"]) {
    const fixture = cases.find(value => value.name === `arrow-gpu-${kind}-body`)!;
    const before = structuredClone(fixture.elements), initial = await renderLayers(fixture.elements, state(), {});
    for (const zoom of [0.25, 1, 4]) {
      const layers = await renderLayers(fixture.elements, { ...state(zoom), scrollX: -3.125, scrollY: 2.625 }, {});
      for (const [index, layer] of layers.entries()) expect(layer).toBe(initial[index]);
    }
    const ignored = await renderLayers(fixture.elements, { ...state(), shouldCacheIgnoreZoom: true }, {});
    expect(ignored.map(layer => layer.id)).toEqual(initial.map(layer => layer.id));
    for (const [index, layer] of ignored.entries()) {
      expect(layer.pixelSnap).toBeUndefined();
      expect(layer.fixedHole).toEqual(initial[index]!.fixedHole);
      expect(layer.svg).toBe(initial[index]!.svg);
      expect(layer.version).not.toBe(initial[index]!.version);
    }
    expect(fixture.elements).toEqual(before);
  }
});

test("arrow projection keeps oblique and wide strokes combined while frame arrows remain unclipped", async () => {
  const fixture = cases.find(value => value.name === "arrow-gpu-straight-body")!;
  for (const fields of [{ angle: toBrandedType<typeof fixture.element.angle>(0.37) }, { strokeWidth: 5 }]) {
    const elements = fixture.elements.map(element => element.id === fixture.bodyId ? { ...element, ...fields } : element);
    const before = structuredClone(elements), layers = await renderLayers(elements, state(), {});
    expect(layers.map(layer => layer.id)).toEqual([fixture.bodyId]);
    expect(layers[0]!.pixelSnap).toBeUndefined();
    expect(layers[0]!.fixedHole).toBeUndefined();
    expect(elements).toEqual(before);
  }
  const boundary = fixture.elements.map(element => element.id === fixture.bodyId ? { ...element, strokeWidth: 4 } : element);
  const boundaryLayers = await renderLayers(boundary, state(), {});
  expect(boundaryLayers.map(layer => layer.id)).toEqual([fixture.bodyId, fixture.labelId]);
  expect(boundaryLayers[0]!.pixelSnap).toBeDefined();
  expect(boundaryLayers[0]!.fixedHole).toBeDefined();

  const [frame] = convertToExcalidrawElements([{ id: "frame", type: "frame", x: 400, y: 290, width: 100, height: 60, children: [] }], { regenerateIds: false });
  const framed = syncInvalidIndices([...fixture.elements.map(element => ({ ...element, frameId: frame!.id })), frame!]);
  const before = structuredClone(framed), frameLayers = await renderLayers(framed, state(), {}), body = frameLayers.find(layer => layer.id === fixture.bodyId)!;
  const unframed = (await renderLayers(fixture.elements, state(), {})).find(layer => layer.id === fixture.bodyId)!;
  expect(body.pixelSnap).toEqual(unframed.pixelSnap);
  expect(body.fixedHole).toEqual(unframed.fixedHole);
  expect(frameLayers.find(layer => layer.id === fixture.labelId)).toBeDefined();
  expect(framed).toEqual(before);
});
