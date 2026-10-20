import { expect, test } from "bun:test";
import { loadImage } from "@napi-rs/canvas";
import { toBrandedType } from "@excalidraw/common";
import { getTextAutoResizeHandle } from "@excalidraw/excalidraw/textAutoResizeHandle";
import { renderTextFeedback } from "../engine/text-feedback";
import { convertToExcalidrawElements, createNativeCanvas, getDefaultAppState, newElement, newTextElement, type AppState } from "../engine/upstream";
import type { RenderLayer } from "../engine/render";

const editorInterface = { formFactor: "desktop", desktopUIMode: "full", userAgent: { isMobileDevice: false, platform: "unknown" }, isTouchScreen: false, canFitSidebar: true, isLandscape: true } as const;
const state = (patch: Partial<AppState> = {}): AppState => ({ ...getDefaultAppState(), width: 800, height: 600, offsetLeft: 0, offsetTop: 0, ...patch });

async function raster(layer: RenderLayer, zoom = 1) {
  const image = await loadImage(Buffer.from(layer.svg));
  const context = createNativeCanvas(image.width, image.height).getContext("2d");
  context.drawImage(image, 0, 0);
  return (x: number, y: number) => {
    const px = Math.round((x - layer.x) * zoom), py = Math.round((y - layer.y) * zoom);
    if (px < 0 || py < 0 || px >= image.width || py >= image.height) return 0;
    return context.getImageData(px, py, 1, 1).data[3]!;
  };
}

test("source text hover draws the actual diamond and arrow anchor rather than bounding rectangles", async () => {
  const diamond = newElement({ type: "diamond", x: 100, y: 100, width: 160, height: 100 });
  const layer = renderTextFeedback([diamond], state({ textToolHover: { type: "container", elementId: diamond.id } }), editorInterface, { x: 180, y: 150 })!;
  const alpha = await raster(layer);
  expect(alpha(180, 100)).toBeGreaterThan(100);
  expect(alpha(100, 100)).toBe(0);
  expect(alpha(180, 150)).toBe(0);

  const arrow = convertToExcalidrawElements([{ type: "arrow", x: 100, y: 200, width: 200, height: 0 }])[0]!;
  const anchor = renderTextFeedback([arrow], state({ textToolHover: { type: "arrow", elementId: arrow.id, anchor: "end" } }), editorInterface, { x: 300, y: 200 })!;
  const marker = await raster(anchor);
  expect(marker(300, 200)).toBeGreaterThan(0);
  expect(marker(200, 200)).toBe(0);
  expect(anchor.width).toBeLessThan(100);
});

test("source wrapped-text feedback has screen-sized dashes, preserves cached geometry, and clips huge targets", async () => {
  const text = { ...newTextElement({ x: 100, y: 100, text: "Wrapped text" }), width: 160, autoResize: false };
  const appState = state({ editingTextElement: text });
  const layer = renderTextFeedback([text], appState, editorInterface, null)!;
  expect(renderTextFeedback([text], appState, editorInterface, { x: 200, y: 200 })).toBe(layer);
  const alpha = await raster(layer);
  const row = Array.from({ length: 100 }, (_, index) => alpha(100 + index, 96));
  expect(row.some(value => value > 0)).toBe(true);
  expect(row.some(value => value === 0)).toBe(true);
  expect(Math.max(...row)).toBeLessThanOrEqual(128);
  expect(alpha(180, 110)).toBe(0);
  expect(renderTextFeedback([text], state(), editorInterface, null)).toBeNull();
  expect(renderTextFeedback([text], { ...appState, viewModeEnabled: true }, editorInterface, null)).toBeNull();

  const huge = newElement({ type: "ellipse", x: -100_000, y: -100_000, width: 200_000, height: 200_000 });
  const zoom = 4;
  const clipped = renderTextFeedback([huge], state({ zoom: { value: toBrandedType<AppState["zoom"]["value"]>(zoom) }, textToolHover: { type: "container", elementId: huge.id } }), editorInterface, { x: 0, y: 0 })!;
  expect(clipped.width * zoom).toBeLessThanOrEqual(800);
  expect(clipped.height * zoom).toBeLessThanOrEqual(600);
});

test("a separate text hover preserves the selected reset handle and resizing invalidates its cached geometry", async () => {
  const text = { ...newTextElement({ x: 100, y: 100, text: "Wrapped text" }), width: 160, autoResize: false };
  const diamond = newElement({ type: "diamond", x: 600, y: 100, width: 160, height: 100 });
  const appState = state({ selectedElementIds: { [text.id]: true }, textToolHover: { type: "container", elementId: diamond.id } });
  const handle = getTextAutoResizeHandle(text, 1, "desktop")!;
  const layer = renderTextFeedback([text, diamond], appState, editorInterface, { x: 680, y: 150 })!;
  const alpha = await raster(layer);
  expect(alpha(handle.center[0], handle.center[1])).toBeGreaterThan(0);
  expect(alpha(680, 100)).toBeGreaterThan(0);
  expect(layer.width).toBeLessThanOrEqual(appState.width);
  expect(layer.height).toBeLessThanOrEqual(appState.height);

  const enclosingHover = { ...diamond, x: 100, y: 0, width: 600, height: 400 };
  const before = renderTextFeedback([text, enclosingHover], appState, editorInterface, null)!;
  const resized = { ...text, width: 200 };
  const after = renderTextFeedback([resized, enclosingHover], appState, editorInterface, null)!;
  expect([after.x, after.y, after.width, after.height]).toEqual([before.x, before.y, before.width, before.height]);
  expect(after.version).not.toBe(before.version);
  const resizedHandle = getTextAutoResizeHandle(resized, 1, "desktop")!;
  const updated = await raster(after);
  expect(updated(handle.center[0], handle.center[1])).toBe(0);
  expect(updated(resizedHandle.center[0], resizedHandle.center[1])).toBeGreaterThan(0);
});
