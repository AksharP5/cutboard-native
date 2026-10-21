import rough from "roughjs/bin/rough";
import { toBrandedType } from "@excalidraw/common";
import { renderStaticScene } from "@excalidraw/excalidraw/renderer/staticScene";
import type { RenderableElementsMap } from "@excalidraw/excalidraw/scene/types";
import {
  convertToExcalidrawElements, createNativeCanvas, getDefaultAppState, isArrowElement, isTextElement,
  pointFrom, redrawTextBoundingBox, renderEnvironment, Scene, syncInvalidIndices,
  type AppState, type ExcalidrawElementSkeleton, type LocalPoint, type NonDeletedExcalidrawElement,
  type NonDeletedSceneElementsMap,
} from "../../engine/upstream";
import { sourceProjectionCase } from "./canvas-projection";

type Kind = "straight" | "curved" | "elbow";
type Heads = "none" | "start-only" | "end-only" | "both";
type Rect = [number, number, number, number];
type Matrix = { a: number; b: number; c: number; d: number; e: number; f: number };
type CapturedRect = { rect: Rect; matrix: Matrix };
type Input = { name: string; kind: Kind; heads: Heads; zoom: number; scale: number; x: number; y: number; angle: number; fontSize: number; scroll?: [number, number] };
const environment = renderEnvironment();
const kinds = ["straight", "curved", "elbow"] as const;

function fixture(input: Input) {
  const points = input.kind === "straight" ? [[0, 0], [301, 0]]
    : input.kind === "curved" ? [[0, 0], [141, 121], [301, 21]] : [[0, 0], [121, 0], [121, 121], [301, 121]];
  const skeleton: ExcalidrawElementSkeleton = {
    id: `${input.name}-body`, type: "arrow", x: input.x, y: input.y, width: 301,
    height: input.kind === "straight" ? 0 : 121, angle: toBrandedType<NonDeletedExcalidrawElement["angle"]>(input.angle),
    points: points.map(([x, y]) => pointFrom<LocalPoint>(x, y)), roughness: 0, strokeWidth: 2, strokeColor: "#000000",
    startArrowhead: input.heads === "start-only" || input.heads === "both" ? "arrow" : null,
    endArrowhead: input.heads === "end-only" || input.heads === "both" ? "arrow" : null,
    ...(input.kind === "curved" ? { roundness: { type: 2 } } : {}), ...(input.kind === "elbow" ? { elbowed: true } : {}),
    customData: { projection: { retained: true, kind: input.kind } },
    label: { text: "HHHHHHHH", strokeColor: "#000000", fontFamily: 5, fontSize: input.fontSize },
  };
  const elements = syncInvalidIndices(structuredClone(convertToExcalidrawElements([skeleton], { regenerateIds: false })));
  const scene = new Scene(elements, { skipValidation: true }), map = scene.getNonDeletedElementsMap();
  // Conversion adjusts endpoints after label layout without invalidating its object caches.
  // Redraw a fresh completed graph so imported fixtures start with source-owned geometry.
  for (const element of map.values()) {
    if (isTextElement(element) && element.containerId) {
      redrawTextBoundingBox(element, map.get(element.containerId) ?? null, scene, environment);
    }
  }
  return elements.map(element => ({
    ...element, vendorProjection: { retained: true, role: isTextElement(element) ? "label" : "body" },
  }));
}

