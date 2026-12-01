import { loadImage, type Image } from "@napi-rs/canvas";
import { basename, extname } from "node:path";
import { DOMParser } from "linkedom";
import pica from "pica";
import imageBlobReduce from "image-blob-reduce";
import { IMAGE_MIME_TYPES, MIME_TYPES, SVG_NS } from "@excalidraw/common";
import { DEFAULT_IMAGE_OPTIONS } from "@excalidraw/excalidraw/appState";
import { generateIdFromFile, isSupportedImageFile, normalizeFile, SVGStringToFile } from "@excalidraw/excalidraw/data/blob";
import { t } from "@excalidraw/excalidraw/i18n";
import { EngineError } from "./protocol";
import { createNativeCanvas, type BinaryFiles } from "./upstream";

// Pica and image-blob-reduce own resampling, rounding, alpha and EXIF handling.
// Their browser IO hooks are replaced; neither needs a process-wide DOM.
type ReducerEnvironment = { blob: Blob; image: Image | null };
const canvasOptions = {
  features: ["js", "wasm"],
  createCanvas(width: number, height: number) {
    const canvas = createNativeCanvas(width, height);
    Object.defineProperty(canvas, Symbol.toStringTag, { value: "HTMLCanvasElement" });
    // Browser canvases fall back to PNG for unsupported output MIME types.
    const toBlob = canvas.toBlob.bind(canvas);
    canvas.toBlob = (callback, mimeType, quality) => toBlob(callback,
      [MIME_TYPES.png, MIME_TYPES.jpg, MIME_TYPES.webp, MIME_TYPES.avif].some(type => type === mimeType) ? mimeType : MIME_TYPES.png, quality);
    return canvas as unknown as HTMLCanvasElement;
  },
};
const reducer = imageBlobReduce({ pica: pica(canvasOptions) }) as ReturnType<typeof imageBlobReduce> & {
  _blob_to_image(env: ReducerEnvironment): Promise<ReducerEnvironment>;
  _cleanup(env: ReducerEnvironment): Promise<ReducerEnvironment>;
};
reducer._blob_to_image = async env => {
  env.image = await loadImage(Buffer.from(await env.blob.arrayBuffer()));
  Object.defineProperty(env.image, Symbol.toStringTag, { value: "HTMLImageElement" });
  return env;
};
reducer._cleanup = async env => { env.image = null; return env; };

// Exact pinned normalizeSVG policy, with a local parser instead of its global
// DOMParser dependency. The actual App oracle guards this private host policy.
function normalizeSvg(source: string) {
  const document = new DOMParser().parseFromString(source, MIME_TYPES.svg);
  const svg = document.querySelector("svg");
  if (document.querySelector("parsererror") || svg?.nodeName.toLowerCase() !== "svg") throw new Error("Invalid SVG");
  if (!svg.hasAttribute("xmlns")) svg.setAttribute("xmlns", SVG_NS);
  let width = svg.getAttribute("width"), height = svg.getAttribute("height");
  if (width?.includes("%") || width === "auto") width = null;
  if (height?.includes("%") || height === "auto") height = null;
  const viewBox = svg.getAttribute("viewBox");
  if (!width || !height) {
    width ||= "50"; height ||= "50";
    const match = viewBox?.match(/\d+ +\d+ +(\d+(?:\.\d+)?) +(\d+(?:\.\d+)?)/);
    if (match) { width = match[1]!; height = match[2]!; }
    svg.setAttribute("width", width); svg.setAttribute("height", height);
  }
  if (!viewBox) svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  return svg.outerHTML;
}

/** Pinned App.initializeImage policy; prepares bytes without changing a scene. */
export async function prepareImageFile(input: File, existingFiles: BinaryFiles = {}) {
  let file = await normalizeFile(input);
  if (!isSupportedImageFile(file)) throw new EngineError("INVALID_IMAGE", t("errors.unsupportedFileType"));
  const mimeType = file.type;
  if (mimeType === MIME_TYPES.svg) {
    try { file = SVGStringToFile(normalizeSvg(await file.text()), file.name); }
    catch { throw new EngineError("INVALID_IMAGE", t("errors.svgImageInsertError")); }
  }
  const fileId = await generateIdFromFile(file);
  const existing = existingFiles[fileId];
  if (!existing?.dataURL) {
    try {
      if (mimeType !== MIME_TYPES.svg) {
        const image = await loadImage(Buffer.from(await file.arrayBuffer()));
        if (Math.max(image.width, image.height) > DEFAULT_IMAGE_OPTIONS.maxWidthOrHeight) {
          const resized = await reducer.toBlob(file, { max: DEFAULT_IMAGE_OPTIONS.maxWidthOrHeight, alpha: true });
          file = new File([resized], file.name, { type: file.type });
        }
      }
    } catch {
      // Upstream keeps the original when resizing fails; decoding below still
      // rejects unreadable images, and the size limit applies to these bytes.
    }
    if (file.size > DEFAULT_IMAGE_OPTIONS.maxFileSizeBytes) throw new EngineError("FILE_TOO_BIG", t("errors.fileTooBig", { maxSize: `${Math.trunc(DEFAULT_IMAGE_OPTIONS.maxFileSizeBytes / 1024 / 1024)}MB` }));
  }
  const dataURL = existing?.dataURL ?? `data:${mimeType};base64,${Buffer.from(await file.arrayBuffer()).toString("base64")}` as BinaryFiles[string]["dataURL"];
  const comma = dataURL.indexOf(","), payload = dataURL.slice(comma + 1);
  const bytes = /;base64$/i.test(dataURL.slice(0, comma)) ? Buffer.from(payload, "base64") : Buffer.from(decodeURIComponent(payload));
  const image = await loadImage(bytes).catch(() => { throw new EngineError("INVALID_IMAGE", t("errors.imageInsertError")); });
  return {
    fileId, bytes, width: image.width, height: image.height,
    file: existing ?? { id: fileId, mimeType, dataURL, created: Date.now(), lastRetrieved: Date.now() },
  };
}

/** File extensions use source MIME labels, avoiding platform aliases such as x-ms-bmp. */
export async function prepareImagePath(path: string, existingFiles: BinaryFiles = {}) {
  const input = Bun.file(path), extension = extname(path).slice(1).toLowerCase();
  const types: Readonly<Record<string, string>> = IMAGE_MIME_TYPES;
  const mimeType = types[extension === "jpeg" ? "jpg" : extension] ?? input.type;
  return prepareImageFile(new File([await input.arrayBuffer()], basename(path), { type: mimeType }), existingFiles);
}
