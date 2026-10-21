import { expect, test } from "bun:test";
import { loadImage } from "@napi-rs/canvas";
import rough from "roughjs/bin/rough";
import { toBrandedType } from "@excalidraw/common";
import { renderStaticScene } from "@excalidraw/excalidraw/renderer/staticScene";
import type { RenderableElementsMap } from "@excalidraw/excalidraw/scene/types";
import { renderEditingLayer, renderEditingTextLayer, renderLayers, type RenderLayer } from "../engine/render";
import {
  convertToExcalidrawElements, createNativeCanvas, createVectorCanvas, getDefaultAppState, getNonDeletedElements,
  isTextElement, renderEnvironment, resolveElementRenderState, syncInvalidIndices,
  type AppState, type ExcalidrawElement, type NonDeletedSceneElementsMap,
} from "../engine/upstream";

const width = 800, height = 600;
function scene() {
  const elements = syncInvalidIndices(convertToExcalidrawElements([{
    id: "bound-rectangle", type: "rectangle", x: 101.2, y: 103.2, width: 241, height: 121,
    roughness: 0, strokeColor: "#000000", backgroundColor: "transparent",
    customData: { extension: { retain: true } }, label: { text: "HHHHHHHH", fontFamily: 5, fontSize: 23 },
  }], { regenerateIds: false }));
  const body = elements.find(element => element.id === "bound-rectangle")!, label = elements.find(isTextElement)!;
  return { elements, body, label };
}
function state(patch: Partial<AppState> = {}): AppState {
  return { ...getDefaultAppState(), width, height, offsetLeft: 0, offsetTop: 0,
    scrollX: 0, scrollY: 0, viewBackgroundColor: "transparent", ...patch };
}
async function worldPixels(layers: readonly RenderLayer[]) {
  const canvas = createNativeCanvas(width, height), context = canvas.getContext("2d");
  for (const layer of layers) context.drawImage(await loadImage(Buffer.from(layer.svg)), layer.x, layer.y);
  return context.getImageData(0, 0, width, height).data;
}
async function sourcePixels(elements: readonly ExcalidrawElement[], appState: AppState, pending = new Set<string>()) {
  const canvas = createVectorCanvas(width, height), target = canvas as unknown as HTMLCanvasElement;
  const live = syncInvalidIndices(getNonDeletedElements(elements)), map = new Map(live.map(element => [element.id, element]));
  renderStaticScene({ canvas: target, rc: rough.canvas(target), elementsMap: toBrandedType<RenderableElementsMap>(map),
    allElementsMap: toBrandedType<NonDeletedSceneElementsMap>(map), visibleElements: live, scale: 1, appState,
    renderConfig: { canvasBackgroundColor: "transparent", scale: 1, renderEnvironment: renderEnvironment(),
      imageCache: new Map(), renderGrid: false, isExporting: true, renderLinks: false,
      embedsValidationStatus: new Map(), elementsPendingErasure: pending, pendingFlowchartNodes: null, theme: appState.theme } });
  return worldPixels([{ id: "source", version: "source", x: 0, y: 0, width, height, svg: canvas.getContent().toString() }]);
}
function pixelDifference(actual: Uint8ClampedArray, expected: Uint8ClampedArray) {
  let changedPixels = 0, maxChannelDelta = 0;
  for (let offset = 0; offset < actual.length; offset += 4) {
    let changed = false;
    for (let channel = 0; channel < 4; channel++) {
      const delta = Math.abs(actual[offset + channel]! - expected[offset + channel]!);
      if (delta) { changed = true; maxChannelDelta = Math.max(maxChannelDelta, delta); }
    }
    if (changed) changedPixels++;
  }
  return { changedPixels, maxChannelDelta };
}
async function maximumAlpha(layer: RenderLayer) {
  const canvas = createNativeCanvas(layer.width, layer.height), context = canvas.getContext("2d");
  context.drawImage(await loadImage(Buffer.from(layer.svg)), 0, 0);
  const pixels = context.getImageData(0, 0, layer.width, layer.height).data;
  let maximum = 0;
  for (let offset = 3; offset < pixels.length; offset += 4) maximum = Math.max(maximum, pixels[offset]!);
  return maximum;
}

test("rectangle-bound passes retain canonical IDs and body-label paint order even when text is elsewhere in document order", async () => {
  const { elements, body, label } = scene();
  const [under, over] = convertToExcalidrawElements([
    { id: "under", type: "ellipse", x: 0, y: 0, width: 20, height: 20 },
    { id: "over", type: "diamond", x: 500, y: 0, width: 20, height: 20 },
  ], { regenerateIds: false });
  const drawing = syncInvalidIndices([label, under!, body, over!]), before = structuredClone(drawing);
  const layers = await renderLayers(drawing, state(), {});
  expect(layers.map(layer => layer.id)).toEqual(["under", body.id, label.id, "over"]);
  expect(layers.filter(layer => layer.id === label.id)).toHaveLength(1);
  for (const id of [body.id, label.id]) expect(layers.find(layer => layer.id === id)!.svg).not.toContain("<image");
  expect(drawing).toEqual(before);
  expect(elements).toEqual([body, label]);
});

test("separate rectangle body and glyph vectors retain actual source world placement, theme and independent selection dimming", async () => {
  const { elements } = scene(), before = structuredClone(elements);
  for (const theme of ["light", "dark"] as const) for (const angle of [0, Math.PI / 2]) for (const dimming of [false, true]) {
    const drawing = elements.map(element => ({ ...element, angle: toBrandedType<ExcalidrawElement["angle"]>(angle) }));
    const appState = state({ theme, ...(dimming ? { openDialog: { name: "elementLinkSelector", sourceElementId: "bound-rectangle" },
      selectedElementIds: { "bound-rectangle": true as const } } : {}) }), layers = await renderLayers(drawing, appState, {});
    expect(pixelDifference(await worldPixels(layers), await sourcePixels(drawing, appState)), `${theme}, angle ${angle}`)
      .toEqual({ changedPixels: 0, maxChannelDelta: 0 });
  }
  expect(elements).toEqual(before);
});

