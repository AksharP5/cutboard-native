import { expect, test } from "bun:test";
import { loadImage } from "@napi-rs/canvas";
import { arrayToMap, toBrandedType } from "@excalidraw/common";
import { renderInteractiveScene } from "@excalidraw/excalidraw/renderer/interactiveScene";
import type { InteractiveSceneRenderConfig, RenderableElementsMap } from "@excalidraw/excalidraw/scene/types";
import { renderLinearFeedback } from "../engine/linear-feedback";
import {
  LinearElementEditor, createNativeCanvas, createVectorCanvas, getDefaultAppState,
  getNonDeletedElements, isElementInViewport, newArrowElement, newElement, pointFrom, syncInvalidIndicesImmutable,
  type AppState, type ExcalidrawElement, type GlobalPoint, type LocalPoint, type NonDeletedSceneElementsMap,
} from "../engine/upstream";
import { rasterizeSvg } from "./fixtures/render-svg";

const editorInterface = { formFactor: "desktop", desktopUIMode: "full", userAgent: { isMobileDevice: false, platform: "unknown" }, isTouchScreen: false, canFitSidebar: true, isLandscape: true } as const;

function fixture(short = false, editing = false) {
  const bend = short ? 2 : 100;
  const arrow = newArrowElement({ type: "arrow", x: 64, y: 48, width: 200, height: 80, elbowed: true,
    points: [[0, 0], [bend, 0], [bend, 80], [200, 80]].map(([x, y]) => pointFrom<LocalPoint>(x!, y!)),
    fixedSegments: [{ index: 2, start: pointFrom<LocalPoint>(bend, 0), end: pointFrom<LocalPoint>(bend, 80) }] });
  const linear = new LinearElementEditor(arrow, arrayToMap([arrow]), editing);
  const state: AppState = { ...getDefaultAppState(), width: 640, height: 400, offsetLeft: 0, offsetTop: 0,
    scrollX: 1.25, scrollY: -3.125, selectedElementIds: { [arrow.id]: true }, selectedLinearElement: linear };
  return { arrow, state };
}

function sourceCanvas(elements: readonly ExcalidrawElement[], state: AppState, scale: number, vector: boolean) {
  const canvas = vector ? createVectorCanvas(Math.ceil(state.width * scale), Math.ceil(state.height * scale))
    : createNativeCanvas(Math.ceil(state.width * scale), Math.ceil(state.height * scale));
  const map = arrayToMap(getNonDeletedElements([...syncInvalidIndicesImmutable(elements)!.values()]));
  const selected = [...map.values()].filter(element => state.selectedElementIds[element.id]);
  renderInteractiveScene({
    app: new Proxy({}, { get(_, key) { throw new Error(`Unexpected source host read: ${String(key)}`); } }) as InteractiveSceneRenderConfig["app"],
    canvas: canvas as unknown as HTMLCanvasElement,
    elementsMap: toBrandedType<RenderableElementsMap>(map), allElementsMap: toBrandedType<NonDeletedSceneElementsMap>(map),
    selectedElements: selected, visibleElements: [...map.values()].filter(element => isElementInViewport(element, state.width, state.height, state, map)),
    appState: state, scale, editorInterface, deltaTime: 0,
    renderConfig: { selectionColor: state.theme === "dark" ? "#b4b0ff" : "#6965db", remoteSelectedElementIds: new Map(),
      remotePointerViewportCoords: new Map(), remotePointerUserStates: new Map(), remotePointerUsernames: new Map(), remotePointerButton: new Map(),
      lastViewportPosition: { x: 0, y: 0 }, renderScrollbars: false }, callback: () => {},
  });
  return canvas;
}

test("cropped elbow feedback matches the whole upstream scene at fractional pan, zoom, DPR and theme", async () => {
  const cases = [
    { theme: "light", zoom: 1, scale: 1, short: false, editing: false },
    { theme: "dark", zoom: 1, scale: 1.5, short: false, editing: false },
    { theme: "light", zoom: 0.25, scale: 2, short: false, editing: true },
    { theme: "dark", zoom: 4, scale: 1.5, short: false, editing: false },
    { theme: "light", zoom: 1, scale: 2, short: true, editing: false },
    { theme: "dark", zoom: 0.25, scale: 1, short: true, editing: true },
  ] as const;
  for (const entry of cases) {
    const { arrow, state } = fixture(entry.short, entry.editing);
    state.theme = entry.theme;
    state.zoom = { value: toBrandedType<AppState["zoom"]["value"]>(entry.zoom) };
    state.selectedLinearElement = { ...state.selectedLinearElement!, selectedPointsIndices: entry.editing ? [0] : null,
      hoverPointIndex: entry.editing ? 0 : -1, segmentMidPointHoveredCoords: entry.editing ? null : pointFrom<GlobalPoint>(64 + (entry.short ? 2 : 100), 88) };
    const before = JSON.stringify([arrow, state]);
    const layer = renderLinearFeedback([arrow], state, editorInterface, null, entry.scale)!;
    expect(layer).not.toBeNull();
    expect(layer.width * entry.zoom).toBeLessThanOrEqual(state.width);
    expect(layer.height * entry.zoom).toBeLessThanOrEqual(state.height);
    const resolution = entry.zoom * entry.scale;
    const left = (layer.x + state.scrollX) * resolution, top = (layer.y + state.scrollY) * resolution;
    expect(Math.abs(left - Math.round(left))).toBeLessThan(1e-8);
    expect(Math.abs(top - Math.round(top))).toBeLessThan(1e-8);
    const canvas = createNativeCanvas(Math.ceil(state.width * entry.scale), Math.ceil(state.height * entry.scale));
    const context = canvas.getContext("2d");
    context.drawImage(await loadImage(await rasterizeSvg(layer.svg)), Math.round(left), Math.round(top));
    const reference = sourceCanvas([arrow], state, entry.scale, true);
    if (!("getContent" in reference)) throw new Error("Expected source SVG canvas");
    const expected = createNativeCanvas(canvas.width, canvas.height).getContext("2d");
    expected.drawImage(await loadImage(await rasterizeSvg(reference.getContent())), 0, 0);
    expect(Buffer.from(context.getImageData(0, 0, canvas.width, canvas.height).data), JSON.stringify(entry))
      .toEqual(Buffer.from(expected.getImageData(0, 0, canvas.width, canvas.height).data));
    expect(JSON.stringify([arrow, state])).toBe(before);
  }
});

