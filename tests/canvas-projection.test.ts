import { expect, test } from "bun:test";
import { toBrandedType } from "@excalidraw/common";
import { renderEditingLayer, renderEditingTextLayer, renderLayers, type RenderLayer } from "../engine/render";
import {
  convertToExcalidrawElements, createNativeCanvas, getDefaultAppState,
  type AppState, type BinaryFiles, type ExcalidrawElementSkeleton, type FileId,
} from "../engine/upstream";
import { sourceBoundTextProjectionCases, sourceProjectionCases, sourceUnboundTextProjectionCases } from "./fixtures/canvas-projection";

function state(zoom = 1): Partial<AppState> {
  return { zoom: { value: toBrandedType<AppState["zoom"]["value"]>(zoom) } };
}

function projectedOrigin(snap: NonNullable<RenderLayer["pixelSnap"]>, zoom: number, scale: number, scroll: readonly [number, number], origin = snap.origin, padding = snap.padding) {
  const a = zoom * Math.cos(snap.angle), b = zoom * Math.sin(snap.angle), c = -b, d = a;
  const cx = (snap.center[0] + scroll[0]) * scale, cy = (snap.center[1] + scroll[1]) * scale;
  const e = zoom * cx - a * cx - c * cy, f = zoom * cy - b * cx - d * cy;
  const x = (origin[0] + scroll[0]) * scale - padding;
  const y = (origin[1] + scroll[1]) * scale - padding;
  return [a * x + c * y + e, b * x + d * y + f] as const;
}

function snappedOrigin(snap: NonNullable<RenderLayer["pixelSnap"]>, zoom: number, scale: number, scroll: readonly [number, number]) {
  if (!snap.sharedAnchor) return projectedOrigin(snap, zoom, scale, scroll).map(Math.round);
  const anchor = projectedOrigin(snap, zoom, scale, scroll, snap.sharedAnchor.origin, snap.sharedAnchor.padding);
  const dx = (snap.origin[0] - snap.sharedAnchor.origin[0]) * scale + snap.sharedAnchor.padding - snap.padding;
  const dy = (snap.origin[1] - snap.sharedAnchor.origin[1]) * scale + snap.sharedAnchor.padding - snap.padding;
  const a = zoom * Math.cos(snap.angle), b = zoom * Math.sin(snap.angle), c = -b, d = a;
  return [Math.round(anchor[0]) + Math.round(a * dx + c * dy + 1e-6), Math.round(anchor[1]) + Math.round(b * dx + d * dy + 1e-6)];
}

async function expectSourcePlacement(fixture: ReturnType<typeof sourceProjectionCases>[number], padding: number) {
  const before = structuredClone(fixture.elements);
  const layers = await renderLayers(fixture.elements, state(fixture.zoom), {});
  const layer = layers.find(layer => layer.id === fixture.element.id);
  expect(layer?.pixelSnap, fixture.name).toBeDefined();
  const snap = layer!.pixelSnap!;
  expect(snap.origin, fixture.name).toEqual(fixture.snap.origin);
  expect(snap.center, fixture.name).toEqual(fixture.snap.center);
  expect(snap.angle, fixture.name).toBe(fixture.snap.angle);
  expect(snap.padding, fixture.name).toBe(padding);
  expect(fixture.snap.padding, fixture.name).toBeCloseTo(snap.padding, 10);
  expect(snap.sharedAnchor, fixture.name).toEqual(fixture.snap.sharedAnchor);
  const unrounded = projectedOrigin(snap, fixture.zoom, fixture.scale, fixture.scroll);
  const snapped = snappedOrigin(snap, fixture.zoom, fixture.scale, fixture.scroll);
  for (const axis of [0, 1] as const) {
    // The actual Napi Canvas affine matrix uses float32 translations at rotations.
    // Compare integer decisions exactly; allow only subpixel matrix noise in the offset.
    expect(snapped[axis], fixture.name).toBe(fixture.snapped.origin[axis]);
    const offset = (snapped[axis]! - unrounded[axis]) / fixture.scale;
    expect(Math.abs(offset - fixture.offset[axis]), fixture.name).toBeLessThan(0.0001);
    expect(fixture.snapped.draw.slice(0, 2), fixture.name).toEqual([0, 0]);
  }
  expect(fixture.elements, fixture.name).toEqual(before);
}

