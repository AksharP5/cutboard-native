import rough from "roughjs/bin/rough";
import { toBrandedType } from "@excalidraw/common";
import { renderStaticScene } from "@excalidraw/excalidraw/renderer/staticScene";
import type { RenderableElementsMap } from "@excalidraw/excalidraw/scene/types";
import { getDefaultAppState, type AppState, type NonDeletedSceneElementsMap } from "./upstream";

export type GridViewport = Readonly<{
  width: number;
  height: number;
  zoom: number;
  scrollX: number;
  scrollY: number;
  theme: AppState["theme"];
  gridSize: number;
  gridStep: number;
  scale: number;
}>;

export type GridLine = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  width: number;
  color: string;
  dash: number[];
};

/** Screen-logical strokes, retaining offscreen endpoints so clipping preserves dash phase. */
export function gridDisplayList(viewport: GridViewport): GridLine[] {
  const { width, height, zoom, scrollX, scrollY, theme, gridSize, gridStep, scale } = viewport;
  if (![width, height, zoom, scrollX, scrollY, gridSize, gridStep, scale].every(Number.isFinite)
    || width < 0 || height < 0 || zoom <= 0 || gridSize <= 0 || gridStep <= 0 || scale <= 0
    || ![width * scale, height * scale, width / zoom, height / zoom, zoom * scale, gridSize * 2].every(Number.isFinite)) {
    throw new RangeError("Invalid grid viewport");
  }
  const lines: GridLine[] = [];
  let state = { sx: 1, sy: 1, tx: 0, ty: 0, lineWidth: 1, strokeStyle: "#000000", dash: [] as number[] };
  const stack: typeof state[] = [];
  let start: [number, number] | undefined;
  let end: [number, number] | undefined;
  const point = (x: number, y: number): [number, number] => [
    (x * state.sx + state.tx) / scale,
    (y * state.sy + state.ty) / scale,
  ];
  const operations = {
    get lineWidth() { return state.lineWidth; },
    set lineWidth(value: number) { state.lineWidth = value; },
    get strokeStyle() { return state.strokeStyle; },
    set strokeStyle(value: string) { state.strokeStyle = value; },
    setTransform(a: number, b: number, c: number, d: number, e: number, f: number) {
      if (b !== 0 || c !== 0 || a !== d || a <= 0) throw new Error("Grid renderer used an unsupported transform");
      state = { ...state, sx: a, sy: d, tx: e, ty: f };
    },
    scale(x: number, y: number) {
      if (x !== y || x <= 0) throw new Error("Grid renderer used nonuniform scaling");
      state = { ...state, sx: state.sx * x, sy: state.sy * y };
    },
    clearRect(x: number, y: number, clearedWidth: number, clearedHeight: number) {
      if (x !== 0 || y !== 0 || clearedWidth !== canvas.width / scale || clearedHeight !== canvas.height / scale) {
        throw new Error("Grid renderer used a partial canvas clear");
      }
    },
    save() { stack.push({ ...state, dash: [...state.dash] }); },
    restore() {
      const previous = stack.pop();
      if (!previous) throw new Error("Grid renderer restored an unsaved context");
      state = previous;
    },
    beginPath() { start = undefined; end = undefined; },
    setLineDash(value: number[]) { state.dash = [...value]; },
    moveTo(x: number, y: number) {
      if (start) throw new Error("Grid renderer used multiple subpaths");
      start = point(x, y);
    },
    lineTo(x: number, y: number) {
      if (!start || end) throw new Error("Grid renderer used a nonlinear path");
      end = point(x, y);
    },
    stroke() {
      if (!start || !end || start[0] !== end[0] && start[1] !== end[1]) throw new Error("Grid renderer used a non-axis-aligned stroke");
      const factor = state.sx / scale;
      const line = { x1: start[0], y1: start[1], x2: end[0], y2: end[1], width: state.lineWidth * factor,
        color: state.strokeStyle, dash: state.dash.map(value => value * factor) };
      if (![line.x1, line.y1, line.x2, line.y2, line.width, ...line.dash].every(Number.isFinite)) throw new Error("Grid renderer produced invalid coordinates");
      lines.push(line);
    },
  };
  const context = new Proxy(operations, {
    get(target, key, receiver) {
      if (!Object.hasOwn(target, key)) throw new Error(`Unsupported grid Canvas2D operation: ${String(key)}`);
      return Reflect.get(target, key, receiver);
    },
    set(target, key, value, receiver) {
      if (!Object.hasOwn(target, key)) throw new Error(`Unsupported grid Canvas2D property: ${String(key)}`);
      return Reflect.set(target, key, value, receiver);
    },
  });
  // HTML canvas backing dimensions truncate CSS size × DPR in StaticCanvas.tsx.
  const canvas = {
    width: Math.trunc(width * scale), height: Math.trunc(height * scale),
    getContext(kind: string) {
      if (kind !== "2d") throw new Error(`Unsupported grid canvas context: ${kind}`);
      return context;
    },
  } as unknown as HTMLCanvasElement;
  renderStaticScene({
    canvas, rc: rough.canvas(canvas), scale,
    elementsMap: toBrandedType<RenderableElementsMap>(new Map()),
    allElementsMap: toBrandedType<NonDeletedSceneElementsMap>(new Map()), visibleElements: [],
    appState: { ...getDefaultAppState(), width, height, offsetLeft: 0, offsetTop: 0, scrollX, scrollY, theme,
      zoom: { value: toBrandedType<AppState["zoom"]["value"]>(zoom) },
      gridSize: toBrandedType<AppState["gridSize"]>(gridSize), gridStep: toBrandedType<AppState["gridStep"]>(gridStep),
      viewBackgroundColor: null },
    renderConfig: { scale, canvasBackgroundColor: "transparent", imageCache: new Map(), renderGrid: true,
      isExporting: false, embedsValidationStatus: new Map(), elementsPendingErasure: new Set(),
      pendingFlowchartNodes: null, theme },
  });
  if (stack.length) throw new Error("Grid renderer left an unbalanced context");
  return lines;
}
