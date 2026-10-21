import { expect, test } from "bun:test";
import { loadImage } from "@napi-rs/canvas";
import rough from "roughjs/bin/rough";
import { toBrandedType } from "@excalidraw/common";
import { bootstrapCanvas } from "@excalidraw/excalidraw/renderer/helpers";
import { renderStaticScene } from "@excalidraw/excalidraw/renderer/staticScene";
import type { RenderableElementsMap } from "@excalidraw/excalidraw/scene/types";
import { renderEditingLayer, renderEditingTextLayer, renderLayers, type RenderLayer } from "../engine/render";
import {
  convertToExcalidrawElements, createNativeCanvas, createVectorCanvas, getDefaultAppState, getNonDeletedElements,
  isTextElement, renderElement, renderEnvironment, resolveElementRenderState, syncInvalidIndices,
  type AppState, type ExcalidrawElement, type NonDeletedSceneElementsMap,
} from "../engine/upstream";

const kinds = ["diamond", "ellipse"] as const;
const width = 800, height = 600;
function scene(kind: typeof kinds[number], angle = 0) {
  const elements = syncInvalidIndices(convertToExcalidrawElements([{
    id: `bound-${kind}`, type: kind, x: 101.2, y: 103.2, width: 241, height: 121,
    angle: toBrandedType<ExcalidrawElement["angle"]>(angle), roughness: 0, strokeColor: "#000000",
    backgroundColor: "transparent", fillStyle: "solid", customData: { retained: { source: true } },
    label: { text: "HHHHHHHH", fontFamily: 5, fontSize: 23, strokeColor: "#000000" },
  }], { regenerateIds: false })).map(element => ({ ...element, vendorOpaque: { retained: true } }));
  return { elements, body: elements.find(element => element.id === `bound-${kind}`)!, label: elements.find(isTextElement)! };
}
function state(patch: Partial<AppState> = {}): AppState {
  return { ...getDefaultAppState(), width, height, offsetLeft: 0, offsetTop: 0,
    scrollX: 0, scrollY: 0, viewBackgroundColor: "transparent", ...patch };
}
async function pixels(layers: readonly Pick<RenderLayer, "x" | "y" | "svg">[]) {
  const canvas = createNativeCanvas(width, height), context = canvas.getContext("2d");
  for (const layer of layers) context.drawImage(await loadImage(Buffer.from(layer.svg)), layer.x, layer.y);
  return context.getImageData(0, 0, width, height).data;
}
async function sourcePixels(elements: readonly ExcalidrawElement[], appState: AppState, onlyId?: string,
  viewport = { x: 0, y: 0, width, height }) {
  const canvas = createVectorCanvas(viewport.width, viewport.height), target = canvas as unknown as HTMLCanvasElement;
  const live = syncInvalidIndices(getNonDeletedElements(elements)), map = new Map(live.map(element => [element.id, element]));
  renderStaticScene({ canvas: target, rc: rough.canvas(target), elementsMap: toBrandedType<RenderableElementsMap>(map),
    allElementsMap: toBrandedType<NonDeletedSceneElementsMap>(map), visibleElements: onlyId ? live.filter(element => element.id === onlyId) : live,
    scale: 1, appState: { ...appState, width: viewport.width, height: viewport.height, scrollX: -viewport.x, scrollY: -viewport.y },
    renderConfig: { canvasBackgroundColor: "transparent", scale: 1, renderEnvironment: renderEnvironment(),
      imageCache: new Map(), renderGrid: false, isExporting: true, renderLinks: false, embedsValidationStatus: new Map(),
      elementsPendingErasure: new Set(), pendingFlowchartNodes: null, theme: appState.theme } });
  return pixels([{ x: viewport.x, y: viewport.y, svg: canvas.getContent().toString() }]);
}
function sourcePass(elements: readonly ExcalidrawElement[], appState: AppState, viewport: Pick<RenderLayer, "id" | "x" | "y" | "width" | "height">) {
  const canvas = createVectorCanvas(viewport.width, viewport.height), target = canvas as unknown as HTMLCanvasElement;
  const map = toBrandedType<NonDeletedSceneElementsMap>(new Map(syncInvalidIndices(getNonDeletedElements(elements)).map(element => [element.id, element])));
  const context = bootstrapCanvas({ canvas: target, scale: 1, normalizedWidth: viewport.width, normalizedHeight: viewport.height,
    theme: appState.theme, isExporting: true, viewBackgroundColor: "transparent" });
  renderElement(map.get(viewport.id)!, toBrandedType<RenderableElementsMap>(map), map, rough.canvas(target), context, {
    canvasBackgroundColor: "transparent", scale: 1, renderEnvironment: renderEnvironment(), imageCache: new Map(),
    renderGrid: false, isExporting: true, renderLinks: false, embedsValidationStatus: new Map(),
    elementsPendingErasure: new Set(), pendingFlowchartNodes: null, theme: appState.theme,
  }, { ...appState, width: viewport.width, height: viewport.height, scrollX: -viewport.x, scrollY: -viewport.y });
  return { x: viewport.x, y: viewport.y, svg: canvas.getContent().toString() };
}
function difference(actual: Uint8ClampedArray, expected: Uint8ClampedArray) {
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
function maximumAlpha(data: Uint8ClampedArray) {
  let maximum = 0;
  for (let offset = 3; offset < data.length; offset += 4) maximum = Math.max(maximum, data[offset]!);
  return maximum;
}

test("diamond and ellipse body-label passes retain source world ink, canonical order, themes and selection dimming", async () => {
  for (const kind of kinds) for (const angle of [0, Math.PI / 2]) for (const theme of ["light", "dark"] as const) {
    const { elements, body, label } = scene(kind, angle), before = structuredClone(elements);
    for (const dimming of [false, true]) {
      const appState = state({ theme, ...(dimming ? { openDialog: { name: "elementLinkSelector", sourceElementId: body.id },
        selectedElementIds: { [body.id]: true as const } } : {}) });
      const layers = await renderLayers(elements, appState, {});
      expect(layers.map(layer => layer.id)).toEqual([body.id, label.id]);
      // Separate SVG crops have a known raster-rounding difference, independent of source pass composition.
      expect(difference(await pixels(layers), await pixels(layers.map(layer => sourcePass(elements, appState, layer)))), `${kind}, ${angle}, ${theme}, dimming=${dimming}`)
        .toEqual({ changedPixels: 0, maxChannelDelta: 0 });
      const commonCrop = layers.map(layer => sourcePass(elements, appState, { ...layer, x: 0, y: 0, width, height }));
      expect(difference(await pixels(commonCrop), await sourcePixels(elements, appState))).toEqual({ changedPixels: 0, maxChannelDelta: 0 });
      for (const layer of layers) {
        expect(layer.fixedHole).toBeUndefined();
        expect(layer.svg).not.toContain("<image"); expect(layer.svg).not.toContain("<text"); expect(layer.svg).not.toContain("clipPath");
      }
      expect(maximumAlpha(await pixels([layers[1]!]))).toBeGreaterThan(0);
    }
    expect(elements).toEqual(before);
  }
});

test("editing diamond and ellipse labels keeps body ink and projection stable while hiding only canonical glyphs", async () => {
  for (const kind of kinds) for (const angle of [0, Math.PI / 2]) {
    const { elements, body, label } = scene(kind, angle), before = structuredClone(elements);
    const normal = await renderLayers(elements, state(), {}), editing = await renderEditingLayer(elements, state(), {}, label.id);
    expect(editing?.id).toBe(body.id); expect(editing?.pixelSnap).toEqual(normal[0]!.pixelSnap);
    expect(difference(await pixels([editing!]), await pixels([normal[0]!]))).toEqual({ changedPixels: 0, maxChannelDelta: 0 });
    expect(editing?.version).not.toBe(normal[0]!.version);
    expect(await renderEditingLayer(elements, state(), {}, label.id)).toBe(editing);
    const overlay = await renderEditingTextLayer(elements, state(), {}, label.id);
    expect(overlay?.pixelSnap).toBeUndefined(); expect(overlay?.fixedHole).toBeUndefined();
    expect(maximumAlpha(await pixels([normal[1]!]))).toBeGreaterThan(200);
    expect(maximumAlpha(await pixels([overlay!]))).toBeGreaterThan(200);
    const ignored = await renderEditingLayer(elements, { ...state(), shouldCacheIgnoreZoom: true }, {}, label.id);
    expect(ignored?.pixelSnap).toBeUndefined(); expect(ignored?.version).not.toBe(editing?.version);
    expect(elements).toEqual(before);
  }
});

test("shape passes preserve independent source alpha and cache invalidation for frames, erasure and hidden labels", async () => {
  for (const kind of kinds) {
    const { elements, body, label } = scene(kind);
    const [frame] = convertToExcalidrawElements([{ id: `${kind}-alpha-frame`, type: "frame", x: 80, y: 80,
      width: 350, height: 250, children: [], opacity: 50 }], { regenerateIds: false });
    const drawing = syncInvalidIndices([...elements.map(element => ({ ...element, frameId: frame!.id, opacity: element.id === body.id ? 60 : 80,
      ...(element.id === body.id ? { strokeColor: "transparent", backgroundColor: "#ecf4ff" } : {}) })), frame!]);
    const appState = state({ frameRendering: { ...getDefaultAppState().frameRendering, clip: false } }), before = structuredClone(drawing);
    const initial = await renderLayers(drawing, appState, {}), map = new Map(drawing.map(element => [element.id, element]));
    for (const pending of [new Set<string>(), new Set([body.id]), new Set([label.id]), new Set([frame!.id])]) {
      const layers = await renderLayers(drawing, appState, {}, { elementsPendingErasure: pending });
      for (const id of [body.id, label.id]) {
        const layer = layers.find(layer => layer.id === id)!;
        const opacity = resolveElementRenderState(map.get(id)!, map, { elementsPendingErasure: pending, pendingFlowchartNodes: null }).opacity;
        expect(Math.abs(maximumAlpha(await pixels([layer])) - Math.round(opacity * 255))).toBeLessThanOrEqual(1);
        if (pending.size) expect(layer.version).not.toBe(initial.find(layer => layer.id === id)!.version);
      }
    }
    const hidden = drawing.map(element => element.id === label.id ? { ...element, opacity: 0 } : element);
    const layers = await renderLayers(hidden, appState, {});
    expect(maximumAlpha(await pixels([layers.find(layer => layer.id === label.id)!]))).toBe(0);
    expect(maximumAlpha(await pixels([layers.find(layer => layer.id === body.id)!]))).toBeGreaterThan(0);
    for (const id of [body.id, label.id]) expect(layers.find(layer => layer.id === id)!.version).not.toBe(initial.find(layer => layer.id === id)!.version);
    expect(drawing).toEqual(before);
  }
});

test("actual frame clips retain the combined source renderer for diamond and ellipse labels", async () => {
  for (const kind of kinds) {
    const { elements, body, label } = scene(kind);
    const [frame] = convertToExcalidrawElements([{ id: `${kind}-clip-frame`, type: "frame", x: 80, y: 80,
      width: 170, height: 150, children: [] }], { regenerateIds: false });
    const drawing = syncInvalidIndices([...elements.map(element => ({ ...element, frameId: frame!.id })), frame!]), before = structuredClone(drawing);
    const layers = await renderLayers(drawing, state(), {}), combined = layers.find(layer => layer.id === body.id)!;
    expect(layers.find(layer => layer.id === label.id)).toBeUndefined();
    expect(combined.pixelSnap).toBeUndefined(); expect(combined.fixedHole).toBeUndefined();
    expect(combined.svg).toContain("clipPath");
    expect(difference(await pixels([combined]), await sourcePixels(drawing, state(), body.id, combined))).toEqual({ changedPixels: 0, maxChannelDelta: 0 });
    expect((await renderEditingLayer(drawing, state(), {}, label.id))?.pixelSnap).toBeUndefined();
    expect(drawing).toEqual(before);
  }
});
