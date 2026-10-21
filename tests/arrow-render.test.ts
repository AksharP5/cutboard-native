import { expect, test } from "bun:test";
import { loadImage } from "@napi-rs/canvas";
import rough from "roughjs/bin/rough";
import { toBrandedType } from "@excalidraw/common";
import { bootstrapCanvas } from "@excalidraw/excalidraw/renderer/helpers";
import type { RenderableElementsMap } from "@excalidraw/excalidraw/scene/types";
import { renderArrowWithoutHole } from "../engine/arrow-clip";
import { renderEditingLayer, renderEditingTextLayer, renderLayers, type RenderLayer } from "../engine/render";
import {
  convertToExcalidrawElements, createNativeCanvas, createVectorCanvas, getDefaultAppState, getNonDeletedElements,
  elementWithCanvasCache, getElementAbsoluteCoords, isArrowElement, isTextElement, pointFrom,
  redrawTextBoundingBox, renderElement, renderEnvironment, Scene, syncInvalidIndices,
  type AppState, type ExcalidrawElement, type LocalPoint, type NonDeletedSceneElementsMap,
} from "../engine/upstream";

const width = 800, height = 600;
function scene(kind: "straight" | "curved" | "elbow" = "straight") {
  const points = kind === "straight" ? [[0, 0], [301, 0]]
    : kind === "curved" ? [[0, 0], [141, 121], [301, 21]] : [[0, 0], [121, 0], [121, 121], [301, 121]];
  const elements = syncInvalidIndices(convertToExcalidrawElements([{
    id: `arrow-${kind}`, type: "arrow", x: 221.2, y: 203.2, width: 301, height: kind === "straight" ? 0 : 121,
    points: points.map(([x, y]) => pointFrom<LocalPoint>(x, y)), roughness: 0, strokeWidth: 2, endArrowhead: "arrow",
    ...(kind === "curved" ? { roundness: { type: 2 } } : {}), ...(kind === "elbow" ? { elbowed: true } : {}),
    customData: { retained: { opaque: true } }, label: { text: "HHHH\nLabel", fontFamily: 5, fontSize: 23 },
  }], { regenerateIds: false }));
  return { elements, body: elements.find(isArrowElement)!, label: elements.find(isTextElement)! };
}
function state(patch: Partial<AppState> = {}): AppState {
  return { ...getDefaultAppState(), width, height, offsetLeft: 0, offsetTop: 0,
    scrollX: 0, scrollY: 0, viewBackgroundColor: "transparent", ...patch };
}
async function raster(layer: RenderLayer, clip = true) {
  const canvas = createNativeCanvas(width, height), context = canvas.getContext("2d");
  if (clip && layer.fixedHole) {
    context.beginPath(); context.rect(0, 0, width, height); context.rect(...layer.fixedHole); context.clip("evenodd");
  }
  context.drawImage(await loadImage(Buffer.from(layer.svg)), layer.x, layer.y);
  return context.getImageData(0, 0, width, height).data;
}
function inkInside(pixels: Uint8ClampedArray, hole: NonNullable<RenderLayer["fixedHole"]>) {
  let ink = 0;
  for (let y = Math.max(0, Math.ceil(hole[1] + 1)); y < Math.min(height, hole[1] + hole[3] - 1); y++) {
    for (let x = Math.max(0, Math.ceil(hole[0] + 1)); x < Math.min(width, hole[0] + hole[2] - 1); x++) {
      if (pixels[(y * width + x) * 4 + 3]! > 0) ink++;
    }
  }
  return ink;
}
function maximumAlpha(pixels: Uint8ClampedArray) {
  let maximum = 0;
  for (let index = 3; index < pixels.length; index += 4) maximum = Math.max(maximum, pixels[index]!);
  return maximum;
}
type Matrix = [number, number, number, number, number, number];
function matrix(context: CanvasRenderingContext2D): Matrix {
  const { a, b, c, d, e, f } = context.getTransform();
  return [a, b, c, d, e, f];
}
async function captureStrokes<T>(draw: () => T | Promise<T>) {
  const prototype = Object.getPrototypeOf(createVectorCanvas().getContext("2d"));
  const descriptor = Object.getOwnPropertyDescriptor(prototype, "stroke")!;
  const strokes: Matrix[] = [];
  Object.defineProperty(prototype, "stroke", { ...descriptor, value(this: CanvasRenderingContext2D, ...args: unknown[]) {
    strokes.push(matrix(this));
    return Reflect.apply(descriptor.value, this, args);
  } });
  try { return { result: await draw(), strokes }; }
  finally { Object.defineProperty(prototype, "stroke", descriptor); }
}
function sourceMaximumAlpha(elements: readonly ExcalidrawElement[], id: string, appState: AppState, pending: Set<string>) {
  const canvas = createNativeCanvas(width, height), target = canvas as unknown as HTMLCanvasElement;
  const map = new Map(syncInvalidIndices(getNonDeletedElements(elements)).map(element => [element.id, element]));
  renderElement(map.get(id)!, toBrandedType<RenderableElementsMap>(map), toBrandedType<NonDeletedSceneElementsMap>(map),
    rough.canvas(target), target.getContext("2d")!, {
      canvasBackgroundColor: "transparent", scale: 1, renderEnvironment: renderEnvironment(), imageCache: new Map(),
      renderGrid: false, isExporting: true, renderLinks: false, embedsValidationStatus: new Map(),
      elementsPendingErasure: pending, pendingFlowchartNodes: null, theme: appState.theme,
    }, appState);
  return maximumAlpha(canvas.getContext("2d").getImageData(0, 0, width, height).data);
}

