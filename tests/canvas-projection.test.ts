import { expect, test } from "bun:test";
import { toBrandedType } from "@excalidraw/common";
import { renderEditingLayer, renderEditingTextLayer, renderLayers, type RenderLayer } from "../engine/render";
import {
  convertToExcalidrawElements, createNativeCanvas, getDefaultAppState,
  type AppState, type BinaryFiles, type ExcalidrawElementSkeleton, type FileId,
} from "../engine/upstream";
import { sourceProjectionCases } from "./fixtures/canvas-projection";

function state(zoom = 1): Partial<AppState> {
  return { zoom: { value: toBrandedType<AppState["zoom"]["value"]>(zoom) } };
}

function projectedOrigin(snap: NonNullable<RenderLayer["pixelSnap"]>, zoom: number, scale: number, scroll: readonly [number, number]) {
  const a = zoom * Math.cos(snap.angle), b = zoom * Math.sin(snap.angle), c = -b, d = a;
  const cx = (snap.center[0] + scroll[0]) * scale, cy = (snap.center[1] + scroll[1]) * scale;
  const e = zoom * cx - a * cx - c * cy, f = zoom * cy - b * cx - d * cy;
  const x = (snap.origin[0] + scroll[0]) * scale - snap.padding;
  const y = (snap.origin[1] + scroll[1]) * scale - snap.padding;
  return [a * x + c * y + e, b * x + d * y + f] as const;
}

test("native metadata reproduces actual source cached-bitmap placement across zoom, fractional DPR, negative origins and quarter turns", async () => {
  const cases = sourceProjectionCases();
  expect(cases).toHaveLength(17);
  expect(new Set(cases.map(value => value.zoom))).toEqual(new Set([0.25, 1, 4]));
  expect(new Set(cases.map(value => value.scale))).toEqual(new Set([1, 1.25, 1.5, 2]));
  for (const fixture of cases) {
    const [layer] = await renderLayers([fixture.element], state(fixture.zoom), {});
    expect(layer?.pixelSnap, fixture.name).toBeDefined();
    const snap = layer!.pixelSnap!;
    expect(snap.origin, fixture.name).toEqual(fixture.snap.origin);
    expect(snap.center, fixture.name).toEqual(fixture.snap.center);
    expect(snap.angle, fixture.name).toBe(fixture.snap.angle);
    expect(snap.padding, fixture.name).toBe(20);
    expect(fixture.snap.padding, fixture.name).toBeCloseTo(snap.padding, 10);
    const unrounded = projectedOrigin(snap, fixture.zoom, fixture.scale, fixture.scroll);
    for (const axis of [0, 1] as const) {
      // The actual Napi Canvas affine matrix uses float32 translations at rotations.
      // Compare integer decisions exactly; allow only subpixel matrix noise in the offset.
      expect(Math.round(unrounded[axis]), fixture.name).toBe(fixture.snapped.origin[axis]);
      const offset = (Math.round(unrounded[axis]) - unrounded[axis]) / fixture.scale;
      expect(Math.abs(offset - fixture.offset[axis]), fixture.name).toBeLessThan(0.0001);
      expect(fixture.snapped.draw.slice(0, 2), fixture.name).toEqual([0, 0]);
    }
  }
  const positive = cases.find(value => value.name === "positive-half-tie")!;
  const negative = cases.find(value => value.name === "negative-half-tie")!;
  expect(positive.offset).toEqual([1 / 3, 1 / 3]);
  expect(negative.offset).toEqual([1 / 3, 1 / 3]);
  expect(negative.snapped.origin).toEqual([-166, -178]);
});

test("projection metadata stays limited to independent plain bodies, excluding fixed clips, combined labels, images and WYSIWYG layers", async () => {
  const skeletons: ExcalidrawElementSkeleton[] = [
    ...(["rectangle", "diamond", "ellipse", "stickynote", "line"] as const).map((type, index) => ({ id: type, type, x: index * 120 + 0.2, y: 0.2, width: 80, height: 60 })),
    { id: "labelled", type: "rectangle", x: 0, y: 150, width: 100, height: 80, label: { text: "Label" } },
    { id: "frame", type: "frame", x: 200, y: 150, width: 100, height: 100, children: [] },
    { id: "clipped", type: "rectangle", x: 190, y: 150, width: 120, height: 100, frameId: "frame" },
    { id: "image", type: "image", x: 400, y: 150, width: 80, height: 80, fileId: toBrandedType<FileId>("pixel") },
    { id: "oblique", type: "rectangle", x: 0, y: 300, width: 80, height: 60, angle: toBrandedType<NonNullable<ExcalidrawElementSkeleton["angle"]>>(0.37) },
    { id: "text", type: "text", x: 200, y: 300, text: "Draft" },
  ];
  const elements = convertToExcalidrawElements(skeletons, { regenerateIds: false });
  const files: BinaryFiles = { pixel: {
    id: toBrandedType<FileId>("pixel"), mimeType: "image/png", created: 1,
    dataURL: toBrandedType<BinaryFiles[string]["dataURL"]>(createNativeCanvas(1, 1).toDataURL("image/png")),
  } };
  const layers = await renderLayers(elements, state(), files);
  for (const id of ["rectangle", "diamond", "ellipse", "stickynote", "line"]) expect(layers.find(layer => layer.id === id)?.pixelSnap, id).toBeDefined();
  for (const id of ["labelled", "frame", "clipped", "image", "oblique", "text"]) {
    const layer = layers.find(layer => layer.id === id);
    expect(layer, id).toBeDefined();
    expect(layer!.pixelSnap, id).toBeUndefined();
  }
  const label = elements.find(element => element.type === "text" && element.containerId === "labelled")!;
  expect((await renderEditingLayer(elements, state(), files, label.id))?.pixelSnap).toBeUndefined();
  expect((await renderEditingTextLayer(elements, state(), files, label.id))?.pixelSnap).toBeUndefined();
  const ignored = await renderLayers(elements, { ...state(), shouldCacheIgnoreZoom: true }, files);
  expect(ignored.every(layer => layer.pixelSnap === undefined)).toBe(true);
});

test("plain body SVG cache remains reusable across source zoom and display scales while projection stays paint-only", async () => {
  const elements = convertToExcalidrawElements([{ id: "body", type: "rectangle", x: -100.2, y: 100.2, width: 101, height: 61 }], { regenerateIds: false });
  const before = structuredClone(elements), appState = { ...getDefaultAppState(), ...state() };
  const [initial] = await renderLayers(elements, appState, {});
  for (const zoom of [0.25, 1, 4]) for (const scale of [1, 1.25, 1.5, 2]) {
    const [layer] = await renderLayers(elements, { ...appState, ...state(zoom) }, {});
    expect(layer).toBe(initial);
    const origin = projectedOrigin(layer!.pixelSnap!, zoom, scale, [0, 0]);
    expect(origin.every(Number.isFinite)).toBe(true);
  }
  expect(elements).toEqual(before);
});