test("source endpoint radius, fixed and phantom fills, hover and short-segment suppression survive SVG decoding", async () => {
  const { arrow, state } = fixture();
  state.scrollX = 0; state.scrollY = 0;
  const source = sourceCanvas([arrow], state, 1, false).getContext("2d");
  const layer = renderLinearFeedback([arrow], state, editorInterface, null)!;
  const image = await loadImage(await rasterizeSvg(layer.svg));
  const raster = createNativeCanvas(image.width, image.height).getContext("2d");
  raster.drawImage(image, 0, 0);
  const pixel = (x: number, y: number) => [...raster.getImageData(Math.round(x - layer.x), Math.round(y - layer.y), 1, 1).data];
  for (const [x, y] of [[64, 48], [114, 48], [164, 88]]) {
    expect(pixel(x!, y!)).toEqual([...source.getImageData(x!, y!, 1, 1).data]);
  }
  expect(pixel(64, 48)[3]).toBeGreaterThan(200);
  expect(pixel(64 + LinearElementEditor.POINT_HANDLE_SIZE / 2 + 1, 48)[3]).toBe(0);
  expect(pixel(114, 48)[3]).toBeLessThan(200);
  expect(pixel(164, 88)).toEqual(pixel(64, 48));
  const short = fixture(true);
  short.state.scrollX = 0; short.state.scrollY = 0;
  const visible = renderLinearFeedback([short.arrow], short.state, editorInterface, null)!;
  const tiny = createNativeCanvas(Math.round(visible.width), Math.round(visible.height)).getContext("2d");
  tiny.drawImage(await loadImage(await rasterizeSvg(visible.svg)), 0, 0);
  // The too-short first midpoint is omitted by source policy, leaving its
  // endpoint's white fill instead of a phantom purple overlay at (65,48).
  expect([...tiny.getImageData(65 - visible.x, 48 - visible.y, 1, 1).data]).toEqual(pixel(64, 48));
});

test("feedback cache depends on the selected source controls, not unrelated elements or pointer motion", () => {
  const { arrow, state } = fixture();
  const unrelated = newElement({ type: "rectangle", x: 300, y: 300, width: 100, height: 50 });
  const layer = renderLinearFeedback([arrow, unrelated], state, editorInterface, null)!;
  expect(renderLinearFeedback([arrow, { ...unrelated, x: 400 }], state, editorInterface, { x: 200, y: 200 })).toBe(layer);
  const hovered: AppState = { ...state, selectedLinearElement: { ...state.selectedLinearElement!, hoverPointIndex: 0 } };
  expect(renderLinearFeedback([arrow], hovered, editorInterface, null)?.version).not.toBe(layer.version);
  expect(renderLinearFeedback([arrow], { ...state, viewModeEnabled: true }, editorInterface, null)).toBeNull();
  expect(renderLinearFeedback([arrow], { ...state, selectedLinearElement: null }, editorInterface, null)).toBeNull();
  expect(renderLinearFeedback([arrow], { ...state, selectedElementIds: { [unrelated.id]: true } }, editorInterface, null)).toBeNull();
  expect(renderLinearFeedback([arrow, unrelated], { ...state, selectedElementIds: { [arrow.id]: true, [unrelated.id]: true } }, editorInterface, null)).toBeNull();
  const offscreen = { ...arrow, x: 100_000 };
  expect(renderLinearFeedback([offscreen], state, editorInterface, null)).toBeNull();
  const huge = { ...arrow, x: -100_000, width: 200_000,
    points: [[0, 0], [100_000, 0], [100_000, 80], [200_000, 80]].map(([x, y]) => pointFrom<LocalPoint>(x!, y!)) };
  const bounded = renderLinearFeedback([huge], state, editorInterface, null)!;
  expect(bounded.width).toBeLessThanOrEqual(state.width);
  expect(bounded.height).toBeLessThanOrEqual(state.height);
});