test("source arrow vectors remain uncut while the separately captured fixed hole clears only body ink", async () => {
  for (const kind of ["straight", "curved", "elbow"] as const) {
    const { elements, body, label } = scene(kind), before = structuredClone(elements);
    const layers = await renderLayers(elements, state(), {});
    expect(layers.map(layer => layer.id)).toEqual([body.id, label.id]);
    const [arrow, glyphs] = layers;
    expect(arrow!.fixedHole).toHaveLength(4);
    expect(arrow!.svg).not.toContain("clipPath");
    expect(arrow!.svg).not.toContain("<image");
    expect(glyphs!.fixedHole).toBeUndefined();
    expect(inkInside(await raster(arrow!, false), arrow!.fixedHole!)).toBeGreaterThan(5);
    expect(inkInside(await raster(arrow!), arrow!.fixedHole!)).toBe(0);
    expect(inkInside(await raster(glyphs!), arrow!.fixedHole!)).toBeGreaterThan(5);
    expect(elements).toEqual(before);
  }
});

test("moved curved labels preserve the actual cached source body origin and fixed hole across quarter turns", async () => {
  for (const angle of [0, Math.PI / 2]) {
    const elements = syncInvalidIndices(structuredClone(convertToExcalidrawElements([{
      id: `moved-curved-${angle}`, type: "arrow", x: 220, y: 250, roughness: 0, strokeWidth: 2,
      points: [[0, 0], [210, -90], [418, 213.86046511627904]].map(([x, y]) => pointFrom<LocalPoint>(x, y)),
      roundness: { type: 2 }, angle: toBrandedType<ExcalidrawElement["angle"]>(angle),
      label: { text: "Move this label", fontFamily: 5, fontSize: 20 },
    }], { regenerateIds: false })));
    const scene = new Scene(elements, { skipValidation: true }), map = scene.getNonDeletedElementsMap();
    const body = elements.find(isArrowElement)!, label = elements.find(isTextElement)!;
    scene.mutateElement(label, { labelPosition: 0.8 });
    redrawTextBoundingBox(label, body, scene, renderEnvironment());
    const before = structuredClone(elements), [, y1, , y2] = getElementAbsoluteCoords(body, map);
    expect(Math.abs(body.height - (y2 - y1))).toBeGreaterThan(5);
    const appState = state({ shouldCacheIgnoreZoom: true });
    const canvas = createNativeCanvas(width, height), target = canvas as unknown as HTMLCanvasElement;
    const context = target.getContext("2d")!, drawImage = context.drawImage, rect = context.rect;
    const blits: { matrix: Matrix; draw: [number, number, number, number] }[] = [], holes: [number, number, number, number][] = [];
    Object.defineProperty(context, "drawImage", { value: (...args: unknown[]) => {
      const [image, x, y, w, h] = args;
      if (image === elementWithCanvasCache.get(body)?.canvas) {
        if (args.length !== 5 || typeof x !== "number" || typeof y !== "number" || typeof w !== "number" || typeof h !== "number") {
          throw new Error("The actual cached source bitmap blit contract changed");
        }
        blits.push({ matrix: matrix(context), draw: [x, y, w, h] });
      }
      return Reflect.apply(drawImage, context, args);
    } });
    Object.defineProperty(context, "rect", { value: (x: number, y: number, w: number, h: number) => {
      const [a, b, c, d, e, f] = matrix(context);
      if (!b && !c) holes.push([a * x + e, d * y + f, a * w, d * h]);
      return rect.call(context, x, y, w, h);
    } });
    const cached = await captureStrokes(() => renderElement(body, toBrandedType<RenderableElementsMap>(map), map,
      rough.canvas(target), context, {
        canvasBackgroundColor: "transparent", scale: 1, renderEnvironment: renderEnvironment(), imageCache: new Map(),
        renderGrid: false, isExporting: false, renderLinks: false, embedsValidationStatus: new Map(),
        elementsPendingErasure: new Set(), pendingFlowchartNodes: null, theme: appState.theme,
      }, appState));
    const bitmap = elementWithCanvasCache.get(body)!.canvas!;
    const projected = await captureStrokes(() => renderLayers(elements, appState, {}));
    const [layer, glyphs] = projected.result;
    expect(layer!.id).toBe(body.id); expect(glyphs!.id).toBe(label.id);
    expect(blits).toHaveLength(1); expect(holes).toHaveLength(2);
    expect(cached.strokes.length).toBeGreaterThan(0);
    expect(projected.strokes).toHaveLength(cached.strokes.length);
    const blit = blits[0]!;
    const reference = createNativeCanvas().getContext("2d");
    for (const [index, stroke] of cached.strokes.entries()) {
      reference.setTransform(...blit.matrix);
      reference.translate(blit.draw[0]!, blit.draw[1]!);
      reference.scale(blit.draw[2]! / bitmap.width, blit.draw[3]! / bitmap.height);
      reference.transform(...stroke);
      const expected = matrix(reference as unknown as CanvasRenderingContext2D);
      reference.setTransform(1, 0, 0, 1, layer!.x, layer!.y);
      reference.transform(...projected.strokes[index]!);
      for (const [axis, value] of matrix(reference as unknown as CanvasRenderingContext2D).entries()) {
        expect(value).toBeCloseTo(expected[axis]!, 3);
      }
    }
    for (const [axis, value] of layer!.fixedHole!.entries()) expect(value).toBeCloseTo(holes[1]![axis]!, 3);
    expect(glyphs!.fixedHole).toBeUndefined();
    expect(layer!.svg).not.toContain("clipPath");
    expect(elements).toEqual(before);
  }
});

