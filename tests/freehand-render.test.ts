import { expect, test } from "bun:test";
import { loadImage } from "@napi-rs/canvas";
import rough from "roughjs/bin/rough";
import { toBrandedType } from "@excalidraw/common";
import { renderStaticScene } from "@excalidraw/excalidraw/renderer/staticScene";
import type { RenderableElementsMap } from "@excalidraw/excalidraw/scene/types";
import { parseDocument } from "../engine/files";
import { renderEditingLayer, renderEditingTextLayer, renderLayers, type RenderLayer } from "../engine/render";
import {
  convertToExcalidrawElements, createNativeCanvas, createVectorCanvas, getDefaultAppState, getNonDeletedElements,
  newFreeDrawElement, pointFrom, renderEnvironment, resolveElementRenderState, syncInvalidIndices,
  type AppState, type ExcalidrawElement, type LocalPoint, type NonDeletedSceneElementsMap,
} from "../engine/upstream";

const width = 640, height = 480;
function stroke({ simulatePressure = true, angle = 0, points = [[0, 0], [27, 12], [61, 47], [101, 61]] }: {
  simulatePressure?: boolean; angle?: number; points?: readonly (readonly [number, number])[];
} = {}) {
  return syncInvalidIndices([{ ...newFreeDrawElement({
    type: "freedraw", x: 101, y: 103, width: 101, height: 61, strokeWidth: 2, strokeColor: "#000000",
    angle: toBrandedType<ExcalidrawElement["angle"]>(angle), simulatePressure,
    pressures: simulatePressure ? [] : [0.15, 0.85, 0.3, 0.95], points: points.map(([x, y]) => pointFrom<LocalPoint>(x, y)),
    customData: { retained: { pressure: true } },
  }), id: "freehand-semantic", vendorOpaque: { retained: true } }])[0]!;
}
function state(patch: Partial<AppState> = {}): AppState {
  return { ...getDefaultAppState(), width, height, offsetLeft: 0, offsetTop: 0,
    scrollX: 0, scrollY: 0, viewBackgroundColor: "transparent", ...patch };
}
function sourceSvg(elements: readonly ExcalidrawElement[], appState: AppState, layer: RenderLayer, pending = new Set<string>()) {
  const canvas = createVectorCanvas(layer.width, layer.height), target = canvas as unknown as HTMLCanvasElement;
  const live = syncInvalidIndices(getNonDeletedElements(elements)), map = new Map(live.map(element => [element.id, element]));
  renderStaticScene({ canvas: target, rc: rough.canvas(target), elementsMap: toBrandedType<RenderableElementsMap>(map),
    allElementsMap: toBrandedType<NonDeletedSceneElementsMap>(map), visibleElements: live.filter(element => element.id === layer.id), scale: 1,
    appState: { ...appState, width: layer.width, height: layer.height, scrollX: -layer.x, scrollY: -layer.y,
      zoom: { value: toBrandedType<AppState["zoom"]["value"]>(1) }, shouldCacheIgnoreZoom: false },
    renderConfig: { canvasBackgroundColor: "transparent", scale: 1, renderEnvironment: renderEnvironment(), imageCache: new Map(),
      renderGrid: false, isExporting: true, renderLinks: false, embedsValidationStatus: new Map(),
      elementsPendingErasure: pending, pendingFlowchartNodes: null, theme: appState.theme } });
  return canvas.getContent().toString();
}
async function pixels(layer: RenderLayer) {
  const canvas = createNativeCanvas(layer.width, layer.height), context = canvas.getContext("2d");
  context.drawImage(await loadImage(Buffer.from(layer.svg)), 0, 0);
  return context.getImageData(0, 0, layer.width, layer.height).data;
}
async function maximumAlpha(layer: RenderLayer) {
  const data = await pixels(layer);
  let maximum = 0;
  for (let offset = 3; offset < data.length; offset += 4) maximum = Math.max(maximum, data[offset]!);
  return maximum;
}

test("freehand projection leaves actual source outlines and canonical pressure geometry unchanged", async () => {
  for (const simulatePressure of [true, false]) for (const angle of [0, Math.PI / 2]) for (const theme of ["light", "dark"] as const) {
    for (const points of [undefined, [[0, 0], [-27, -12], [61, 47], [101, 61]] as const]) {
      const element = stroke({ simulatePressure, angle, points }), before = structuredClone(element), appState = state({ theme });
      const [layer] = await renderLayers([element], appState, {});
      expect(layer?.id).toBe(element.id); expect(layer?.pixelSnap?.padding).toBe(24);
      expect(layer!.svg).toBe(sourceSvg([element], appState, layer!));
      expect(layer!.svg).toContain("<path"); expect(layer!.svg).not.toContain("<image"); expect(layer!.fixedHole).toBeUndefined();
      expect(await maximumAlpha(layer!)).toBeGreaterThan(200);
      expect(element).toEqual(before);
    }
  }
});

