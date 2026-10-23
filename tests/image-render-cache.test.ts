import { expect, test } from "bun:test";
import { loadImage } from "@napi-rs/canvas";
import rough from "roughjs/bin/rough";
import { toBrandedType } from "@excalidraw/common";
import { renderStaticScene } from "@excalidraw/excalidraw/renderer/staticScene";
import type { RenderableElementsMap } from "@excalidraw/excalidraw/scene/types";
import { renderLayers, type RenderLayer } from "../engine/render";
import {
  convertToExcalidrawElements, createNativeCanvas, createVectorCanvas, getDefaultAppState, getNonDeletedElements,
  renderEnvironment, syncInvalidIndices, updateImageCache,
  type AppState, type BinaryFiles, type ExcalidrawElement, type FileId, type NonDeletedSceneElementsMap,
} from "../engine/upstream";

const fileId = "image-cache-source" as FileId;
function file(color: string): BinaryFiles[string] {
  const canvas = createNativeCanvas(16, 16), context = canvas.getContext("2d");
  context.fillStyle = color; context.fillRect(0, 0, 16, 16);
  return { id: fileId, created: 1, mimeType: "image/png", dataURL: toBrandedType<BinaryFiles[string]["dataURL"]>(canvas.toDataURL("image/png")) };
}
function drawing() {
  return syncInvalidIndices(convertToExcalidrawElements([
    { id: "image-cache-first", type: "image", x: 30, y: 40, width: 64, height: 64, fileId, status: "saved", opacity: 75 },
    { id: "image-cache-copy", type: "image", x: 130, y: 40, width: 64, height: 64, fileId, status: "saved" },
    { id: "image-cache-shape", type: "rectangle", x: 230, y: 40, width: 64, height: 64, seed: 42 },
  ], { regenerateIds: false }));
}
async function sourceSvg(elements: readonly ExcalidrawElement[], files: BinaryFiles, layer: RenderLayer, appState: Partial<AppState> = {}) {
  const environment = renderEnvironment();
  const { imageCache } = await updateImageCache({ imageCache: new Map(), fileIds: [fileId], files, createImage: environment.createImage });
  const map = new Map(syncInvalidIndices(getNonDeletedElements(elements)).map(element => [element.id, element]));
  const canvas = createVectorCanvas(layer.width, layer.height), target = canvas as unknown as HTMLCanvasElement;
  renderStaticScene({ canvas: target, rc: rough.canvas(target), elementsMap: toBrandedType<RenderableElementsMap>(map),
    allElementsMap: toBrandedType<NonDeletedSceneElementsMap>(map), visibleElements: [...map.values()].filter(element => element.id === layer.id && !element.isDeleted), scale: 1,
    appState: { ...getDefaultAppState(), ...appState, width: layer.width, height: layer.height, offsetLeft: 0, offsetTop: 0,
      scrollX: -layer.x, scrollY: -layer.y, viewBackgroundColor: "transparent" },
    renderConfig: { canvasBackgroundColor: "#ffffff", scale: 1, renderEnvironment: environment, imageCache,
      renderGrid: false, isExporting: true, embedsValidationStatus: new Map(), elementsPendingErasure: new Set(), pendingFlowchartNodes: null, theme: "light" } });
  return canvas.getContent().toString();
}
async function pixels(layer: RenderLayer) {
  const canvas = createNativeCanvas(layer.width, layer.height), context = canvas.getContext("2d");
  context.drawImage(await loadImage(Buffer.from(layer.svg)), 0, 0);
  return context.getImageData(0, 0, layer.width, layer.height).data;
}

test("image cache follows replacement, missing bytes and restoration using current source pixels", async () => {
  const elements = drawing(), before = structuredClone(elements);
  const files: BinaryFiles = { [fileId]: file("#ff0000") };
  for (const change of ["initial", "replacement", "missing", "restored"] as const) {
    if (change === "replacement") files[fileId]!.dataURL = file("#00ff00").dataURL;
    if (change === "missing") delete files[fileId];
    if (change === "restored") files[fileId] = file("#0000ff");
    const canonical = structuredClone(files);
    const layers = await renderLayers(elements, {}, files);
    for (const layer of layers.filter(layer => layer.id !== "image-cache-shape")) {
      const expected = { ...layer, svg: await sourceSvg(elements, files, layer) };
      expect(Buffer.from(await pixels(layer)).equals(Buffer.from(await pixels(expected))), change).toBe(true);
    }
    expect(files).toEqual(canonical);
  }
  expect(elements).toEqual(before);
});