test("editing bound arrows retains the same raw body, fixed hole and source projection without showing canonical glyphs", async () => {
  for (const kind of ["straight", "curved", "elbow"] as const) {
    const { elements, body, label } = scene(kind), before = structuredClone(elements);
    const normal = await renderLayers(elements, state(), {}), editing = await renderEditingLayer(elements, state(), {}, label.id);
    expect(editing?.id).toBe(body.id);
    expect(editing!.svg).toBe(normal[0]!.svg);
    expect(editing!.fixedHole).toEqual(normal[0]!.fixedHole);
    expect(editing!.pixelSnap).toEqual(normal[0]!.pixelSnap);
    expect(editing!.version).not.toBe(normal[0]!.version);
    expect(inkInside(await raster(editing!), editing!.fixedHole!)).toBe(0);
    expect(await renderEditingLayer(elements, state(), {}, label.id)).toBe(editing);
    const again = await renderLayers(elements, state(), {});
    for (const [index, layer] of again.entries()) expect(layer).toBe(normal[index]);
    const overlay = await renderEditingTextLayer(elements, state(), {}, label.id);
    expect(overlay?.fixedHole).toBeUndefined(); expect(overlay?.pixelSnap).toBeUndefined();
    expect(maximumAlpha(await raster(overlay!))).toBeGreaterThan(200);
    expect(elements).toEqual(before);
  }
});