/** Observe source cached clipping independently of the native vector clip adapter. */
function sourceHole(elements: readonly NonDeletedExcalidrawElement[], input: { zoom: number; scale: number; scroll: readonly [number, number] }, ignoreZoom: boolean) {
  const canvas = createNativeCanvas(Math.ceil(400 * input.scale), Math.ceil(300 * input.scale)), context = canvas.getContext("2d");
  const beginPath = context.beginPath, rect = context.rect, clip = context.clip;
  let rects: CapturedRect[] = [];
  const clips: CapturedRect[][] = [];
  Object.defineProperty(context, "beginPath", { value: () => { rects = []; return beginPath.call(context); } });
  Object.defineProperty(context, "rect", { value: (x: number, y: number, width: number, height: number) => {
    const { a, b, c, d, e, f } = context.getTransform();
    rects.push({ rect: [x, y, width, height], matrix: { a, b, c, d, e, f } });
    return rect.call(context, x, y, width, height);
  } });
  Object.defineProperty(context, "clip", { value: (...args: unknown[]) => {
    if (args.length !== 1 || args[0] !== "evenodd" || rects.length !== 2 || clips.length) throw new Error("The source cached arrow-hole clip contract changed");
    clips.push(structuredClone(rects));
    return Reflect.apply(clip, context, args);
  } });
  const map = new Map(syncInvalidIndices(elements).map(element => [element.id, element])), target = canvas as unknown as HTMLCanvasElement;
  const appState = {
    ...getDefaultAppState(), width: 400, height: 300, offsetLeft: 0, offsetTop: 0,
    zoom: { value: toBrandedType<AppState["zoom"]["value"]>(input.zoom) }, scrollX: input.scroll[0], scrollY: input.scroll[1],
    viewBackgroundColor: "transparent", shouldCacheIgnoreZoom: ignoreZoom,
  };
  renderStaticScene({
    canvas: target, rc: rough.canvas(target), elementsMap: toBrandedType<RenderableElementsMap>(map),
    allElementsMap: toBrandedType<NonDeletedSceneElementsMap>(map), visibleElements: elements, scale: input.scale, appState,
    renderConfig: { scale: input.scale, canvasBackgroundColor: "transparent", renderEnvironment: environment,
      imageCache: new Map(), renderGrid: false, isExporting: false, renderLinks: false,
      embedsValidationStatus: new Map(), elementsPendingErasure: new Set(), pendingFlowchartNodes: null, theme: appState.theme },
  });
  const hole = clips[0]?.[1];
  if (!hole || clips.length !== 1) throw new Error("The source did not emit exactly one cached arrow-label hole");
  const { matrix, rect: [x, y, width, height] } = hole, devicePixels = input.scale * input.zoom;
  if (matrix.b !== 0 || matrix.c !== 0 || matrix.a <= 0 || matrix.d <= 0) throw new Error("Source cached arrow hole is no longer axis-aligned in scene space");
  const world: Rect = [
    (matrix.a * x + matrix.e) / devicePixels - input.scroll[0],
    (matrix.d * y + matrix.f) / devicePixels - input.scroll[1],
    matrix.a * width / devicePixels, matrix.d * height / devicePixels,
  ];
  if (!world.every(Number.isFinite) || world[2] <= 0 || world[3] <= 0) throw new Error("Invalid source cached arrow-label hole");
  return world;
}

export function sourceArrowProjectionCases() {
  const inputs: Input[] = kinds.flatMap(kind => [
    ...[0.25, 1, 4].flatMap(zoom => [1, 1.25, 1.5, 2].map(scale => ({
      name: `arrow-${kind}-zoom-${zoom}-dpr-${scale}`, kind, heads: "end-only" as const, zoom, scale, x: 100.2, y: -100.2, angle: 0, fontSize: 23,
    }))),
    ...(["none", "start-only", "both"] as const).map(heads => ({ name: `arrow-${kind}-heads-${heads}`, kind, heads, zoom: 1, scale: 1.5, x: 101.2, y: 103.2, angle: 0, fontSize: 23 })),
    ...(["positive", "negative"] as const).map(sign => ({ name: `arrow-${kind}-${sign}-half-tie`, kind, heads: "none" as const, zoom: 1, scale: 1.5, x: sign === "positive" ? 101 : -101, y: sign === "positive" ? 103 : -103, angle: 0, fontSize: 23 })),
    { name: `arrow-${kind}-quarter-turn`, kind, heads: "end-only" as const, zoom: 0.25, scale: 1.5, x: 101, y: 103, angle: Math.PI / 2, fontSize: 23 },
    { name: `arrow-gpu-${kind}`, kind, heads: "end-only" as const, zoom: 1, scale: 1.5, x: 401, y: 301, angle: 0, fontSize: 20, scroll: [0, 0] },
  ]);
  return inputs.flatMap(input => {
    const elements = fixture(input), original = JSON.stringify(elements), body = elements.find(isArrowElement)!, label = elements.find(isTextElement)!;
    const projections = elements.map(element => sourceProjectionCase({ ...input, name: `${input.name}-${isTextElement(element) ? "label" : "body"}` }, element, input.scroll, elements));
    const placement = projections[0]!;
    const hole = sourceHole(elements, placement, false), unroundedHole = sourceHole(elements, placement, true);
    if (hole.some((value, axis) => Math.abs(value - unroundedHole[axis]!) > 1e-10)) throw new Error("The source arrow hole moved with its snapped bitmap");
    if (JSON.stringify(elements) !== original) throw new Error("Source projection mutated the canonical arrow graph");
    return projections.map(projection => ({ ...projection, kind: input.kind, heads: input.heads, bodyId: body.id, labelId: label.id,
      hole: isArrowElement(projection.element) ? hole : null }));
  });
}

if (import.meta.main) {
  console.log(JSON.stringify(sourceArrowProjectionCases()));
  process.exit(0);
}
