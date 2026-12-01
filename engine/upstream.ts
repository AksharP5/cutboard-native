import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createCanvas, GlobalFonts, Image, Path2D, SvgExportFlag } from "@napi-rs/canvas";
import { FONT_FAMILY } from "@excalidraw/common";
import { setCustomTextMetricsProvider } from "@excalidraw/element";
import type { RenderEnvironment } from "@excalidraw/element/renderEnvironment";
import type { FontString } from "@excalidraw/element/types";
import type { SvgCanvas, Canvas, SKRSContext2D } from "@napi-rs/canvas";
import { z } from "zod";
import { applyBrowserTextBehavior } from "./text";

export * from "@excalidraw/element";
export * from "@excalidraw/history";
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

const catalog = z.object({ fonts: z.array(z.object({ upstreamFamily: z.string(), family: z.string(), path: z.string() })) }).parse(
  JSON.parse(readFileSync(new URL("../assets/fonts/catalog.json", import.meta.url), "utf8")),
);
const fontAliases = new Map(catalog.fonts.map(font => [font.upstreamFamily, font.family]));
export const nativeFontFiles = new Map(catalog.fonts.map(font => [font.upstreamFamily, new URL(`../assets/fonts/${font.path}`, import.meta.url)]));
for (const font of catalog.fonts) {
  const path = fileURLToPath(nativeFontFiles.get(font.upstreamFamily)!);
  if (!GlobalFonts.registerFromPath(path, font.family)) throw new Error(`Cannot load upstream font ${font.upstreamFamily}`);
}

export function nativeFont(font: string): string {
  const match = font.match(/^(.*?\d+(?:\.\d+)?px\s+)(.+)$/);
  if (!match) return font;
  return match[1] + match[2]!.split(",").map(value => {
    const family = value.trim().replace(/^["']|["']$/g, "");
    // An unresolved provider family uses the same bundled sans face as GPUI.
    const alias = fontAliases.get(family.startsWith("xf-") ? "Liberation Sans" : family);
    return alias ? `"${alias}"` : value.trim();
  }).join(", ");
}

// Bundled font bytes are registered synchronously; there is no browser face
// download or deferred scene repair in the native font host.
const bundledFontIds = new Set<number>(Object.values(FONT_FAMILY));
export const nativeFonts = {
  instance: {
    isFamilyLoaded: (family: number | string) => typeof family === "number" && bundledFontIds.has(family),
    retryFailedFontFaces: () => {},
  },
  repairTextOnFontLoad: () => {},
  onElementsDuplicated: () => {},
};
export const nativeFontFaceSet = Object.assign([] as readonly FontFace[], {
  check: (font: string) => nativeFont(font).replace(/^.*?px\s+/, "").split(",")
    .some(family => GlobalFonts.has(family.trim().replaceAll(/["']/g, ""))),
  load: async () => [] as readonly FontFace[],
});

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
  applyBrowserTextBehavior(context);
  return canvas;
}

export const createNativeCanvas = (width = 1, height = 1) => prepareCanvas(createCanvas(width, height));
export function createVectorCanvas(width = 1, height = 1) {
  const canvas = prepareCanvas(createCanvas(width, height, SvgExportFlag.ConvertTextToPaths));
  const getContent = canvas.getContent.bind(canvas);
  canvas.getContent = () => {
    const content = getContent();
    if (!content.includes("<image") || !content.includes("fill-opacity=")) return content;
    const svg = content.toString();
    const images = new Set([...svg.matchAll(/<image\b[^>]*\sid="([^"]+)"/g)].map(match => match[1]));
    // Skia writes Canvas globalAlpha as fill-opacity on image uses, which SVG ignores.
    // Correct only references to its generated image definitions, leaving vector paint intact.
    const corrected = svg.replace(/<use\b[^>]*>/g, tag => {
      const id = tag.match(/\s(?:xlink:)?href="#([^"]+)"/)?.[1];
      if (!id || !images.has(id) || /\sopacity=/.test(tag)) return tag;
      return tag.replace(/\sfill-opacity=("[^"]*")/, " opacity=$1");
    });
    return corrected === svg ? content : Buffer.from(corrected);
  };
  return canvas;
}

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
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  });
}

export function renderEnvironment(vector = false): RenderEnvironment & { loadFonts: () => Promise<void> } {
  return {
    createCanvas: () => (vector ? createVectorCanvas() : createNativeCanvas()) as unknown as HTMLCanvasElement,
    createImage: () => {
      const image = new Image();
      const descriptor = Object.getOwnPropertyDescriptor(Image.prototype, "src");
      if (!descriptor?.set) throw new Error("Canvas backend has no image source accessor");
      const setSource = descriptor.set;
      let source = "";
      Object.defineProperty(image, "src", {
        get: () => source,
        set: (value: string) => {
          source = value;
          const header = value.match(/^data:image\/[^;,]+(?:;[^,]*)?,/i)?.[0];
          if (!header || !/;base64,$/i.test(header) && !/^data:image\/svg\+xml(?:;[^,]*)?,/i.test(header)) { setSource.call(image, value); return; }
          // Napi accepts these bytes but rejects SVG URLs and crashes on AVIF URLs.
          const payload = value.slice(header.length);
          const bytes = /;base64,$/i.test(header) ? Buffer.from(payload, "base64") : Buffer.from(decodeURIComponent(payload));
          // The pinned backend probes the first five bytes without a length check.
          if (bytes.length < 5) throw new Error("Image data is too short");
          setSource.call(image, bytes);
        },
      });
      return image as unknown as HTMLImageElement;
    },
    createPath: (path) => new Path2D(path) as unknown as globalThis.Path2D,
    textMetrics,
    loadFonts: async () => {},
  };
}
