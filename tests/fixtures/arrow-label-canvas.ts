import rough from "roughjs/bin/rough";
import { z } from "zod";
import { toBrandedType } from "@excalidraw/common";
import { renderStaticScene } from "@excalidraw/excalidraw/renderer/staticScene";
import { snapScrollToDevicePixels } from "@excalidraw/excalidraw/renderer/helpers";
import type { RenderableElementsMap } from "@excalidraw/excalidraw/scene/types";
import type { OrderedExcalidrawElement } from "@excalidraw/element/types";
import {
  createNativeCanvas, getDefaultAppState, isNonDeletedElement, renderEnvironment,
  type AppState, type NonDeletedSceneElementsMap,
} from "../../engine/upstream";

const finite = z.number().finite();
// The graph comes unchanged from the private engine's get_scene response.
const input = z.object({
  elements: z.array(z.custom<OrderedExcalidrawElement>()), appState: z.custom<Partial<AppState>>(),
  width: finite.positive(), height: finite.positive(), left: finite, top: finite,
  imageWidth: finite.int().positive(), imageHeight: finite.int().positive(),
  scale: finite.positive(), zoom: finite.positive(), scrollX: finite, scrollY: finite,
  theme: z.enum(["light", "dark"]),
}).parse(JSON.parse(process.argv[2] ?? "{}"));
const original = JSON.stringify(input.elements);
const canvas = createNativeCanvas(Math.round(input.width * input.scale), Math.round(input.height * input.scale));
const target = canvas as unknown as HTMLCanvasElement;
const elements = input.elements.filter(isNonDeletedElement);
const map = new Map(elements.map(element => [element.id, element]));
const appState = snapScrollToDevicePixels({
  ...getDefaultAppState(), ...input.appState, width: input.width, height: input.height,
  offsetLeft: input.left, offsetTop: input.top, scrollX: input.scrollX, scrollY: input.scrollY,
  zoom: { value: toBrandedType<AppState["zoom"]["value"]>(input.zoom) },
  theme: input.theme, viewBackgroundColor: "transparent", shouldCacheIgnoreZoom: false,
}, input.scale);
renderStaticScene({
  canvas: target, rc: rough.canvas(target), scale: input.scale,
  elementsMap: toBrandedType<RenderableElementsMap>(map),
  allElementsMap: toBrandedType<NonDeletedSceneElementsMap>(map), visibleElements: elements,
  appState,
  renderConfig: {
    canvasBackgroundColor: "transparent", scale: input.scale, renderEnvironment: renderEnvironment(),
    imageCache: new Map(), renderGrid: false, isExporting: false, renderLinks: false,
    embedsValidationStatus: new Map(), elementsPendingErasure: new Set(), pendingFlowchartNodes: null,
    theme: input.theme,
  },
});
if (JSON.stringify(input.elements) !== original) throw new Error("Source canvas rendering mutated the canonical arrow graph");
const image = createNativeCanvas(input.imageWidth, input.imageHeight);
image.getContext("2d").drawImage(canvas, input.left * input.scale, input.top * input.scale);
process.stdout.write(image.toBuffer("image/png"));
