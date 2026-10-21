import rough from "roughjs/bin/rough";
import { toBrandedType } from "@excalidraw/common";
import { renderStaticScene } from "@excalidraw/excalidraw/renderer/staticScene";
import { snapScrollToDevicePixels } from "@excalidraw/excalidraw/renderer/helpers";
import type { RenderableElementsMap } from "@excalidraw/excalidraw/scene/types";
import {
  convertToExcalidrawElements, createNativeCanvas, elementWithCanvasCache,
  getContainerElement, getDefaultAppState, getElementAbsoluteCoords, isTextElement, pointFrom, renderEnvironment,
  resolveElementRenderState, syncInvalidIndices,
  type AppState, type ExcalidrawElementSkeleton, type LocalPoint, type NonDeletedExcalidrawElement,
  type NonDeletedSceneElementsMap,
} from "../../engine/upstream";

type Matrix = { a: number; b: number; c: number; d: number; e: number; f: number };
type Point = [number, number];
type Blit = { matrix: Matrix; draw: [number, number, number, number]; origin: Point };
const environment = renderEnvironment();

function sourceBlit(element: NonDeletedExcalidrawElement, appState: AppState, scale: number, elements: readonly NonDeletedExcalidrawElement[] = [element]) {
  const canvas = createNativeCanvas(Math.ceil(400 * scale), Math.ceil(300 * scale));
  const context = canvas.getContext("2d"), originalDraw = context.drawImage;
  const blits: Blit[] = [];
  Object.defineProperty(context, "drawImage", { value: (...args: unknown[]) => {
    const [image, x, y, width, height] = args;
    if (args.length !== 5 || typeof x !== "number" || typeof y !== "number" || typeof width !== "number" || typeof height !== "number") {
      throw new Error("The source cached-element blit contract changed");
    }
    if (image !== elementWithCanvasCache.get(element)?.canvas) {
      if (!elements.some(element => image === elementWithCanvasCache.get(element)?.canvas)) throw new Error("Expected an actual source element cache from the fixture graph");
      return Reflect.apply(originalDraw, context, args);
    }
    const { a, b, c, d, e, f } = context.getTransform();
    blits.push({ matrix: { a, b, c, d, e, f }, draw: [x, y, width, height], origin: [a * x + c * y + e, b * x + d * y + f] });
    return Reflect.apply(originalDraw, context, args);
  } });
  const target = canvas as unknown as HTMLCanvasElement;
  const map = new Map(syncInvalidIndices(elements).map(value => [value.id, value]));
  renderStaticScene({
    canvas: target, rc: rough.canvas(target), elementsMap: toBrandedType<RenderableElementsMap>(map),
    allElementsMap: toBrandedType<NonDeletedSceneElementsMap>(map), visibleElements: [...map.values()], scale, appState,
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

const unboundTextProjectionInputs = [
  ...[0.25, 1, 4].flatMap(zoom => [1, 1.25, 1.5, 2].map(scale => ({
    name: `text-zoom-${zoom}-dpr-${scale}`, zoom, scale, x: 100.2, y: -100.2, angle: 0, fontSize: 23,
  }))),
  { name: "text-positive-half-tie", zoom: 1, scale: 1.5, x: 101, y: 103, angle: 0, fontSize: 20 },
  { name: "text-negative-half-tie", zoom: 1, scale: 1.5, x: -101, y: -103, angle: 0, fontSize: 20 },
  { name: "text-quarter-turn", zoom: 0.25, scale: 1.5, x: 101, y: 103, angle: Math.PI / 2, fontSize: 23 },
];

const boundTextProjectionInputs = [
  ...[0.25, 1, 4].flatMap(zoom => [1, 1.25, 1.5, 2].map(scale => ({
    name: `bound-text-zoom-${zoom}-dpr-${scale}`, zoom, scale, x: 100.2, y: -100.2, angle: 0, fontSize: 23,
  }))),
  { name: "bound-text-positive-half-tie", zoom: 1, scale: 1.5, x: 101, y: 103, angle: 0, fontSize: 23 },
  { name: "bound-text-negative-half-tie", zoom: 1, scale: 1.5, x: -101, y: -103, angle: 0, fontSize: 23 },
  { name: "bound-text-quarter-turn", zoom: 0.25, scale: 1.5, x: 101, y: 103, angle: Math.PI / 2, fontSize: 23 },
];

export function sourceProjectionCase(input: { name: string; zoom: number; scale: number }, element: NonDeletedExcalidrawElement, scroll: Point = [3.123, -2.456], elements: readonly NonDeletedExcalidrawElement[] = [element]) {
  const appState = snapScrollToDevicePixels({
    ...getDefaultAppState(), width: 400, height: 300, offsetLeft: 0, offsetTop: 0,
    zoom: { value: toBrandedType<AppState["zoom"]["value"]>(input.zoom) },
    scrollX: scroll[0], scrollY: scroll[1], viewBackgroundColor: "transparent", shouldCacheIgnoreZoom: false,
  }, input.scale);
  const unroundedState = { ...appState, shouldCacheIgnoreZoom: true };
  const snapped = sourceBlit(element, appState, input.scale, elements);
  const unrounded = sourceBlit(element, unroundedState, input.scale, elements);
  const map = new Map(elements.map(element => [element.id, element])), [x1, y1, x2, y2] = getElementAbsoluteCoords(element, map);
  const { offset } = resolveElementRenderState(element, map, { elementsPendingErasure: new Set(), pendingFlowchartNodes: null });
  // Read padding from the unsnapped draw call, so an upstream cache-layout change is observable.
  const padding = (x1 + offset.x + appState.scrollX) * input.scale - unrounded.blit.draw[0];
  const container = isTextElement(element) ? getContainerElement(element, map) : null;
  let sharedAnchor: { origin: Point; padding: number } | undefined;
  if (container && !container.angle) {
    const [anchorX, anchorY] = getElementAbsoluteCoords(container, map);
    const anchorElement = map.get(container.id);
    if (!anchorElement) throw new Error("Source bound-text container is missing from the fixture graph");
    const anchor = sourceBlit(anchorElement, unroundedState, input.scale, elements);
    sharedAnchor = {
      origin: [anchorX + offset.x, anchorY + offset.y],
      padding: (anchorX + offset.x + appState.scrollX) * input.scale - anchor.blit.draw[0],
    };
  }
  return {
    name: input.name, element, elements,
    snap: { origin: [x1 + offset.x, y1 + offset.y] as Point, center: [(x1 + x2) / 2 + offset.x, (y1 + y2) / 2 + offset.y] as Point, angle: element.angle, padding, ...(sharedAnchor ? { sharedAnchor } : {}) },
    zoom: input.zoom, scale: input.scale, scroll: [appState.scrollX, appState.scrollY] as Point,
    offset: [(snapped.blit.origin[0] - unrounded.blit.origin[0]) / input.scale, (snapped.blit.origin[1] - unrounded.blit.origin[1]) / input.scale] as Point,
    snapped: snapped.blit, unrounded: unrounded.blit, cache: snapped.cache,
  };
}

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
    return sourceProjectionCase(input, element);
  });
}