test("native metadata reproduces actual source cached-bitmap placement across zoom, fractional DPR, negative origins and quarter turns", async () => {
  const cases = sourceProjectionCases();
  expect(cases).toHaveLength(17);
  expect(new Set(cases.map(value => value.zoom))).toEqual(new Set([0.25, 1, 4]));
  expect(new Set(cases.map(value => value.scale))).toEqual(new Set([1, 1.25, 1.5, 2]));
  for (const fixture of cases) await expectSourcePlacement(fixture, 20);
  const positive = cases.find(value => value.name === "positive-half-tie")!;
  const negative = cases.find(value => value.name === "negative-half-tie")!;
  expect(positive.offset).toEqual([1 / 3, 1 / 3]);
  expect(negative.offset).toEqual([1 / 3, 1 / 3]);
  expect(negative.snapped.origin).toEqual([-166, -178]);
});

test("independent text uses the actual source font-size padding and bitmap anchor across fractional DPR and zoom", async () => {
  const cases = sourceUnboundTextProjectionCases();
  expect(cases).toHaveLength(16);
  expect(new Set(cases.map(value => value.zoom))).toEqual(new Set([0.25, 1, 4]));
  expect(new Set(cases.map(value => value.scale))).toEqual(new Set([1, 1.25, 1.5, 2]));
  for (const fixture of cases) {
    if (fixture.element.type !== "text") throw new Error("Expected source free text");
    expect(fixture.element.containerId, fixture.name).toBeNull();
    await expectSourcePlacement(fixture, fixture.element.fontSize / 2);
  }
  expect(cases.find(value => value.name === "text-positive-half-tie")!.offset).toEqual([1 / 3, 1 / 3]);
  expect(cases.find(value => value.name === "text-negative-half-tie")!.offset).toEqual([1 / 3, 1 / 3]);
  expect(cases.find(value => value.name === "text-zoom-1-dpr-1.25")!.snap.padding).toBe(11.5);
  expect(cases.find(value => value.name === "text-quarter-turn")!.offset.some(value => Math.abs(value) > 0.001)).toBe(true);
  const gpu = cases.find(value => value.name === "free-text-gpu-half-tie")!;
  expect(gpu.scroll).toEqual([0, 0]);
  expect(gpu.offset).toEqual([1 / 3, 1 / 3]);
});

test("rectangle-bound body and label metadata matches independently observed source cached origins and shared-anchor rounding", async () => {
  const cases = sourceBoundTextProjectionCases();
  expect(cases).toHaveLength(32);
  expect(new Set(cases.map(value => value.zoom))).toEqual(new Set([0.25, 1, 4]));
  expect(new Set(cases.map(value => value.scale))).toEqual(new Set([1, 1.25, 1.5, 2]));
  for (const fixture of cases) {
    const isLabel = fixture.element.type === "text";
    await expectSourcePlacement(fixture, fixture.element.type === "text" ? fixture.element.fontSize / 2 : 20);
    expect(fixture.elements, fixture.name).toHaveLength(2);
    if (isLabel && fixture.element.angle === 0) expect(fixture.snap.sharedAnchor?.padding, fixture.name).toBe(20);
    else expect(fixture.snap.sharedAnchor, fixture.name).toBeUndefined();
  }
  const oddPadding = cases.find(value => value.name === "bound-text-zoom-1-dpr-1.25-label")!;
  expect(oddPadding.snap.padding).toBe(11.5);
  for (const name of ["positive", "negative"]) {
    const body = cases.find(value => value.name === `bound-text-${name}-half-tie-body`)!;
    expect(body.offset).toEqual([1 / 3, 1 / 3]);
  }
  const quarterTurn = cases.find(value => value.name === "bound-text-quarter-turn-label")!;
  expect(quarterTurn.snap.sharedAnchor).toBeUndefined();
  expect(quarterTurn.offset.some(value => Math.abs(value) > 0.001)).toBe(true);
  const body = cases.find(value => value.name === "bound-text-gpu-half-tie-body")!;
  const label = cases.find(value => value.name === "bound-text-gpu-half-tie-label")!;
  expect(body.scroll).toEqual([0, 0]);
  expect(label.scroll).toEqual([0, 0]);
  expect(body.offset).toEqual([1 / 3, 1 / 3]);
  expect(label.offset.every(value => Math.abs(value) > 0.001)).toBe(true);
  expect(label.offset).not.toEqual(body.offset);
  expect(Math.round(label.unrounded.origin[0])).not.toBe(label.snapped.origin[0]);
});

