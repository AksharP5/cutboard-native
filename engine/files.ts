import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { DOMParser } from "linkedom";
import { z } from "zod";
import { VERSIONS } from "@excalidraw/common";
import { serializeAsJSON, serializeLibraryAsJSON } from "@excalidraw/excalidraw/data/json";
import { decodePngMetadata, encodePngMetadata } from "@excalidraw/excalidraw/data/image";
import { decodeSvgBase64Payload } from "@excalidraw/excalidraw/data/encode";
import { encodeSvgBase64Payload, exportScene, getExportConfigFromAppState } from "@excalidraw/excalidraw/scene/export";
import { assertElementMetadata, elementFieldsSchema, persistedFontFamilySchema } from "./protocol.ts";
import { renderDocumentSvg } from "./render.ts";
import { renderEnvironment, restoreElements, restoreAppState, restoreLibraryItems, getNonDeletedElements, getDefaultAppState } from "./upstream.ts";
import type { AppState, BinaryFiles, ExcalidrawElement, LibraryItem } from "./upstream.ts";
import type { ImportedDataState } from "@excalidraw/excalidraw/data/types";
import type { Canvas } from "@napi-rs/canvas";

const number = z.number().finite();
const elementSchema = elementFieldsSchema.extend({
  type: elementFieldsSchema.shape.type.unwrap(), id: z.string().min(1),
  x: number, y: number, width: number, height: number,
  // Persisted fonts retain upstream migration/fallback; commands choose registered families.
  fontFamily: persistedFontFamilySchema.optional(),
});
const fileSchema = z.object({
  id: z.string().min(1), mimeType: z.string().regex(/^image\/[a-z0-9.+-]+$/i),
  dataURL: z.string().startsWith("data:image/"), created: number,
  lastRetrieved: number.optional(),
}).passthrough();
const envelopeSchema = z.object({
  type: z.literal("excalidraw"), version: z.number().int().min(1).max(VERSIONS.excalidraw).default(VERSIONS.excalidraw),
  source: z.string().default("cutboard-native"), elements: z.array(elementSchema).max(100_000),
  appState: z.record(z.string(), z.unknown()).default({}),
  files: z.record(z.string(), fileSchema).default({}),
}).passthrough();
const documentFields = new Set(Object.keys(envelopeSchema.shape));
const appStateFields = new Set([...Object.keys(restoreAppState({}, null)), "width", "height", "offsetLeft", "offsetTop"]);

export type SceneDocument = {
  type: "excalidraw";
  version: number;
  source: string;
  elements: ExcalidrawElement[];
  appState: Partial<AppState>;
  files: BinaryFiles;
  [key: string]: unknown;
};

export function parseDocument(input: unknown): SceneDocument {
  const data = envelopeSchema.parse(input);
  const ids = new Set<string>();
  for (const element of data.elements) {
    if (ids.has(element.id)) throw new Error(`Duplicate element id: ${element.id}`);
    ids.add(element.id);
  }
  // The schema validates the persisted boundary. Upstream then owns migration,
  // bindings and defaults, including old files with negative dimensions.
  const raw = data.elements as unknown as ExcalidrawElement[];
  const restored = restoreElements(raw, null, { repairBindings: true });
  if (restored.length !== raw.length) throw new Error("Upstream could not restore every element; the original file has not been changed");
  const originals = new Map(raw.map((element) => [element.id, element]));
  const elements = restored.map((element) => {
    const merged = { ...originals.get(element.id), ...element };
    // These legacy fields override their migrated replacements on next import.
    for (const key of ["font", "rawText", "strokeSharpness", "boundElementIds", "moveMidPointsWithElement"]) Reflect.deleteProperty(merged, key);
    return merged;
  });
  assertElementMetadata(elements);
  return {
    ...data, elements, appState: { ...data.appState, ...restoreAppState(data.appState, null) },
    files: data.files as unknown as BinaryFiles,
  };
}

export async function importDocument(path: string): Promise<SceneDocument> {
  const file = Bun.file(path);
  if (!(await file.exists())) throw new Error(`Document does not exist: ${path}`);
  const extension = extname(path).toLowerCase();
  const json = extension === ".png" ? await decodePngMetadata(file)
    : extension === ".svg" ? decodeSvgBase64Payload({ svg: await file.text() })
    : await file.text();
  return parseDocument(JSON.parse(json));
}