export function sourceUnboundTextProjectionCases() {
  const cases = unboundTextProjectionInputs.map(input => {
    const [element] = syncInvalidIndices(convertToExcalidrawElements([{
      id: input.name, type: "text", text: "Unbound text", fontFamily: 5, fontSize: input.fontSize,
      x: input.x, y: input.y, angle: toBrandedType<NonDeletedExcalidrawElement["angle"]>(input.angle),
    }], { regenerateIds: false }));
    return sourceProjectionCase(input, element!);
  });
  const [gpuElement] = syncInvalidIndices(convertToExcalidrawElements([{
    id: "free-text-gpu-half-tie", type: "text", text: "HHHHHHHH", strokeColor: "#000000",
    fontFamily: 5, fontSize: 20, x: 401, y: 301, angle: toBrandedType<NonDeletedExcalidrawElement["angle"]>(0),
  }], { regenerateIds: false }));
  return [...cases, sourceProjectionCase({ name: gpuElement!.id, zoom: 1, scale: 1.5 }, gpuElement!, [0, 0])];
}

export function sourceBoundTextProjectionCases() {
  function pair(input: typeof boundTextProjectionInputs[number], scroll?: Point) {
    const elements = syncInvalidIndices(convertToExcalidrawElements([{
      id: `${input.name}-body`, type: "rectangle", x: input.x, y: input.y, width: 241, height: 121,
      angle: toBrandedType<NonDeletedExcalidrawElement["angle"]>(input.angle), roughness: 0, strokeWidth: 2,
      strokeColor: "#000000", backgroundColor: "transparent", customData: { projection: { retained: true } },
      label: { text: "HHHHHHHH", strokeColor: "#000000", fontFamily: 5, fontSize: input.fontSize },
    }], { regenerateIds: false }));
    return elements.map(element => sourceProjectionCase({ ...input, name: `${input.name}-${isTextElement(element) ? "label" : "body"}` }, element, scroll, elements));
  }
  return [
    ...boundTextProjectionInputs.flatMap(input => pair(input)),
    ...pair({ name: "bound-text-gpu-half-tie", zoom: 1, scale: 1.5, x: 401, y: 301, angle: 0, fontSize: 20 }, [0, 0]),
  ];
}

if (import.meta.main) {
  console.log(JSON.stringify([...sourceProjectionCases(), ...sourceUnboundTextProjectionCases(), ...sourceBoundTextProjectionCases()]));
  process.exit(0);
}