test("projection metadata permits unclipped shape labels while excluding fixed clips, unsupported bound containers, images and WYSIWYG glyphs", async () => {
  const skeletons: ExcalidrawElementSkeleton[] = [
    ...(["rectangle", "diamond", "ellipse", "stickynote", "line"] as const).map((type, index) => ({ id: type, type, x: index * 120 + 0.2, y: 0.2, width: 80, height: 60 })),
    { id: "labelled", type: "rectangle", x: 0, y: 150, width: 100, height: 80, label: { text: "Label" } },
    { id: "frame", type: "frame", x: 200, y: 150, width: 100, height: 100, children: [] },
    { id: "clipped", type: "rectangle", x: 190, y: 150, width: 120, height: 100, frameId: "frame" },
    { id: "clipped-labelled", type: "rectangle", x: 190, y: 150, width: 120, height: 100, frameId: "frame", label: { text: "Clipped" } },
    { id: "oblique-arrow-labelled", type: "arrow", x: 0, y: 450, width: 180, height: 0, angle: toBrandedType<NonNullable<ExcalidrawElementSkeleton["angle"]>>(0.37), label: { text: "Arrow" } },
    { id: "diamond-labelled", type: "diamond", x: 200, y: 450, width: 180, height: 80, label: { text: "Diamond" } },
    { id: "ellipse-labelled", type: "ellipse", x: 600, y: 450, width: 180, height: 80, label: { text: "Ellipse" } },
    { id: "sticky-labelled", type: "stickynote", x: 800, y: 450, width: 180, height: 160, label: { text: "Sticky" } },
    { id: "oblique-labelled", type: "rectangle", x: 400, y: 450, width: 180, height: 80, angle: toBrandedType<NonNullable<ExcalidrawElementSkeleton["angle"]>>(0.37), label: { text: "Oblique label" } },
    { id: "image", type: "image", x: 400, y: 150, width: 80, height: 80, fileId: toBrandedType<FileId>("pixel") },
    { id: "oblique", type: "rectangle", x: 0, y: 300, width: 80, height: 60, angle: toBrandedType<NonNullable<ExcalidrawElementSkeleton["angle"]>>(0.37) },
    { id: "text", type: "text", x: 200, y: 300, text: "Draft" },
    { id: "oblique-text", type: "text", x: 400, y: 300, text: "Oblique", angle: toBrandedType<NonNullable<ExcalidrawElementSkeleton["angle"]>>(0.37) },
    { id: "clipped-text", type: "text", x: 190, y: 150, text: "Clipped text", frameId: "frame" },
    { id: "orphan-label", type: "text", x: 400, y: 400, text: "Missing container" },
  ];
  const elements = convertToExcalidrawElements(skeletons, { regenerateIds: false }).map(element =>
    element.id === "orphan-label" && element.type === "text" ? { ...element, containerId: "missing-container" } : element);
  const files: BinaryFiles = { pixel: {
    id: toBrandedType<FileId>("pixel"), mimeType: "image/png", created: 1,
    dataURL: toBrandedType<BinaryFiles[string]["dataURL"]>(createNativeCanvas(1, 1).toDataURL("image/png")),
  } };
  const layers = await renderLayers(elements, state(), files);
  for (const id of ["rectangle", "diamond", "ellipse", "stickynote", "line", "text", "labelled", "diamond-labelled", "ellipse-labelled"]) expect(layers.find(layer => layer.id === id)?.pixelSnap, id).toBeDefined();
  for (const id of ["frame", "clipped", "clipped-labelled", "oblique-arrow-labelled", "sticky-labelled", "oblique-labelled", "image", "oblique", "oblique-text", "clipped-text", "orphan-label"]) {
    const layer = layers.find(layer => layer.id === id);
    expect(layer, id).toBeDefined();
    expect(layer!.pixelSnap, id).toBeUndefined();
  }
  const label = elements.find(element => element.type === "text" && element.containerId === "labelled")!;
  expect(layers.find(layer => layer.id === label.id)?.pixelSnap?.sharedAnchor).toEqual({ origin: [0, 150], padding: 20 });
  for (const containerId of ["diamond-labelled", "ellipse-labelled"]) {
    const text = elements.find(element => element.type === "text" && element.containerId === containerId)!;
    const bodyIndex = layers.findIndex(layer => layer.id === containerId);
    expect(layers[bodyIndex + 1]?.id, containerId).toBe(text.id);
    expect(layers[bodyIndex + 1]?.pixelSnap?.sharedAnchor, containerId)
      .toEqual({ origin: layers[bodyIndex]!.pixelSnap!.origin, padding: 20 });
  }
  expect((await renderEditingLayer(elements, state(), files, label.id))?.pixelSnap).toEqual(layers.find(layer => layer.id === "labelled")?.pixelSnap);
  for (const containerId of ["clipped-labelled", "oblique-arrow-labelled", "sticky-labelled"]) {
    const text = elements.find(element => element.type === "text" && element.containerId === containerId)!;
    expect(layers.find(layer => layer.id === text.id), containerId).toBeUndefined();
  }
  const obliqueLabel = elements.find(element => element.type === "text" && element.containerId === "oblique-labelled")!;
  expect(layers.find(layer => layer.id === obliqueLabel.id)?.pixelSnap).toBeUndefined();
  expect((await renderEditingTextLayer(elements, state(), files, label.id))?.pixelSnap).toBeUndefined();
  expect((await renderEditingTextLayer(elements, state(), files, "text"))?.pixelSnap).toBeUndefined();
  const ignored = await renderLayers(elements, { ...state(), shouldCacheIgnoreZoom: true }, files);
  expect(ignored.every(layer => layer.pixelSnap === undefined)).toBe(true);
});