test("split arrow alpha and versions follow source frames, label opacity and erasure independently", async () => {
  const { elements, body, label } = scene("curved");
  const [frame] = convertToExcalidrawElements([{ id: "arrow-frame", type: "frame", x: 80, y: 80, width: 600, height: 400, children: [], opacity: 50 }], { regenerateIds: false });
  const drawing = syncInvalidIndices([...elements.map(element => ({ ...element, frameId: frame!.id, opacity: element.id === body.id ? 60 : 80 })), frame!]);
  const appState = state({ frameRendering: { ...getDefaultAppState().frameRendering, clip: false } }), before = structuredClone(drawing);
  const initial = await renderLayers(drawing, appState, {});
  for (const pending of [new Set<string>(), new Set([body.id]), new Set([label.id]), new Set([frame!.id])]) {
    const layers = await renderLayers(drawing, appState, {}, { elementsPendingErasure: pending });
    for (const id of [body.id, label.id]) {
      const layer = layers.find(layer => layer.id === id)!;
      expect(Math.abs(maximumAlpha(await raster(layer)) - sourceMaximumAlpha(drawing, id, appState, pending))).toBeLessThanOrEqual(1);
      if (pending.size) expect(layer.version).not.toBe(initial.find(layer => layer.id === id)!.version);
    }
  }
  for (const id of [body.id, label.id, frame!.id]) {
    const changed = drawing.map(element => element.id === id ? { ...element, opacity: 0 } : element);
    const layers = await renderLayers(changed, appState, {});
    for (const passId of [body.id, label.id]) expect(layers.find(layer => layer.id === passId)!.version).not.toBe(initial.find(layer => layer.id === passId)!.version);
    expect(maximumAlpha(await raster(layers.find(layer => layer.id === (id === frame!.id ? body.id : id))!))).toBe(0);
  }
  expect(drawing).toEqual(before);
});

test("unrecognized source clipping or bounds cannot publish an uncut arrow body", async () => {
  const { elements, body, label } = scene();
  const oversized = elements.map(element => element.id === label.id ? { ...element, width: 2000, height: 2000 } : element);
  const before = structuredClone(oversized), layers = await renderLayers(oversized, state(), {});
  expect(layers.map(layer => layer.id)).toEqual([body.id]);
  expect(layers[0]!.fixedHole).toBeUndefined(); expect(layers[0]!.pixelSnap).toBeUndefined();
  expect(layers[0]!.svg).toContain("clipPath");
  expect(oversized).toEqual(before);
});

