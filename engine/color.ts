import rough from "roughjs/bin/rough";
import {
  arrayToMap, colorToHex, DEFAULT_CANVAS_BACKGROUND_PICKS,
  DEFAULT_ELEMENT_BACKGROUND_PICKS, DEFAULT_ELEMENT_STROKE_COLOR_PALETTE,
  DEFAULT_ELEMENT_STROKE_PICKS, normalizeInputColor, removeDarkModeFilter, rgbToHex, toBrandedType,
} from "@excalidraw/common";
import { renderStaticScene } from "@excalidraw/excalidraw/renderer/staticScene";
import type { RenderableElementsMap } from "@excalidraw/excalidraw/scene/types";
import {
  createNativeCanvas, getDefaultAppState, getInitializedImageElements,
  getNonDeletedElements, renderEnvironment, syncInvalidIndices, updateImageCache,
  type AppState, type BinaryFiles, type ExcalidrawElement, type NonDeletedSceneElementsMap,
} from "./upstream";

export function sourceColorPalette() {
  return {
    groups: Object.entries(DEFAULT_ELEMENT_STROKE_COLOR_PALETTE).map(([name, colors]) => ({
      name, colors: typeof colors === "string" ? [colors] : [...colors],
    })),
    strokePicks: [...DEFAULT_ELEMENT_STROKE_PICKS],
    backgroundPicks: [...DEFAULT_ELEMENT_BACKGROUND_PICKS],
    canvasPicks: [...DEFAULT_CANVAS_BACKGROUND_PICKS],
  };
}

export function normalizePickerColor(value: string): string | null {
  const normalized = normalizeInputColor(value.toLowerCase().trim());
  return normalized ? colorToHex(normalized) : null;
}

/** Sample the scene compositor, excluding selection, grid and other editor chrome. */
export async function sampleDocumentColor(
  elements: readonly ExcalidrawElement[], appState: Partial<AppState>, files: BinaryFiles,
  position: { x: number; y: number },
) {
  const live = getNonDeletedElements(elements);
  const map = arrayToMap(live);
  const environment = renderEnvironment();
  const { imageCache, erroredFiles } = await updateImageCache({
    imageCache: new Map(), fileIds: getInitializedImageElements(live).map(element => element.fileId),
    files, createImage: environment.createImage,
  });
  if (erroredFiles.size) throw new Error(`Cannot decode image files: ${[...erroredFiles.keys()].join(", ")}`);
  const canvas = createNativeCanvas(1, 1);
  const target = canvas as unknown as HTMLCanvasElement;
  const state = { ...getDefaultAppState(), ...appState };
  renderStaticScene({
    canvas: target, rc: rough.canvas(target), scale: 1,
    elementsMap: toBrandedType<RenderableElementsMap>(map),
    allElementsMap: toBrandedType<NonDeletedSceneElementsMap>(arrayToMap(syncInvalidIndices(live))),
    visibleElements: live,
    appState: {
      ...state, width: 1, height: 1, offsetLeft: 0, offsetTop: 0,
      scrollX: -Math.floor(position.x), scrollY: -Math.floor(position.y),
      zoom: { value: 1 as AppState["zoom"]["value"] }, shouldCacheIgnoreZoom: false,
    },
    renderConfig: {
      canvasBackgroundColor: state.viewBackgroundColor, scale: 1, renderEnvironment: environment,
      imageCache, renderGrid: false, isExporting: true, embedsValidationStatus: new Map(),
      elementsPendingErasure: new Set(), pendingFlowchartNodes: null, theme: state.theme,
    },
  });
  const pixel = canvas.getContext("2d").getImageData(0, 0, 1, 1).data;
  const rgba = [pixel[0]!, pixel[1]!, pixel[2]!, pixel[3]!] as const;
  const displayColor = rgbToHex(rgba[0], rgba[1], rgba[2], rgba[3] / 255);
  return { color: state.theme === "dark" ? removeDarkModeFilter(displayColor) : displayColor, displayColor, rgba };
}