test("independent body and text SVG caches remain reusable across source zoom and display scales while projection stays paint-only", async () => {
  const elements = convertToExcalidrawElements([
    { id: "body", type: "rectangle", x: -100.2, y: 100.2, width: 101, height: 61 },
    { id: "free-text", type: "text", x: 101, y: 103, text: "Fractional padding", fontSize: 23 },
  ], { regenerateIds: false });
  const before = structuredClone(elements), appState = { ...getDefaultAppState(), ...state() };
  const initial = await renderLayers(elements, appState, {});
  for (const zoom of [0.25, 1, 4]) for (const scale of [1, 1.25, 1.5, 2]) {
    const layers = await renderLayers(elements, { ...appState, ...state(zoom) }, {});
    for (const [index, layer] of layers.entries()) {
      expect(layer).toBe(initial[index]);
      const origin = projectedOrigin(layer.pixelSnap!, zoom, scale, [0, 0]);
      expect(origin.every(Number.isFinite)).toBe(true);
    }
  }
  expect(elements).toEqual(before);
});

test("rectangle body and bound-label SVG caches preserve canonical geometry and remain reusable across display projection changes", async () => {
  const fixture = sourceBoundTextProjectionCases().find(value => value.name === "bound-text-gpu-half-tie-label")!;
  const before = structuredClone(fixture.elements), appState = { ...getDefaultAppState(), ...state() };
  const initial = await renderLayers(fixture.elements, appState, {});
  expect(initial.map(layer => layer.id)).toEqual(fixture.elements.map(element => element.id));
  for (const zoom of [0.25, 1, 4]) for (const scale of [1, 1.25, 1.5, 2]) {
    const layers = await renderLayers(fixture.elements, { ...appState, ...state(zoom), scrollX: -3.125, scrollY: 2.625 }, {});
    for (const [index, layer] of layers.entries()) {
      expect(layer).toBe(initial[index]);
      expect(snappedOrigin(layer.pixelSnap!, zoom, scale, [0, 0]).every(Number.isFinite)).toBe(true);
    }
  }
  const ignored = await renderLayers(fixture.elements, { ...appState, shouldCacheIgnoreZoom: true }, {});
  expect(ignored.map(layer => layer.id)).toEqual(initial.map(layer => layer.id));
  for (const [index, layer] of ignored.entries()) {
    expect(layer.pixelSnap).toBeUndefined();
    expect(layer.svg).toBe(initial[index]!.svg);
    expect(layer.version).not.toBe(initial[index]!.version);
  }
  expect(fixture.elements).toEqual(before);
});
