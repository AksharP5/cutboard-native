import { expect, test } from "bun:test";
import { loadImage } from "@napi-rs/canvas";
import rough from "roughjs/bin/rough";
import { DOMParser } from "linkedom";
import { toBrandedType } from "@excalidraw/common";
import { renderStaticScene } from "@excalidraw/excalidraw/renderer/staticScene";
import type { RenderableElementsMap } from "@excalidraw/excalidraw/scene/types";
import { renderLayers, type RenderLayer } from "../engine/render";
import {
  convertToExcalidrawElements, createNativeCanvas, getDefaultAppState, isNonDeletedElement,
  renderEnvironment, syncInvalidIndices, type AppState, type ExcalidrawElement,
  type NonDeletedSceneElementsMap,
} from "../engine/upstream";

const size = 800;
const elements = () => syncInvalidIndices(convertToExcalidrawElements([
  { id: "frame", type: "frame", x: 40, y: 40, width: 120, height: 120, children: [], name: "Frame" },
  { id: "child", type: "rectangle", x: 40, y: 40, width: 120, height: 120, frameId: "frame", fillStyle: "solid", backgroundColor: "#ff0000", strokeColor: "transparent", roughness: 0 },
  { id: "ordinary", type: "rectangle", x: 220, y: 40, width: 80, height: 60, fillStyle: "solid", backgroundColor: "#00ff00", roughness: 0 },
], { regenerateIds: false }));
const state = (zoom: number, patch: Partial<AppState> = {}): AppState => ({
  ...getDefaultAppState(), width: size, height: size, offsetLeft: 0, offsetTop: 0,
  zoom: { value: toBrandedType<AppState["zoom"]["value"]>(zoom) }, ...patch,
});

function sourceScreen(elements: readonly ExcalidrawElement[], state: AppState, ids: readonly string[]) {
  const canvas = createNativeCanvas(size, size), target = canvas as unknown as HTMLCanvasElement;
  const map = new Map(syncInvalidIndices(elements.filter(isNonDeletedElement)).map(element => [element.id, element]));
  // Independent oracle: source renders directly in screen coordinates at normal backing scale.
  renderStaticScene({
    canvas: target, rc: rough.canvas(target), elementsMap: toBrandedType<RenderableElementsMap>(map),
    allElementsMap: toBrandedType<NonDeletedSceneElementsMap>(map),
    visibleElements: [...map.values()].filter(element => ids.includes(element.id)), scale: 1,
    appState: { ...state, viewBackgroundColor: "transparent" },
    renderConfig: {
      canvasBackgroundColor: "#ffffff", scale: 1, renderEnvironment: renderEnvironment(),
      imageCache: new Map(), renderGrid: false, isExporting: true,
      embedsValidationStatus: new Map(), elementsPendingErasure: new Set(), pendingFlowchartNodes: null, theme: state.theme,
    },
  });
  return canvas;
}

async function nativeScreen(layers: readonly RenderLayer[], zoom: number, ids: readonly string[]) {
  const canvas = createNativeCanvas(size, size), context = canvas.getContext("2d");
  const fragments: string[] = [];
  for (const layer of layers) if (ids.includes(layer.id)) {
    const svg = new DOMParser().parseFromString(layer.svg, "image/svg+xml").documentElement;
    svg.setAttribute("x", String(layer.x * zoom)); svg.setAttribute("y", String(layer.y * zoom));
    svg.setAttribute("width", String(layer.width * zoom)); svg.setAttribute("height", String(layer.height * zoom));
    svg.setAttribute("viewBox", `0 0 ${layer.width} ${layer.height}`);
    fragments.push(svg.outerHTML);
  }
  // Rasterize after scaling vector paths, as GPUI does; do not enlarge a world-size bitmap.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">${fragments.join("")}</svg>`;
  context.drawImage(await loadImage(Buffer.from(svg)), 0, 0);
  return canvas;
}

function pixel(canvas: ReturnType<typeof createNativeCanvas>, x: number, y: number) {
  return [...canvas.getContext("2d").getImageData(Math.floor(x), Math.floor(y), 1, 1).data];
}

test("frame borders and child corner clips match actual source screen pixels at quarter, normal and four-times zoom", async () => {
  const drawing = elements(), before = structuredClone(drawing);
  for (const zoom of [0.25, 1, 4]) {
    const appState = state(zoom), layers = await renderLayers(drawing, appState, {});
    const frame = layers.find(layer => layer.id === "frame")!;
    expect(frame.svg).toContain(`stroke-width="${2 / zoom}"`);
    for (const id of ["frame", "child"]) {
      const actual = await nativeScreen(layers, zoom, [id]), expected = sourceScreen(drawing, appState, [id]);
      const points = id === "frame"
        ? [[100 * zoom, 40 * zoom - 1], [100 * zoom, 40 * zoom], [100 * zoom, 40 * zoom + 1]]
        : [[43 * zoom, 43 * zoom], [41 * zoom, 41 * zoom], [100 * zoom, 100 * zoom]];
      for (const [x, y] of points) expect(pixel(actual, x!, y!), `${id} zoom ${zoom} at ${x},${y}`).toEqual(pixel(expected, x!, y!));
    }
  }
  expect(drawing).toEqual(before);
});

test("zoom invalidates source frame geometry and clips while retaining ordinary body cache entries", async () => {
  const drawing = elements();
  const initial = await renderLayers(drawing, state(1), {}), zoomed = await renderLayers(drawing, state(4), {});
  for (const id of ["frame", "child"]) expect(zoomed.find(layer => layer.id === id)?.version).not.toBe(initial.find(layer => layer.id === id)?.version);
  expect(zoomed.find(layer => layer.id === "ordinary")).toBe(initial.find(layer => layer.id === "ordinary"));
  const frameRendering = { ...state(1).frameRendering, clip: false };
  const unclipped = await renderLayers(drawing, state(0.25, { frameRendering }), {});
  const unclippedZoomed = await renderLayers(drawing, state(4, { frameRendering }), {});
  expect(unclippedZoomed.find(layer => layer.id === "child")).toBe(unclipped.find(layer => layer.id === "child"));
  expect(unclippedZoomed.find(layer => layer.id === "ordinary")).toBe(unclipped.find(layer => layer.id === "ordinary"));
});

test("source target-frame gating includes an unframed dragged element without persisting frame membership", async () => {
  const drawing = elements().filter(element => element.id !== "child").map(element => element.id === "ordinary" ? { ...element, x: 30, y: 30, width: 160, height: 160 } : element);
  const frame = drawing.find(element => element.id === "frame")!;
  if (frame.type !== "frame") throw new Error("Missing source frame");
  const patch = { selectedElementIds: { ordinary: true as const }, selectedElementsAreBeingDragged: true, frameToHighlight: frame };
  const initial = await renderLayers(drawing, state(1, patch), {});
  for (const zoom of [0.25, 4]) {
    const appState = state(zoom, patch), layers = await renderLayers(drawing, appState, {});
    expect(layers.find(layer => layer.id === "ordinary")?.version).not.toBe(initial.find(layer => layer.id === "ordinary")?.version);
    const actual = await nativeScreen(layers, zoom, ["ordinary"]), expected = sourceScreen(drawing, appState, ["ordinary"]);
    for (const point of [[41, 41], [43, 43], [100, 100], [35, 35]]) expect(pixel(actual, point[0]! * zoom, point[1]! * zoom)).toEqual(pixel(expected, point[0]! * zoom, point[1]! * zoom));
  }
  expect(drawing.find(element => element.id === "ordinary")?.frameId).toBeNull();
});