test("arrow clip capture restores its Canvas methods and refuses changed source clip protocols", () => {
  function context() {
    const canvas = createVectorCanvas(120, 130);
    return bootstrapCanvas({ canvas: canvas as unknown as HTMLCanvasElement, scale: 1,
      normalizedWidth: 120, normalizedHeight: 130, viewBackgroundColor: "transparent", isExporting: true });
  }
  const viewport = { x: 100, y: 200, width: 120, height: 130 };
  const expected = (canvas: CanvasRenderingContext2D) => {
    canvas.translate(20, 30); canvas.beginPath(); canvas.rect(-100, -100, 400, 400); canvas.rect(5, 6, 20, 30); canvas.clip("evenodd");
  };
  const valid = context(), methods = [valid.beginPath, valid.rect, valid.clip, valid.fill, valid.stroke, valid.fillText];
  expect(renderArrowWithoutHole(valid, viewport, () => { expected(valid); valid.strokeRect(0, 0, 100, 100); })).toEqual([125, 236, 20, 30]);
  expect([valid.beginPath, valid.rect, valid.clip, valid.fill, valid.stroke, valid.fillText]).toEqual(methods);
  const variants = [
    (canvas: CanvasRenderingContext2D) => { canvas.fillRect(0, 0, 1, 1); expected(canvas); },
    (canvas: CanvasRenderingContext2D) => { canvas.rotate(0.2); expected(canvas); },
    (canvas: CanvasRenderingContext2D) => { expected(canvas); canvas.clip(); },
    (canvas: CanvasRenderingContext2D) => { canvas.beginPath(); canvas.rect(-100, -100, 400, 400); canvas.rect(5, 6, 20, 30); canvas.moveTo(0, 0); canvas.clip("evenodd"); },
    (canvas: CanvasRenderingContext2D) => { canvas.beginPath(); canvas.rect(-100, -100, 400, 400); canvas.rect(5, 6, 20, 30); canvas.clip(); },
    (canvas: CanvasRenderingContext2D) => { canvas.beginPath(); canvas.rect(-100, -100, 400, 400); canvas.rect(500, 6, 20, 30); canvas.clip("evenodd"); },
    (canvas: CanvasRenderingContext2D) => { canvas.beginPath(); canvas.rect(0, 0, 100, 100); canvas.rect(5, 6, 20, 30); canvas.clip("evenodd"); },
    (canvas: CanvasRenderingContext2D) => { canvas.beginPath(); canvas.rect(-100, -100, 400, 400); canvas.translate(1, 0); canvas.rect(5, 6, 20, 30); canvas.clip("evenodd"); },
    () => {},
  ];
  for (const paint of variants) {
    const canvas = context(), original = canvas.clip;
    expect(renderArrowWithoutHole(canvas, viewport, () => paint(canvas))).toBeNull();
    expect(canvas.clip).toBe(original);
  }
  const canvas = context(), original = canvas.clip, failure = new Error("Actual source drawing failure");
  expect(() => renderArrowWithoutHole(canvas, viewport, () => { expected(canvas); throw failure; })).toThrow(failure);
  expect(canvas.clip).toBe(original);

  const body = { angle: Math.PI / 2, localCorrection: [3, -4] as [number, number] };
  const names = ["beginPath", "rect", "clip", "rotate", "translate", "scale", "transform", "setTransform", "resetTransform", "save", "restore", "strokeRect"] as const;
  const corrected = context(), originals = names.map(name => corrected[name]);
  expect(renderArrowWithoutHole(corrected, viewport, () => {
    expected(corrected); corrected.rotate(body.angle); corrected.translate(-7, -9); corrected.strokeRect(0, 0, 10, 10);
  }, body)).toEqual([125, 236, 20, 30]);
  const reference = context();
  reference.translate(20, 30); reference.rotate(body.angle); reference.translate(...body.localCorrection); reference.translate(-7, -9);
  expect(matrix(corrected)).toEqual(matrix(reference));
  expect(names.map(name => corrected[name])).toEqual(originals);
  const unsupportedBody = [
    (canvas: CanvasRenderingContext2D) => { canvas.translate(-7, -9); canvas.strokeRect(0, 0, 10, 10); },
    (canvas: CanvasRenderingContext2D) => { canvas.rotate(0); canvas.translate(-7, -9); canvas.strokeRect(0, 0, 10, 10); },
    (canvas: CanvasRenderingContext2D) => { canvas.rotate(body.angle); canvas.rotate(body.angle); canvas.translate(-7, -9); canvas.strokeRect(0, 0, 10, 10); },
    (canvas: CanvasRenderingContext2D) => { canvas.rotate(body.angle); canvas.strokeRect(0, 0, 10, 10); },
    (canvas: CanvasRenderingContext2D) => { canvas.save(); canvas.rotate(body.angle); canvas.translate(-7, -9); canvas.strokeRect(0, 0, 10, 10); canvas.restore(); },
    (canvas: CanvasRenderingContext2D) => { canvas.rotate(body.angle); canvas.scale(1, 1); canvas.translate(-7, -9); canvas.strokeRect(0, 0, 10, 10); },
    (canvas: CanvasRenderingContext2D) => { canvas.rotate(body.angle); canvas.translate(-7, -9); canvas.strokeRect(0, 0, 10, 10); canvas.rotate(body.angle); },
    (canvas: CanvasRenderingContext2D) => { canvas.rotate(body.angle); },
  ];
  for (const paint of unsupportedBody) {
    const canvas = context(), originals = names.map(name => canvas[name]);
    expect(renderArrowWithoutHole(canvas, viewport, () => { expected(canvas); paint(canvas); }, body)).toBeNull();
    expect(names.map(name => canvas[name])).toEqual(originals);
  }
  const failed = context(), beforeFailure = names.map(name => failed[name]);
  expect(() => renderArrowWithoutHole(failed, viewport, () => { expected(failed); failed.rotate(body.angle); throw failure; }, body)).toThrow(failure);
  expect(names.map(name => failed[name])).toEqual(beforeFailure);
});