test("failed image replacement cannot poison the restored source image", async () => {
  const elements = drawing(), original = file("#00ffff"), files: BinaryFiles = { [fileId]: original };
  const initial = await renderLayers(elements, {}, files);
  files[fileId] = { ...original, dataURL: toBrandedType<BinaryFiles[string]["dataURL"]>("data:image/png;base64,dGhpcyBpcyBub3QgYSB2YWxpZCBpbWFnZQ==") };
  await expect(renderLayers(elements, {}, files)).rejects.toThrow("Cannot decode image files");
  files[fileId] = { ...original };
  const moved = elements.map(element => ({ ...element, x: element.x + 10 }));
  const restored = await renderLayers(moved, {}, files);
  for (const layer of restored.filter(layer => layer.id !== "image-cache-shape")) {
    expect(Buffer.from(await pixels(layer)).equals(Buffer.from(await pixels({ ...layer, svg: await sourceSvg(moved, files, layer) })))).toBe(true);
    expect(layer.svg).toBe(initial.find(previous => previous.id === layer.id)!.svg);
  }
});

test("unchanged image content reuses layers through camera, selection and metadata changes", async () => {
  const elements = drawing(), files: BinaryFiles = { [fileId]: file("#ff00ff") };
  const initial = await renderLayers(elements, {}, files);
  for (const zoom of [0.25, 1, 4]) {
    const next = await renderLayers(elements, { scrollX: 30, scrollY: -40, width: 640, height: 480,
      zoom: { value: toBrandedType<AppState["zoom"]["value"]>(zoom) }, selectedElementIds: { "image-cache-first": true } },
    { [fileId]: { ...files[fileId]!, lastRetrieved: 20 } });
    for (const [index, layer] of next.entries()) expect(layer).toBe(initial[index]);
  }
});

test("truncated image payloads reject without entering the native decoder", async () => {
  const elements = drawing();
  for (let length = 0; length < 5; length++) {
    const dataURL = `data:image/png;base64,${Buffer.alloc(length, 1).toString("base64")}` as BinaryFiles[string]["dataURL"];
    await expect(renderLayers(elements, {}, { [fileId]: { ...file("#ffffff"), dataURL } })).rejects.toThrow("Cannot decode image files");
  }
  const files: BinaryFiles = { [fileId]: file("#ffffff") };
  const [restored] = await renderLayers(elements, {}, files);
  expect(restored!.svg).toBe(await sourceSvg(elements, files, restored!));
});

test("link-selector entry, hover, selection and exit match current source pixels without stale dimming", async () => {
  const elements = drawing(), files: BinaryFiles = { [fileId]: file("#ff8800") };
  const before = structuredClone({ elements, files });
  const initial = await renderLayers(elements, {}, files);
  const states: Partial<AppState>[] = [
    { openDialog: { name: "elementLinkSelector", sourceElementId: "image-cache-shape" } },
    { openDialog: { name: "elementLinkSelector", sourceElementId: "image-cache-shape" }, hoveredElementIds: { "image-cache-first": true } },
    { openDialog: { name: "elementLinkSelector", sourceElementId: "image-cache-shape" }, selectedElementIds: { "image-cache-copy": true } },
    { openDialog: null },
  ];
  for (const state of states) {
    const layers = await renderLayers(elements, state, files);
    for (const layer of layers) {
      const svg = await sourceSvg(elements, files, layer, state);
      expect(Buffer.from(await pixels(layer)).equals(Buffer.from(await pixels({ ...layer, svg })))).toBe(true);
      const selected = state.selectedElementIds?.[layer.id] || state.hoveredElementIds?.[layer.id];
      const original = initial.find(previous => previous.id === layer.id)!;
      if (state.openDialog && !selected) {
        expect(layer.version).not.toBe(original.version);
        expect(svg).not.toBe(original.svg);
      }
      else expect(layer.svg).toBe(original.svg);
    }
  }
  expect({ elements, files }).toEqual(before);
});