test("both split versions include source graph, frame, erasure and selection-dimming context without camera-driven SVG churn", async () => {
  const { elements, body, label } = scene();
  const [frame] = convertToExcalidrawElements([{ id: "opacity-frame", type: "frame", x: 80, y: 80, width: 320, height: 220, children: [], opacity: 80 }], { regenerateIds: false });
  const drawing = syncInvalidIndices([...elements.map(element => ({ ...element, frameId: frame!.id })), frame!]), before = structuredClone(drawing);
  const appState = state({ frameRendering: { ...getDefaultAppState().frameRendering, clip: false } });
  const initial = await renderLayers(drawing, appState, {});
  for (const zoom of [0.25, 1, 4]) {
    const layers = await renderLayers(drawing, { ...appState, width: 1234, height: 789, offsetLeft: 9, offsetTop: 12,
      zoom: { value: toBrandedType<AppState["zoom"]["value"]>(zoom) }, scrollX: -3.125, scrollY: 2.625 }, {});
    for (const id of [body.id, label.id]) expect(layers.find(layer => layer.id === id)).toBe(initial.find(layer => layer.id === id));
  }
  const variants = [
    { drawing: drawing.map(element => element.id === body.id ? { ...element, x: element.x + 1 } : element) },
    { drawing: drawing.map(element => element.id === label.id && isTextElement(element) ? { ...element, text: "Changed label" } : element) },
    { drawing: drawing.map(element => element.id === body.id ? { ...element, opacity: 40 } : element) },
    { drawing: drawing.map(element => element.id === label.id ? { ...element, opacity: 0 } : element) },
    { drawing: drawing.map(element => element.id === frame!.id ? { ...element, opacity: 45 } : element) },
    { drawing, pending: new Set([body.id]) }, { drawing, pending: new Set([label.id]) }, { drawing, pending: new Set([frame!.id]) },
    { drawing, state: { ...appState, theme: "dark" as const } },
    { drawing, state: { ...appState, openDialog: { name: "elementLinkSelector" as const, sourceElementId: body.id }, selectedElementIds: { [body.id]: true as const } } },
  ];
  for (const variant of variants) {
    const layers = await renderLayers(variant.drawing, variant.state ?? appState, {}, { elementsPendingErasure: variant.pending });
    for (const id of [body.id, label.id]) expect(layers.find(layer => layer.id === id)!.version).not.toBe(initial.find(layer => layer.id === id)!.version);
  }
  expect(drawing).toEqual(before);
});

test("unclipped frame opacity, pending erasure and hidden glyphs retain source independent alpha", async () => {
  const { elements, body, label } = scene();
  const [frame] = convertToExcalidrawElements([{ id: "alpha-frame", type: "frame", x: 80, y: 80, width: 320, height: 220, children: [], opacity: 50 }], { regenerateIds: false });
  const drawing = syncInvalidIndices([...elements.map(element => ({ ...element, frameId: frame!.id, opacity: element.id === body.id ? 60 : 80,
    ...(element.id === body.id ? { strokeColor: "transparent", backgroundColor: "#ecf4ff" } : {}) })), frame!]);
  const appState = state({ frameRendering: { ...getDefaultAppState().frameRendering, clip: false } }), before = structuredClone(drawing);
  for (const pending of [new Set<string>(), new Set([body.id]), new Set([label.id]), new Set([frame!.id])]) {
    const layers = await renderLayers(drawing, appState, {}, { elementsPendingErasure: pending }), map = new Map(drawing.map(element => [element.id, element]));
    for (const id of [body.id, label.id]) {
      const opacity = resolveElementRenderState(map.get(id)!, map, { elementsPendingErasure: pending, pendingFlowchartNodes: null }).opacity;
      expect(Math.abs(await maximumAlpha(layers.find(layer => layer.id === id)!) - Math.round(opacity * 255))).toBeLessThanOrEqual(1);
    }
  }
  const hidden = drawing.map(element => element.id === label.id ? { ...element, opacity: 0 } : element);
  const layers = await renderLayers(hidden, appState, {});
  expect(await maximumAlpha(layers.find(layer => layer.id === label.id)!)).toBe(0);
  expect(drawing).toEqual(before);
});

test("entering rectangle text edit keeps the body correction and source body paint while detached WYSIWYG glyphs stay unsnapped", async () => {
  const { elements, body, label } = scene(), before = structuredClone(elements);
  const normal = await renderLayers(elements, state(), {}), editing = await renderEditingLayer(elements, state(), {}, label.id);
  expect(editing?.id).toBe(body.id);
  expect(editing?.pixelSnap).toEqual(normal.find(layer => layer.id === body.id)!.pixelSnap);
  expect(pixelDifference(await worldPixels([editing!]), await worldPixels([normal.find(layer => layer.id === body.id)!])))
    .toEqual({ changedPixels: 0, maxChannelDelta: 0 });
  expect((await renderEditingTextLayer(elements, state(), {}, label.id))?.pixelSnap).toBeUndefined();
  const ignored = await renderEditingLayer(elements, { ...state(), shouldCacheIgnoreZoom: true }, {}, label.id);
  expect(ignored?.pixelSnap).toBeUndefined();
  expect(ignored?.version).not.toBe(editing?.version);
  expect(elements).toEqual(before);
});
