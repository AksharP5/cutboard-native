import rough from "roughjs/bin/rough";
import { z } from "zod";
import { toBrandedType } from "@excalidraw/common";
import { renderStaticScene } from "@excalidraw/excalidraw/renderer/staticScene";
import type { RenderableElementsMap } from "@excalidraw/excalidraw/scene/types";
import { createNativeCanvas, getDefaultAppState, type AppState, type NonDeletedSceneElementsMap } from "../../engine/upstream";

const finite = z.number().finite();
const input = z.object({ width: finite.positive(), height: finite.positive(), scale: finite.positive(), zoom: finite.positive(),
  scrollX: finite, scrollY: finite, theme: z.enum(["light", "dark"]), gridSize: finite.positive() }).parse(JSON.parse(process.argv[2] ?? "{}"));
const canvas = createNativeCanvas(Math.trunc(input.width * input.scale), Math.trunc(input.height * input.scale));
const target = canvas as unknown as HTMLCanvasElement;
renderStaticScene({
  canvas: target, rc: rough.canvas(target), scale: input.scale,
  elementsMap: toBrandedType<RenderableElementsMap>(new Map()),
  allElementsMap: toBrandedType<NonDeletedSceneElementsMap>(new Map()), visibleElements: [],
  appState: { ...getDefaultAppState(), width: input.width, height: input.height, offsetLeft: 0, offsetTop: 0,
    scrollX: input.scrollX, scrollY: input.scrollY, theme: input.theme,
    zoom: { value: toBrandedType<AppState["zoom"]["value"]>(input.zoom) },
    gridSize: toBrandedType<AppState["gridSize"]>(input.gridSize) },
  renderConfig: { canvasBackgroundColor: "#ffffff", scale: input.scale, imageCache: new Map(), renderGrid: true,
    isExporting: false, embedsValidationStatus: new Map(), elementsPendingErasure: new Set(), pendingFlowchartNodes: null, theme: input.theme },
});
process.stdout.write(canvas.toBuffer("image/png"));
