import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createCanvas, GlobalFonts, Image, Path2D, SvgExportFlag } from "@napi-rs/canvas";
import { setCustomTextMetricsProvider } from "@excalidraw/element";
import type { RenderEnvironment } from "@excalidraw/element/renderEnvironment";
import type { FontString } from "@excalidraw/element/types";
import type { SvgCanvas, Canvas, SKRSContext2D } from "@napi-rs/canvas";

export * from "@excalidraw/element";
export type {
  ExcalidrawElement, ExcalidrawArrowElement, ExcalidrawImageElement, ExcalidrawTextElement,
  ExcalidrawLinearElement, ExcalidrawFreeDrawElement, ExcalidrawFrameElement,
  ExcalidrawGenericElement, ExcalidrawTextContainer, NonDeletedExcalidrawElement,
  NonDeletedSceneElementsMap, ElementsMap, FileId, FontString,
} from "@excalidraw/element/types";
export type { ElementUpdate } from "@excalidraw/element/mutateElement";
export type { ExcalidrawElementSkeleton } from "@excalidraw/element/transform";
export type { AppState, BinaryFiles, LibraryItem } from "@excalidraw/excalidraw/types";
export { getDefaultAppState, cleanAppStateForExport } from "@excalidraw/excalidraw/appState";
export { restoreElements, restoreAppState, restoreLibraryItems } from "@excalidraw/excalidraw/data/restore";
export { pointFrom } from "@excalidraw/math";
export type { LocalPoint, GlobalPoint, Radians } from "@excalidraw/math";

const fontRoot = fileURLToPath(new URL("../upstream/excalidraw/packages/excalidraw/fonts/", import.meta.url));
const families = {
  Excalifont: "Excalifont",
  Virgil: "Virgil",
  Nunito: "Nunito",
  Lilita: "Lilita One",
  ComicShanns: "Comic Shanns",
  Cascadia: "Cascadia",
  Liberation: "Liberation Sans",
  Xiaolai: "Xiaolai",
  Emoji: "Segoe UI Emoji",
  Assistant: "Assistant",
};
const fontAliases = new Map<string, string[]>();

for (const [directory, family] of Object.entries(families)) {
  const aliases: string[] = [];
  for (const filename of readdirSync(join(fontRoot, directory)).filter((name) => name.endsWith(".woff2") && (directory !== "Assistant" || name === "Assistant-Regular.woff2")).sort()) {
    // Split fonts must remain separate families. Registering each subset under
    // one name makes Skia select a subset that may lack the requested glyphs.
    const alias = `CutboardFont${fontAliases.size}_${aliases.length}`;
    if (!GlobalFonts.registerFromPath(join(fontRoot, directory, filename), alias)) {
      throw new Error(`Cannot load upstream font ${directory}/${filename}`);
    }
    aliases.push(alias);
  }
  if (aliases.length) fontAliases.set(family, aliases);
}
if (!GlobalFonts.has("Helvetica")) {
  const path = fileURLToPath(new URL("../upstream/excalidraw/scripts/woff2/assets/LiberationSans-Regular.ttf", import.meta.url));
  if (!GlobalFonts.registerFromPath(path, "Helvetica")) throw new Error("Cannot load Helvetica fallback");
}

export function nativeFont(font: string): string {
  let result = font;
  for (const [family, aliases] of fontAliases) {
    result = result.replaceAll(new RegExp(`(?:["']${family}["']|\\b${family}\\b)`, "g"), aliases.join(", "));
  }
  return result;
}

function prepareCanvas<T extends Canvas | SvgCanvas>(canvas: T): T {
  const context = canvas.getContext("2d");
  const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(context), "font");
  if (!descriptor?.get || !descriptor.set) throw new Error("Canvas backend has no font accessor");
  const getFont = descriptor.get;
  const setFont = descriptor.set;
  Object.defineProperty(context, "font", {
    get: () => getFont.call(context) as string,
    set: (value: string) => setFont.call(context, nativeFont(value)),
  });
  return canvas;
}

export const createNativeCanvas = (width = 1, height = 1) => prepareCanvas(createCanvas(width, height));
export const createVectorCanvas = (width = 1, height = 1) =>
  prepareCanvas(createCanvas(width, height, SvgExportFlag.ConvertTextToPaths));

const metricsContext: SKRSContext2D = createNativeCanvas().getContext("2d");
const textMetrics = {
  getLineWidth(text: string, font: FontString) {
    metricsContext.font = font;
    return metricsContext.measureText(text).width;
  },
};
setCustomTextMetricsProvider(textMetrics);

// Upstream's serialization asks its host for an export source. It does not
// require a browser; the native process supplies only this host information.
if (typeof window === "undefined") {
  Reflect.set(globalThis, "window", {
    EXCALIDRAW_EXPORT_SOURCE: "cutboard-native",
    location: { origin: "cutboard-native:" },
    btoa: globalThis.btoa,
    atob: globalThis.atob,
    crypto: globalThis.crypto,
  });
}

export function renderEnvironment(vector = false): RenderEnvironment & { loadFonts: () => Promise<void> } {
  return {
    createCanvas: () => (vector ? createVectorCanvas() : createNativeCanvas()) as unknown as HTMLCanvasElement,
    createImage: () => new Image() as unknown as HTMLImageElement,
    createPath: (path) => new Path2D(path) as unknown as globalThis.Path2D,
    textMetrics,
    loadFonts: async () => {},
  };
}