test("freehand vectors reuse their cache across camera changes and remain outside text-edit projection", async () => {
  const element = stroke({ simulatePressure: false }), before = structuredClone(element), appState = state();
  const [initial] = await renderLayers([element], appState, {});
  for (const zoom of [0.25, 1, 4]) {
    const [layer] = await renderLayers([element], { ...appState, width: 1234, height: 789, scrollX: -3.125, scrollY: 2.625,
      zoom: { value: toBrandedType<AppState["zoom"]["value"]>(zoom) } }, {});
    expect(layer).toBe(initial);
  }
  const [ignored] = await renderLayers([element], { ...appState, shouldCacheIgnoreZoom: true }, {});
  expect(ignored?.pixelSnap).toBeUndefined(); expect(ignored?.version).not.toBe(initial?.version); expect(ignored?.svg).toBe(initial?.svg);
  for (const cache of ["editing-container", "editing-text"] as const) {
    const [layer] = await renderLayers([element], appState, {}, { cache });
    expect(layer?.pixelSnap).toBeUndefined(); expect(layer?.svg).toBe(initial?.svg);
  }
  expect(await renderEditingLayer([element], appState, {}, element.id)).toBeNull();
  expect(await renderEditingTextLayer([element], appState, {}, element.id)).toBeNull();
  expect(element).toEqual(before);
});

test("freehand frame opacity, pending erasure and actual frame clipping retain source rendering", async () => {
  const element = stroke();
  const [frame] = convertToExcalidrawElements([{ id: "freehand-frame", type: "frame", x: 80, y: 80,
    width: 100, height: 100, children: [], opacity: 50 }], { regenerateIds: false });
  const drawing = syncInvalidIndices([{ ...element, frameId: frame!.id, opacity: 60 }, frame!]), before = structuredClone(drawing);
  const appState = state({ frameRendering: { ...getDefaultAppState().frameRendering, clip: false } });
  const initial = (await renderLayers(drawing, appState, {})).find(layer => layer.id === element.id)!;
  const map = new Map(drawing.map(element => [element.id, element]));
  for (const pending of [new Set<string>(), new Set([element.id]), new Set([frame!.id])]) {
    const layer = (await renderLayers(drawing, appState, {}, { elementsPendingErasure: pending })).find(layer => layer.id === element.id)!;
    const opacity = resolveElementRenderState(map.get(element.id)!, map, { elementsPendingErasure: pending, pendingFlowchartNodes: null }).opacity;
    expect(Math.abs(await maximumAlpha(layer) - Math.round(opacity * 255))).toBeLessThanOrEqual(1);
    expect(layer.svg).toBe(sourceSvg(drawing, appState, layer, pending));
    expect(layer.pixelSnap).toBeDefined();
    if (pending.size) expect(layer.version).not.toBe(initial.version);
  }
  const clipped = (await renderLayers(drawing, state(), {})).find(layer => layer.id === element.id)!;
  expect(clipped.pixelSnap).toBeUndefined(); expect(clipped.svg).toContain("clipPath");
  expect(await pixels(clipped)).toEqual(await pixels({ ...clipped, svg: sourceSvg(drawing, state(), clipped) }));
  expect(drawing).toEqual(before);
});

test("freehand imports with positive local minima keep existing source output without normalization or new snapping", async () => {
  const cases = [
    { points: [[7, 9], [27, 12], [61, 47], [101, 61]], eligible: false },
    { points: [[7, -9], [27, 12], [61, 47], [101, 61]], eligible: false },
    { points: [[-7, 9], [27, 12], [61, 47], [101, 61]], eligible: false },
    { points: [[7, 9], [-27, -12], [61, 47], [101, 61]], eligible: true },
  ] as const;
  for (const { points, eligible } of cases) {
    const raw = stroke({ points });
    const document = parseDocument({ type: "excalidraw", version: 2, elements: [raw], appState: {}, files: {} }), before = structuredClone(document);
    const [layer] = await renderLayers(document.elements, state(), {});
    expect(!!layer?.pixelSnap).toBe(eligible);
    expect(layer!.svg).toBe(sourceSvg(document.elements, state(), layer!));
    expect(await maximumAlpha(layer!)).toBeGreaterThan(200);
    expect(document.elements[0]!.type).toBe("freedraw");
    expect(Reflect.get(document.elements[0]!, "points")).toEqual(raw.points);
    expect(document).toEqual(before);
  }
  const oblique = stroke({ angle: 0.37 }), before = structuredClone(oblique);
  expect((await renderLayers([oblique], state(), {}))[0]?.pixelSnap).toBeUndefined();
  expect(oblique).toEqual(before);
});