export function serializeDocument(
  elements: readonly ExcalidrawElement[], appState: Partial<AppState>, files: BinaryFiles,
  extras: Record<string, unknown> = {},
): string {
  const canonical = serializeAsJSON(elements, appState, files, "local");
  // Keep extension data at the document and app-state boundaries. Canonical
  // fields win, so an imported extension cannot replace the current scene.
  const extensions = Object.fromEntries(Object.entries(appState).filter(([key]) => !appStateFields.has(key)));
  if (!Object.keys(extensions).length && Object.keys(extras).every(key => documentFields.has(key))) return canonical;
  const output = z.record(z.string(), z.unknown()).parse(JSON.parse(canonical));
  return JSON.stringify({ ...extras, ...output, appState: { ...extensions, ...z.record(z.string(), z.unknown()).parse(output.appState) } }, null, 2);
}

export async function writeDocument(path: string, contents: string | Uint8Array): Promise<string> {
  const target = resolve(path);
  await mkdir(dirname(target), { recursive: true });
  const temporary = `${target}.${randomUUID()}.tmp`;
  await writeFile(temporary, contents, { mode: 0o600, flag: "wx" });
  try { await rename(temporary, target); }
  catch (error) {
    await unlink(temporary);
    throw error;
  }
  return target;
}

export type ExportOptions = {
  elements: readonly ExcalidrawElement[];
  appState: Partial<AppState>;
  files: BinaryFiles;
  format: "excalidraw" | "svg" | "png";
  path?: string;
  extras?: Record<string, unknown>;
};

export async function exportDocument(options: ExportOptions) {
  const { elements, appState, files, format } = options;
  const settings = { ...getDefaultAppState(), ...appState };
  const scene = format === "excalidraw" || settings.exportEmbedScene ? serializeDocument(elements, appState, files, options.extras) : "";
  let data = scene;
  let bytes: string | Uint8Array = scene;
  let mimeType = "application/vnd.excalidraw+json";
  if (format === "svg") {
    const svg = await renderDocumentSvg(elements, appState, files);
    const document = new DOMParser().parseFromString(svg, "image/svg+xml");
    const root = document.querySelector("svg");
    if (!root) throw new Error("Native renderer produced no SVG");
    root.prepend(document.createComment(" svg-source:excalidraw "));
    if (settings.exportEmbedScene) {
      const metadata = document.createElementNS("http://www.w3.org/2000/svg", "metadata", undefined);
      encodeSvgBase64Payload({ payload: scene, metadataElement: metadata as unknown as SVGMetadataElement });
      root.prepend(metadata);
    }
    data = root.outerHTML;
    bytes = data;
    mimeType = "image/svg+xml";
  }
  if (format === "png") {
    const target = await exportScene({
      type: "canvas", data: { elements: getNonDeletedElements(elements), appState, files },
      config: { ...getExportConfigFromAppState(settings), environment: renderEnvironment() },
    });
    const png = await (target as unknown as Canvas).encode("png");
    const blob = new Blob([new Uint8Array(png)]);
    const embedded = settings.exportEmbedScene ? await encodePngMetadata({ blob, metadata: scene }) : blob;
    bytes = new Uint8Array(await embedded.arrayBuffer());
    data = Buffer.from(bytes).toString("base64");
    mimeType = "image/png";
  }
  const path = options.path ? await writeDocument(options.path, bytes) : undefined;
  return { format, mimeType, data, ...(path ? { path } : {}) };
}

export async function importLibrary(path: string): Promise<LibraryItem[]> {
  const input: unknown = await Bun.file(path).json();
  const data = z.object({
    type: z.literal("excalidrawlib"), version: z.union([z.literal(1), z.literal(2)]),
    libraryItems: z.array(z.unknown()).optional(), library: z.array(z.unknown()).optional(),
  }).parse(input);
  const source = data.version === 1 ? data.library : data.libraryItems;
  if (!source) throw new Error("Library has no items");
  for (const value of source) {
    const elements = Array.isArray(value) ? value
      : z.object({ elements: z.array(z.unknown()) }).parse(value).elements;
    parseDocument({ type: "excalidraw", elements });
  }
  return restoreLibraryItems(source as ImportedDataState["libraryItems"], "unpublished");
}

export const serializeLibrary = (items: readonly LibraryItem[]) => serializeLibraryAsJSON(items);
