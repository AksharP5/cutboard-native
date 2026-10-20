import rough from "roughjs/bin/rough";
import { toBrandedType } from "@excalidraw/common";
import { renderStaticScene } from "@excalidraw/excalidraw/renderer/staticScene";
import { snapScrollToDevicePixels } from "@excalidraw/excalidraw/renderer/helpers";
import type { RenderableElementsMap } from "@excalidraw/excalidraw/scene/types";
import {
  convertToExcalidrawElements, createNativeCanvas, elementWithCanvasCache,
  getDefaultAppState, getElementAbsoluteCoords, pointFrom, renderEnvironment,
  resolveElementRenderState, syncInvalidIndices,
  type AppState, type ExcalidrawElementSkeleton, type LocalPoint, type NonDeletedExcalidrawElement,
  type NonDeletedSceneElementsMap,
} from "../../engine/upstream";

type Matrix = { a: number; b: number; c: number; d: number; e: number; f: number };
type Point = [number, number];
type Blit = { matrix: Matrix; draw: [number, number, number, number]; origin: Point };
const environment = renderEnvironment();

function sourceBlit(element: NonDeletedExcalidrawElement, appState: AppState, scale: number) {
  const canvas = createNativeCanvas(Math.ceil(400 * scale), Math.ceil(300 * scale));
  const context = canvas.getContext("2d"), originalDraw = context.drawImage;
  const blits: Blit[] = [];
  Object.defineProperty(context, "drawImage", { value: (...args: unknown[]) => {
    const [image, x, y, width, height] = args;
    if (args.length !== 5 || typeof x !== "number" || typeof y !== "number" || typeof width !== "number" || typeof height !== "number") {
      throw new Error("The source cached-element blit contract changed");
    }
    if (image !== elementWithCanvasCache.get(element)?.canvas) throw new Error("Expected the actual source element cache");
    const { a, b, c, d, e, f } = context.getTransform();
    blits.push({ matrix: { a, b, c, d, e, f }, draw: [x, y, width, height], origin: [a * x + c * y + e, b * x + d * y + f] });
    return Reflect.apply(originalDraw, context, args);
  } });
  const target = canvas as unknown as HTMLCanvasElement;
  const map = new Map(syncInvalidIndices([element]).map(value => [value.id, value]));
  renderStaticScene({
    canvas: target, rc: rough.canvas(target), elementsMap: toBrandedType<RenderableElementsMap>(map),
    allElementsMap: toBrandedType<NonDeletedSceneElementsMap>(map), visibleElements: [element], scale, appState,
    renderConfig: {
      canvasBackgroundColor: "transparent", scale, renderEnvironment: environment,
      imageCache: new Map(), renderGrid: false, isExporting: false, renderLinks: false,
      embedsValidationStatus: new Map(), elementsPendingErasure: new Set(), pendingFlowchartNodes: null, theme: appState.theme,
    },
  });
  if (blits.length !== 1) throw new Error(`Expected one source cached blit, received ${blits.length}`);
  const cache = elementWithCanvasCache.get(element);
  if (!cache?.canvas) throw new Error("Source rendering failed to populate the element cache");
  return { blit: blits[0]!, cache: { scale: cache.scale, width: cache.canvas.width, height: cache.canvas.height } };
}

export const projectionInputs = [
  ...[0.25, 1, 4].flatMap(zoom => [1, 1.25, 1.5, 2].map(scale => ({
    name: `zoom-${zoom}-dpr-${scale}`, zoom, scale, x: 100.2, y: -100.2, angle: 0, type: "rectangle" as const,
  }))),
  { name: "positive-half-tie", zoom: 1, scale: 1.5, x: 101, y: 103, angle: 0, type: "diamond" as const },
  { name: "negative-half-tie", zoom: 1, scale: 1.5, x: -101, y: -103, angle: 0, type: "ellipse" as const },
  { name: "quarter-turn", zoom: 1, scale: 1.5, x: 100.2, y: -100.2, angle: Math.PI / 2, type: "stickynote" as const },
  { name: "half-turn", zoom: 0.25, scale: 1.25, x: -100.2, y: 100.2, angle: Math.PI, type: "rectangle" as const },
  { name: "three-quarter-turn", zoom: 4, scale: 2, x: -100.2, y: -100.2, angle: Math.PI * 1.5, type: "line" as const },
];

/** Expected placements come from two actual source renders, never a copied snap formula. */
export function sourceProjectionCases() {
  return projectionInputs.map(input => {
    const common = {
      id: input.name, x: input.x, y: input.y, width: 101, height: 61,
      angle: toBrandedType<NonDeletedExcalidrawElement["angle"]>(input.angle), roughness: 0,
    };
    const skeleton: ExcalidrawElementSkeleton = input.type === "line"
      ? { ...common, type: "line", points: [pointFrom<LocalPoint>(0, 0), pointFrom<LocalPoint>(-101, 61)] }
      : input.type === "stickynote" ? { ...common, type: "stickynote" } : { ...common, type: input.type };
    const element = syncInvalidIndices(convertToExcalidrawElements([skeleton], { regenerateIds: false }))[0]!;
    const appState = snapScrollToDevicePixels({
      ...getDefaultAppState(), width: 400, height: 300, offsetLeft: 0, offsetTop: 0,
      zoom: { value: toBrandedType<AppState["zoom"]["value"]>(input.zoom) },
      scrollX: 3.123, scrollY: -2.456, viewBackgroundColor: "transparent", shouldCacheIgnoreZoom: false,
    }, input.scale);
    const snapped = sourceBlit(element, appState, input.scale);
    const unrounded = sourceBlit(element, { ...appState, shouldCacheIgnoreZoom: true }, input.scale);
    const map = new Map([[element.id, element]]), [x1, y1, x2, y2] = getElementAbsoluteCoords(element, map);
    const { offset } = resolveElementRenderState(element, map, { elementsPendingErasure: new Set(), pendingFlowchartNodes: null });
    // Read padding from the unsnapped draw call, so an upstream cache-layout change is observable.
    const padding = (x1 + offset.x + appState.scrollX) * input.scale - unrounded.blit.draw[0];
    return {
      name: input.name, element,
      snap: { origin: [x1 + offset.x, y1 + offset.y] as Point, center: [(x1 + x2) / 2 + offset.x, (y1 + y2) / 2 + offset.y] as Point, angle: element.angle, padding },
      zoom: input.zoom, scale: input.scale, scroll: [appState.scrollX, appState.scrollY] as Point,
      offset: [(snapped.blit.origin[0] - unrounded.blit.origin[0]) / input.scale, (snapped.blit.origin[1] - unrounded.blit.origin[1]) / input.scale] as Point,
      snapped: snapped.blit, unrounded: unrounded.blit, cache: snapped.cache,
    };
  });
}

if (import.meta.main) {
  console.log(JSON.stringify(sourceProjectionCases()));
  process.exit(0);
}
