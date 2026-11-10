import { expect, test } from "bun:test";
import { loadImage } from "@napi-rs/canvas";
import rough from "roughjs/bin/rough";
import { toBrandedType } from "@excalidraw/common";
import { renderStaticScene } from "@excalidraw/excalidraw/renderer/staticScene";
import type { RenderableElementsMap } from "@excalidraw/excalidraw/scene/types";
import { renderLayers, type RenderLayer } from "../engine/render";
import {
  convertToExcalidrawElements, createNativeCanvas, createVectorCanvas, getDefaultAppState,
  getNonDeletedElements, isTextElement, renderEnvironment, Scene, syncInvalidIndices,
  type AppState, type ExcalidrawElement, type NonDeletedSceneElementsMap,
} from "../engine/upstream";

function sourceSvg(elements: readonly ExcalidrawElement[], layer: RenderLayer, state: Partial<AppState>, pending = new Set<string>()) {
  const map = new Map(syncInvalidIndices(getNonDeletedElements(elements)).map(element => [element.id, element]));
  const canvas = createVectorCanvas(layer.width, layer.height), target = canvas as unknown as HTMLCanvasElement;
  renderStaticScene({
    canvas: target, rc: rough.canvas(target), scale: 1,
    elementsMap: toBrandedType<RenderableElementsMap>(map), allElementsMap: toBrandedType<NonDeletedSceneElementsMap>(map),
    visibleElements: [...map.values()].filter(element => element.id === layer.id),
    appState: { ...getDefaultAppState(), ...state, width: layer.width, height: layer.height, offsetLeft: 0, offsetTop: 0,
      scrollX: -layer.x, scrollY: -layer.y, viewBackgroundColor: "transparent" },
    renderConfig: { canvasBackgroundColor: "#ffffff", scale: 1, renderEnvironment: renderEnvironment(),
      imageCache: new Map(), renderGrid: false, isExporting: true, embedsValidationStatus: new Map(),
      elementsPendingErasure: pending, pendingFlowchartNodes: null, theme: state.theme ?? "light" },
  });
  return canvas.getContent().toString();
}

async function pixels(layer: RenderLayer) {
  const context = createNativeCanvas(layer.width, layer.height).getContext("2d");
  context.drawImage(await loadImage(Buffer.from(layer.svg)), 0, 0);
  return Buffer.from(context.getImageData(0, 0, layer.width, layer.height).data);
}

test("combined clipped labels invalidate independent body, text and frame erasure", async () => {
  const drawing = syncInvalidIndices(convertToExcalidrawElements([
    { id: "cache-frame", type: "frame", x: 20, y: 20, width: 300, height: 200, children: [] },
    { id: "cache-body", type: "rectangle", x: 40, y: 40, width: 200, height: 120, frameId: "cache-frame",
      fillStyle: "solid", backgroundColor: "#00ff00", roughness: 0, label: { text: "Independent alpha", fontFamily: 2 } },
  ], { regenerateIds: false }));
  const text = drawing.find(isTextElement)!;
  const before = structuredClone(drawing);
  for (const id of ["cache-body", text.id, "cache-frame"]) {
    const pending = new Set([id]);
    const layer = (await renderLayers(drawing, {}, {}, { elementsPendingErasure: pending })).find(layer => layer.id === "cache-body")!;
    const expected = { ...layer, svg: sourceSvg(drawing, layer, {}, pending) };
    expect((await pixels(layer)).equals(await pixels(expected)), `pending ${id}`).toBe(true);
  }
  expect(drawing).toEqual(before);
});

