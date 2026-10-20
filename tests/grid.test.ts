import { expect, test } from "bun:test";
import rough from "roughjs/bin/rough";
import { toBrandedType } from "@excalidraw/common";
import { renderStaticScene } from "@excalidraw/excalidraw/renderer/staticScene";
import type { RenderableElementsMap } from "@excalidraw/excalidraw/scene/types";
import { gridDisplayList, type GridLine, type GridViewport } from "../engine/grid";
import { createNativeCanvas, getDefaultAppState, type AppState, type NonDeletedSceneElementsMap } from "../engine/upstream";

const viewport: GridViewport = { width: 321, height: 187, zoom: 1, scrollX: 0, scrollY: 0,
  theme: "light", gridSize: 20, gridStep: 5, scale: 1 };

function sourcePixels(options: GridViewport) {
  const canvas = createNativeCanvas(Math.trunc(options.width * options.scale), Math.trunc(options.height * options.scale));
  const target = canvas as unknown as HTMLCanvasElement;
  renderStaticScene({
    canvas: target, rc: rough.canvas(target), scale: options.scale,
    elementsMap: toBrandedType<RenderableElementsMap>(new Map()),
    allElementsMap: toBrandedType<NonDeletedSceneElementsMap>(new Map()), visibleElements: [],
    appState: { ...getDefaultAppState(), width: options.width, height: options.height, offsetLeft: 0, offsetTop: 0,
      zoom: { value: toBrandedType<AppState["zoom"]["value"]>(options.zoom) },
      scrollX: options.scrollX, scrollY: options.scrollY, theme: options.theme,
      gridSize: toBrandedType<AppState["gridSize"]>(options.gridSize),
      gridStep: toBrandedType<AppState["gridStep"]>(options.gridStep), viewBackgroundColor: null },
    renderConfig: { canvasBackgroundColor: "transparent", scale: options.scale, renderGrid: true,
      imageCache: new Map(), isExporting: false, embedsValidationStatus: new Map(),
      elementsPendingErasure: new Set(), pendingFlowchartNodes: null, theme: options.theme },
  });
  return Buffer.from(canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data);
}

function displayPixels(options: GridViewport, lines: readonly GridLine[], sourceTransform = false) {
  const canvas = createNativeCanvas(Math.trunc(options.width * options.scale), Math.trunc(options.height * options.scale));
  const context = canvas.getContext("2d");
  const zoom = sourceTransform ? options.zoom : 1;
  context.scale(options.scale * zoom, options.scale * zoom);
  for (const line of lines) {
    context.beginPath();
    context.lineWidth = line.width / zoom;
    context.strokeStyle = line.color;
    context.setLineDash(line.dash.map(value => value / zoom));
    context.moveTo(line.x1 / zoom, line.y1 / zoom);
    context.lineTo(line.x2 / zoom, line.y2 / zoom);
    context.stroke();
  }
  return Buffer.from(context.getImageData(0, 0, canvas.width, canvas.height).data);
}

test("grid display list preserves source Canvas pixels and logical dash coverage across DPR, zoom, themes and negative pan ties", () => {
  for (const zoom of [0.25, 1, 4]) for (const scale of [1, 1.5, 2]) for (const theme of ["light", "dark"] as const) {
    for (const scroll of [{ x: -31.25, y: 16.5 }, { x: -0.5 / (zoom * scale), y: 0.5 / (zoom * scale) }]) {
      const options = { ...viewport, zoom, scale, theme, scrollX: scroll.x, scrollY: scroll.y };
      const lines = gridDisplayList(options);
      const actual = displayPixels(options, lines), expected = sourcePixels(options);
      expect(displayPixels(options, lines, true).equals(expected), JSON.stringify(options)).toBe(true);
      // Flattening the 4× source transform changes Skia dash-edge tessellation
      // by up to 4/255 coverage, without changing stroke positions or phase.
      let coverageDifference = 0;
      for (let i = 0; i < actual.length; i += 4) {
        coverageDifference = Math.max(coverageDifference, Math.abs(actual[i + 3]! - expected[i + 3]!));
        for (let channel = 0; channel < 3; channel++) {
          coverageDifference = Math.max(coverageDifference,
            Math.abs(actual[i + channel]! * actual[i + 3]! - expected[i + channel]! * expected[i + 3]!) / 255);
        }
      }
      expect(coverageDifference, JSON.stringify(options)).toBeLessThanOrEqual(4);
    }
  }
});

test("source retains solid major lines while suppressing tightly spaced minor lines, including gridStep one", () => {
  const small = gridDisplayList({ ...viewport, zoom: 0.25 });
  expect(small.length).toBeGreaterThan(0);
  expect(small.every(line => line.dash.length === 0)).toBe(true);
  expect(gridDisplayList({ ...viewport, zoom: 0.25, gridStep: 1 })).toEqual([]);
  const normal = gridDisplayList(viewport);
  expect(normal.some(line => line.dash.length > 0)).toBe(true);
  expect(normal.some(line => line.dash.length === 0)).toBe(true);
  expect(normal.some(line => line.x1 < 0 || line.y1 < 0)).toBe(true);
  expect(gridDisplayList({ ...viewport, gridStep: 1 }).every(line => line.dash.length > 0)).toBe(true);
  expect(new Set(gridDisplayList({ ...viewport, theme: "dark" }).map(line => line.color)))
    .not.toEqual(new Set(normal.map(line => line.color)));
});

test("grid display-list cost follows line count at desktop sizes rather than individual dash count", () => {
  for (const [width, height] of [[1920, 1080], [3840, 2160]] as const) {
    const options = { ...viewport, width, height };
    const lines = gridDisplayList(options);
    // Each full source stroke is one record, including its long dashed interval.
    expect(lines.length).toBeLessThanOrEqual((width + height) / options.gridSize + 8);
    expect(lines.filter(line => line.dash.length > 0).every(line => line.dash.length === 2)).toBe(true);
    expect(JSON.stringify(lines).length).toBeLessThan(lines.length * 160);
  }
  expect(() => gridDisplayList({ ...viewport, gridSize: 0 })).toThrow("Invalid grid viewport");
});