test("a framed group sibling edit retains unchanged native layers and metadata", async () => {
  const drawing = syncInvalidIndices(convertToExcalidrawElements([
    { id: "group-frame", type: "frame", x: 20, y: 20, width: 700, height: 500, children: [] },
    { id: "group-shape", type: "rectangle", x: 40, y: 50, width: 200, height: 120, frameId: "group-frame", groupIds: ["group"], seed: 1 },
    { id: "group-text", type: "text", x: 300, y: 50, text: "Text heavy sibling", frameId: "group-frame", groupIds: ["group"], fontFamily: 2 },
  ], { regenerateIds: false })).map(element => ({ ...element, customData: { retained: "extension" } }));
  const before = structuredClone(drawing), initial = await renderLayers(drawing, {}, {});
  const changed = drawing.map(element => element.id === "group-text" ? { ...element, x: element.x + 10 } : element);
  const layers = await renderLayers(changed, {}, {});
  const updates = layers.filter(layer => initial.find(previous => previous.id === layer.id)?.version !== layer.version);
  expect(updates.map(layer => layer.id)).toEqual(["group-text"]);
  expect(layers.find(layer => layer.id === "group-shape")).toBe(initial.find(layer => layer.id === "group-shape"));
  for (const layer of layers.filter(layer => !layer.kind)) {
    expect((await pixels(layer)).equals(await pixels({ ...layer, svg: sourceSvg(changed, layer, {}) }))).toBe(true);
  }
  expect(drawing).toEqual(before);
});

test("dragging a grouped sibling changes another layer when source frame clipping changes", async () => {
  const drawing = syncInvalidIndices(convertToExcalidrawElements([
    { id: "drag-frame", type: "frame", x: 20, y: 20, width: 200, height: 200, children: [] },
    { id: "drag-outside", type: "rectangle", x: 300, y: 50, width: 100, height: 80, frameId: "drag-frame", groupIds: ["drag-group"], seed: 2 },
    { id: "drag-inside", type: "ellipse", x: 60, y: 50, width: 100, height: 80, frameId: "drag-frame", groupIds: ["drag-group"], seed: 3 },
  ], { regenerateIds: false }));
  const frame = drawing.find(element => element.type === "frame")!;
  const state: Partial<AppState> = { selectedElementIds: { "drag-outside": true, "drag-inside": true },
    selectedElementsAreBeingDragged: true, frameToHighlight: frame };
  const initial = (await renderLayers(drawing, state, {})).find(layer => layer.id === "drag-outside")!;
  const changed = drawing.map(element => element.id === "drag-inside" ? { ...element, x: 450 } : element);
  const next = (await renderLayers(changed, state, {})).find(layer => layer.id === "drag-outside")!;
  expect(next.version).not.toBe(initial.version);
  expect((await pixels(next)).equals(await pixels({ ...next, svg: sourceSvg(changed, next, state) }))).toBe(true);
  expect((await pixels(initial)).equals(await pixels(next))).toBe(false);
});

test("render copies with matching IDs and source counters still paint their own content", async () => {
  const drawing = syncInvalidIndices(convertToExcalidrawElements([
    { id: "copy-body", type: "rectangle", x: 20, y: 20, width: 180, height: 100,
      roughness: 0, fillStyle: "solid", backgroundColor: "#ff0000", seed: 1 },
  ], { regenerateIds: false }));
  const original = drawing[0]!;
  const [initial] = await renderLayers(drawing, {}, {});
  // Preview/editing renderers clone elements without changing their source counters.
  const copy = { ...original, backgroundColor: "#0000ff" };
  const [changed] = await renderLayers([copy], {}, {});
  expect(copy.version).toBe(original.version);
  expect(copy.versionNonce).toBe(original.versionNonce);
  expect(changed!.version).not.toBe(initial!.version);
  expect((await pixels(initial!)).equals(await pixels(changed!))).toBe(false);
  expect((await pixels(changed!)).equals(await pixels({ ...changed!, svg: sourceSvg([copy], changed!, {}) }))).toBe(true);
  const [restored] = await renderLayers(drawing, {}, {});
  expect(await pixels(restored!)).toEqual(await pixels(initial!));
  const scene = new Scene(drawing);
  scene.mutateElement(original, { backgroundColor: "#00ff00" });
  const [mutated] = await renderLayers(drawing, {}, {});
  expect((await pixels(mutated!)).equals(await pixels(restored!))).toBe(false);
  expect((await pixels(mutated!)).equals(await pixels({ ...mutated!, svg: sourceSvg(drawing, mutated!, {}) }))).toBe(true);
  expect((await renderLayers(drawing, {}, {}))[0]).toBe(mutated);
});
