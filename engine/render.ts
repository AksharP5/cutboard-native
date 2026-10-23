import rough from "roughjs/bin/rough";
import { FRAME_STYLE, THEME, applyDarkModeFilter, arrayToMap, toBrandedType } from "@excalidraw/common";
import { renderStaticScene } from "@excalidraw/excalidraw/renderer/staticScene";
import { renderNewElementScene } from "@excalidraw/excalidraw/renderer/renderNewElementScene";
import { bootstrapCanvas, snapScrollToDevicePixels } from "@excalidraw/excalidraw/renderer/helpers";
import { exportScene, getExportConfigFromAppState } from "@excalidraw/excalidraw/scene/export";
import type { RenderableElementsMap, StaticCanvasRenderConfig } from "@excalidraw/excalidraw/scene/types";
import type { AppState, BinaryFiles } from "@excalidraw/excalidraw/types";
import type { NonDeletedSceneElementsMap, ExcalidrawElement, NonDeletedExcalidrawElement, ExcalidrawTextElement, FileId } from "@excalidraw/element/types";
import type { SvgCanvas } from "@napi-rs/canvas";
import { isRightAngleRads } from "@excalidraw/math";
import { drawFrameLabel, layoutFrameLabel } from "./frame-labels";
import { resolveEmbed } from "./embeds";
import { renderArrowWithoutHole } from "./arrow-clip";
import {
  createVectorCanvas, renderEnvironment, getDefaultAppState, getBoundTextElement,
  getContainerElement, computeBoundTextPosition, getTextElementAngle, isBoundToContainer,
  getCommonBounds, getElementAbsoluteCoords, getInitializedImageElements, getNonDeletedElements,
  isFrameLikeElement, isTextElement, updateImageCache, syncInvalidIndices, resolveElementRenderState,
  getTargetFrame, shouldApplyFrameClip, renderElement,
} from "./upstream.ts";

export type RenderLayer = {
  id: string;
  version: string;
  kind?: "frame-title";
  fixedHole?: [number, number, number, number];
  pixelSnap?: {
    origin: [number, number]; center: [number, number]; angle: number; padding: number;
    sharedAnchor?: { origin: [number, number]; padding: number };
  };
  x: number;
  y: number;
  width: number;
  height: number;
  svg: string;
};

const layers = new Map<string, RenderLayer>();
const editingLayers = new Map<string, RenderLayer>();
const editingTextLayers = new Map<string, RenderLayer>();
const environment = renderEnvironment();
const decodedImages: Parameters<typeof updateImageCache>[0]["imageCache"] = new Map();
type ImageSource = Pick<BinaryFiles[string], "dataURL" | "mimeType"> & { version: string };
const imageSources = new Map<FileId, ImageSource>();
const pixelSnapTypes: ReadonlySet<ExcalidrawElement["type"]> = new Set(["rectangle", "diamond", "ellipse", "stickynote", "line", "text", "freedraw"]);

/** Tuple encoding separates title IDs from each other; existing scene IDs remain unrestricted. */
export function frameLabelLayerId(frameId: string, elementIds: ReadonlySet<string>) {
  let attempt = 0;
  let id = `cutboard-frame-label:${JSON.stringify([frameId, attempt])}`;
  while (elementIds.has(id)) id = `cutboard-frame-label:${JSON.stringify([frameId, ++attempt])}`;
  return id;
}

export async function renderLayers(
  elements: readonly ExcalidrawElement[],
  appState: Partial<AppState>,
  files: BinaryFiles,
  options: { onlyId?: string; cache?: "editing-container" | "editing-text"; elementsPendingErasure?: ReadonlySet<string>; liveEmbedIds?: ReadonlySet<string> } = {},
): Promise<RenderLayer[]> {
  const cache = options.cache === "editing-text" ? editingTextLayers : options.cache === "editing-container" ? editingLayers : layers;
  const live = getNonDeletedElements(elements);
  const map = arrayToMap(live);
  const orderedSceneMap = toBrandedType<NonDeletedSceneElementsMap>(arrayToMap(syncInvalidIndices(live)));
  const theme = appState.theme ?? THEME.LIGHT;
  const state = {
    ...getDefaultAppState(), ...appState, theme,
    width: appState.width ?? 0, height: appState.height ?? 0,
    offsetLeft: appState.offsetLeft ?? 0, offsetTop: appState.offsetTop ?? 0,
  };
  const elementsPendingErasure = new Set(options.elementsPendingErasure);
  const erasureConfig = { elementsPendingErasure, pendingFlowchartNodes: null };
  const imageSignatures = new Map<FileId, string>();
  const imageChanges = new Map<FileId, ImageSource>();
  for (const { fileId } of getInitializedImageElements(live)) {
    if (imageSignatures.has(fileId)) continue;
    const file = files[fileId], cached = imageSources.get(fileId);
    if (!file) {
      imageSignatures.set(fileId, "missing");
      imageSources.delete(fileId); decodedImages.delete(fileId);
      continue;
    }
    // Retain primitive content values so in-place file replacement also invalidates.
    if (cached?.dataURL === file.dataURL && cached.mimeType === file.mimeType) {
      imageSignatures.set(fileId, cached.version);
      continue;
    }
    const version = `${file.mimeType}:${Bun.hash(file.dataURL).toString(16)}`;
    imageSignatures.set(fileId, version);
    imageChanges.set(fileId, { dataURL: file.dataURL, mimeType: file.mimeType, version });
  }
  const { imageCache, erroredFiles } = await updateImageCache({
    imageCache: decodedImages, fileIds: [...imageChanges.keys()],
    files, createImage: environment.createImage,
  });
  for (const [id, source] of imageChanges) {
    if (erroredFiles.has(id)) { imageSources.delete(id); imageCache.delete(id); }
    else imageSources.set(id, source);
  }
  for (const id of imageSources.keys()) if (!imageSignatures.has(id)) {
    imageSources.delete(id);
    imageCache.delete(id);
  }
  if (erroredFiles.size) throw new Error(`Cannot decode image files: ${[...erroredFiles.keys()].join(", ")}`);
  const groupMembers = new Map<string, NonDeletedExcalidrawElement[]>();
  for (const element of live) for (const group of element.groupIds) {
    const members = groupMembers.get(group) ?? [];
    members.push(element);
    groupMembers.set(group, members);
  }
  const result: RenderLayer[] = [];
  const active = new Set<string>();
  // The upstream renderer paints embeds after the ordinary scene.
  const ordered = [...live.filter((element) => element.type !== "embeddable" && element.type !== "iframe"),
    ...live.filter((element) => element.type === "embeddable" || element.type === "iframe")];

  for (const element of ordered) {
    if (options.onlyId && element.id !== options.onlyId) continue;
    if (isTextElement(element) && element.containerId && map.has(element.containerId)) continue;
    const text = getBoundTextElement(element, map);
    const selectionDimming = state.openDialog?.name === "elementLinkSelector"
      ? [state.selectedElementIds[element.id], state.hoveredElementIds[element.id], text && state.selectedElementIds[text.id], text && state.hoveredElementIds[text.id]] : null;
    const liveEmbed = options.liveEmbedIds?.has(element.id)
      ?? ((element.type === "embeddable" || element.type === "iframe") && resolveEmbed(element, theme).status === "ready");
    const frame = element.frameId ? map.get(element.frameId) : undefined;
    const fileVersion = element.type === "image" && element.fileId ? imageSignatures.get(element.fileId) : undefined;
    const groupContext = element.frameId ? element.groupIds.map((group) => groupMembers.get(group)) : undefined;
    const targetFrame = state.frameRendering.enabled && state.frameRendering.clip ? getTargetFrame(element, map, state) : null;
    const clippedFrame = targetFrame && shouldApplyFrameClip(element, targetFrame, state, map) ? targetFrame : null;
    const shapeContainer = element.type === "rectangle" || element.type === "diamond" || element.type === "ellipse";
    const editingArrowBody = options.cache === "editing-container" && text?.opacity === 0;
    const splitArrow = element.type === "arrow" && element.strokeWidth <= 4 && isRightAngleRads(element.angle)
      && (!options.cache || editingArrowBody);
    if (text && !clippedFrame && (!options.cache && shapeContainer || splitArrow)) {
      const renderableMap = toBrandedType<RenderableElementsMap>(map);
      const renderConfig: StaticCanvasRenderConfig = {
        canvasBackgroundColor: state.viewBackgroundColor, scale: 1, renderEnvironment: environment,
        imageCache, renderGrid: false, isExporting: true, renderLinks: false,
        embedsValidationStatus: new Map(), ...erasureConfig, theme,
      };
      const bodyState = resolveElementRenderState(element, map, renderConfig, orderedSceneMap);
      const labelState = resolveElementRenderState(text, map, renderConfig, orderedSceneMap);
      const labelFrame = text.frameId ? map.get(text.frameId) : undefined;
      const snaps = !state.shouldCacheIgnoreZoom;
      // Mirror the pinned source padding policy; start-only arrowheads use 20.
      const containerPadding = element.type === "arrow" && element.endArrowhead ? 40 : 20;
      const version = Bun.hash(JSON.stringify([splitArrow ? "bound-arrow-fixed-hole" : "bound-shape", element, text, frame, labelFrame, theme,
        state.frameRendering, state.viewBackgroundColor, groupContext, bodyState, labelState, selectionDimming, snaps])).toString(16);
      // The source paints a bound label immediately after its body, using the
      // complete binding graph. Independent vectors retain their own bitmap anchors.
      const passes = splitArrow && editingArrowBody ? [[element, bodyState]] as const : [[element, bodyState], [text, labelState]] as const;
      const rendered: RenderLayer[] = [];
      let unsupportedClip = false;
      for (const [pass, renderState] of passes) {
        const key = `${pass.id}:${version}`;
        const cached = cache.get(key);
        if (cached) { rendered.push(cached); continue; }
        let pixelSnap: RenderLayer["pixelSnap"];
        if (snaps && isRightAngleRads(pass.angle)) {
          const [x1, y1, x2, y2] = getElementAbsoluteCoords(pass, map);
          const { offset } = renderState;
          pixelSnap = {
            origin: [x1 + offset.x, y1 + offset.y], center: [(x1 + x2) / 2 + offset.x, (y1 + y2) / 2 + offset.y],
            angle: pass.angle, padding: isTextElement(pass) ? pass.fontSize / 2 : containerPadding,
          };
          if (pass === text && element.angle === 0) {
            const [anchorX, anchorY] = getElementAbsoluteCoords(element, map);
            pixelSnap.sharedAnchor = { origin: [anchorX + offset.x, anchorY + offset.y], padding: containerPadding };
          }
        }
        const bounds = getCommonBounds([pass], map), padding = Math.max(16, pass.strokeWidth * 8);
        const x = Math.floor(bounds[0] + renderState.offset.x - padding), y = Math.floor(bounds[1] + renderState.offset.y - padding);
        const width = Math.max(1, Math.ceil(bounds[2] + renderState.offset.x + padding) - x);
        const height = Math.max(1, Math.ceil(bounds[3] + renderState.offset.y + padding) - y);
        if (![x, y, width, height].every(Number.isFinite)) throw new Error(`Invalid rendering bounds for ${pass.id}`);
        const canvas = createVectorCanvas(width, height), target = canvas as unknown as HTMLCanvasElement;
        const context = bootstrapCanvas({ canvas: target, scale: 1, normalizedWidth: width, normalizedHeight: height,
          theme, isExporting: true, viewBackgroundColor: "transparent" });
        const draw = () => renderElement(pass, renderableMap, orderedSceneMap, rough.canvas(target), context, renderConfig, {
          ...state, width, height, offsetLeft: 0, offsetTop: 0, scrollX: -x, scrollY: -y,
          zoom: { value: toBrandedType<AppState["zoom"]["value"]>(1) }, viewBackgroundColor: "transparent", shouldCacheIgnoreZoom: false,
        }, renderState);
        let fixedHole: RenderLayer["fixedHole"] | null = null;
        if (splitArrow && pass === element) {
          const [x1, y1, x2, y2] = getElementAbsoluteCoords(pass, map);
          // The source bound-arrow export centers its nominal dimensions instead of its actual path bounds.
          fixedHole = renderArrowWithoutHole(context, { x, y, width, height }, draw, {
            angle: pass.angle, localCorrection: [(pass.width - (x2 - x1)) / 2, (pass.height - (y2 - y1)) / 2],
          });
        }
        if (splitArrow && pass === element && !fixedHole) { unsupportedClip = true; break; }
        if (!splitArrow || pass !== element) draw();
        rendered.push({ id: pass.id, version, x, y, width, height, svg: canvas.getContent().toString(),
          ...(pixelSnap ? { pixelSnap } : {}), ...(fixedHole ? { fixedHole } : {}) });
      }
      if (!unsupportedClip) {
        for (const layer of rendered) {
          const key = `${layer.id}:${version}`;
          active.add(key); cache.set(key, layer); result.push(layer);
        }
        continue;
      }
    }
    const renderZoom = isFrameLikeElement(element) || clippedFrame ? state.zoom.value : 1;
    const scale = 1 / renderZoom;
    // Source bitmap origins snap independently. Combined labels and fixed frame
    // clips need separate paint passes before their vectors can share this path.
    const editingShapeBody = options.cache === "editing-container" && shapeContainer && text?.opacity === 0 && !clippedFrame;
    const snaps = (!options.cache || editingShapeBody) && (!text || editingShapeBody) && !clippedFrame && !(isTextElement(element) && element.containerId !== null)
      && !state.shouldCacheIgnoreZoom && pixelSnapTypes.has(element.type) && isRightAngleRads(element.angle);
    const erasing = elementsPendingErasure.has(element.id) || !!frame && elementsPendingErasure.has(frame.id) || !!text && elementsPendingErasure.has(text.id);
    const version = Bun.hash(JSON.stringify([element, text, frame, theme, state.frameRendering,
      state.viewBackgroundColor, fileVersion, groupContext, erasing, renderZoom, clippedFrame, snaps, liveEmbed, selectionDimming])).toString(16);
    const key = `${element.id}:${version}`;
    active.add(key);
    const cached = cache.get(key);
    if (cached) { result.push(cached); continue; }
    let pixelSnap: RenderLayer["pixelSnap"];
    if (snaps) {
      const [x1, y1, x2, y2] = getElementAbsoluteCoords(element, map);
      // Source cached freehand origins diverge when either local point minimum is positive.
      if (element.type !== "freedraw" || x1 <= element.x && y1 <= element.y) {
        const { offset } = resolveElementRenderState(element, map, erasureConfig);
        const padding = isTextElement(element) ? element.fontSize / 2 : element.type === "freedraw" ? element.strokeWidth * 12 : 20;
        pixelSnap = { origin: [x1 + offset.x, y1 + offset.y], center: [(x1 + x2) / 2 + offset.x, (y1 + y2) / 2 + offset.y], angle: element.angle, padding };
      }
    }
    const visible = [element];
    const bounds = getCommonBounds(text ? [...visible, text] : visible, map);
    const padding = Math.max(16, element.strokeWidth * 8, isFrameLikeElement(element) ? FRAME_STYLE.strokeWidth / renderZoom : 0);
    const x = Math.floor(bounds[0] - padding);
    const y = Math.floor(bounds[1] - padding);
    const width = Math.max(1, Math.ceil(bounds[2] + padding) - x);
    const height = Math.max(1, Math.ceil(bounds[3] + padding) - y);
    if (![x, y, width, height].every(Number.isFinite)) throw new Error(`Invalid rendering bounds for ${element.id}`);
    const canvas = createVectorCanvas(width, height);
    // HTMLCanvasElement is upstream's host contract. The native backend
    // implements the Canvas2D operations used by its renderer.
    const target = canvas as unknown as HTMLCanvasElement;
    renderStaticScene({
      canvas: target, rc: rough.canvas(target),
      elementsMap: toBrandedType<RenderableElementsMap>(map),
      allElementsMap: orderedSceneMap,
      visibleElements: visible,
      scale,
      appState: {
        ...state, width: width * renderZoom, height: height * renderZoom, offsetLeft: 0, offsetTop: 0, scrollX: -x, scrollY: -y,
        // Inverse backing scale keeps world coordinates while source frame styles stay screen-sized.
        zoom: { value: renderZoom as AppState["zoom"]["value"] }, viewBackgroundColor: "transparent",
        shouldCacheIgnoreZoom: false,
      },
      renderConfig: {
        canvasBackgroundColor: state.viewBackgroundColor, scale, renderEnvironment: environment,
        imageCache, renderGrid: false, isExporting: !liveEmbed, embedsValidationStatus: new Map(liveEmbed ? [[element.id, true]] : []),
        ...erasureConfig, theme,
      },
    });
    const svg = canvas.getContent().toString();
    const layer = { id: element.id, version, x, y, width, height, svg, ...(pixelSnap ? { pixelSnap } : {}) };
    cache.set(key, layer);
    result.push(layer);
  }
  // Source frame names are DOM decorations above the complete canvas, including embeds.
  const elementIds = new Set(live.map(element => element.id));
  for (const frame of live.filter(isFrameLikeElement)) {
    if (options.onlyId && frame.id !== options.onlyId) continue;
    const layout = layoutFrameLabel(frame, state);
    const label = layout ? { ...layout, opacity: resolveElementRenderState(frame, map, erasureConfig).opacity } : null;
    if (!label?.screenWidth || !label.screenHeight) continue;
    const id = frameLabelLayerId(frame.id, elementIds);
    const version = Bun.hash(JSON.stringify(label)).toString(16), key = `${id}:${version}`;
    active.add(key);
    const cached = cache.get(key);
    if (cached) { result.push(cached); continue; }
    const padding = 1 / label.zoom;
    const x = Math.floor(label.bounds.x - padding), y = Math.floor(label.bounds.y - padding);
    const width = Math.max(1, Math.ceil(label.bounds.x + label.bounds.width + padding) - x);
    const height = Math.max(1, Math.ceil(label.bounds.y + label.bounds.height + padding) - y);
    const canvas = createVectorCanvas(width, height), context = canvas.getContext("2d");
    context.translate(-x, -y); drawFrameLabel(context, label);
    const layer: RenderLayer = { id, version, kind: "frame-title", x, y, width, height, svg: canvas.getContent().toString() };
    cache.set(key, layer); result.push(layer);
  }
  for (const key of cache.keys()) if (!active.has(key)) cache.delete(key);
  return result;
}

/** Hide glyphs without removing the geometry that cuts an arrow's label gap. */
export async function renderEditingLayer(
  elements: readonly ExcalidrawElement[], appState: Partial<AppState>, files: BinaryFiles, textId: string,
): Promise<RenderLayer | null> {
  const text = elements.find(element => element.id === textId && !element.isDeleted);
  if (!text || !isTextElement(text) || !text.containerId) return null;
  const projected = elements.map(element => element.id === textId ? { ...text, opacity: 0 } : element);
  const rendered = await renderLayers(projected, appState, files, { onlyId: text.containerId, cache: "editing-container" });
  return rendered[0] ?? null;
}

/** Source glyphs at the WYSIWYG editor position, above the owner's canvas. */
export async function renderEditingTextLayer(
  elements: readonly ExcalidrawElement[], appState: Partial<AppState>, files: BinaryFiles, textId: string,
): Promise<RenderLayer | null> {
  const live = getNonDeletedElements(elements);
  const map = arrayToMap(live);
  const text = map.get(textId);
  if (!text || !isTextElement(text)) return null;
  const container = getContainerElement(text, map);
  const position = container && isBoundToContainer(text) ? computeBoundTextPosition(container, text, map) : text;
  const detached = {
    ...text, x: position.x, y: position.y, angle: toBrandedType<ExcalidrawTextElement["angle"]>(getTextElementAngle(text, container)),
    containerId: null, frameId: null, groupIds: [],
  };
  const projected = elements.map(element => element.id === textId ? detached : element);
  const state = {
    ...appState, frameToHighlight: null,
    frameRendering: { ...getDefaultAppState().frameRendering, ...appState.frameRendering, clip: false },
  };
  const rendered = await renderLayers(projected, state, files, { onlyId: textId, cache: "editing-text" });
  return rendered[0] ?? null;
}

export async function renderDocumentSvg(elements: readonly ExcalidrawElement[], appState: Partial<AppState>, files: BinaryFiles) {
  const state = { ...getDefaultAppState(), ...appState };
  const canvas = await exportScene({
    type: "canvas", data: { elements: getNonDeletedElements(elements), appState, files },
    config: {
      ...getExportConfigFromAppState(state), environment: renderEnvironment(true),
    },
  });
  return (canvas as unknown as SvgCanvas).getContent().toString();
}

/** Source's separate transient preview canvas, never an exported scene element. */
export function renderDrawShapePreview(elements: readonly ExcalidrawElement[], state: AppState, scale: number): RenderLayer | null {
  const element = state.newElement;
  if (!element) return null;
  const canvas = createVectorCanvas(Math.max(1, Math.ceil(state.width * scale)), Math.max(1, Math.ceil(state.height * scale)));
  const target = canvas as unknown as HTMLCanvasElement;
  const map = arrayToMap(getNonDeletedElements(elements));
  renderNewElementScene({ canvas: target, rc: rough.canvas(target), newElement: element,
    elementsMap: toBrandedType<RenderableElementsMap>(map), allElementsMap: toBrandedType<NonDeletedSceneElementsMap>(arrayToMap(syncInvalidIndices(getNonDeletedElements(elements)))), scale, appState: state,
    renderConfig: { canvasBackgroundColor: state.viewBackgroundColor, imageCache: decodedImages, renderEnvironment: environment, renderGrid: false, isExporting: false, embedsValidationStatus: new Map(), elementsPendingErasure: new Set(), pendingFlowchartNodes: null, theme: state.theme, scale },
  });
  const svg = canvas.getContent().toString(), snapped = snapScrollToDevicePixels(state, scale);
  return { id: element.id, version: Bun.hash(svg).toString(16), svg, x: -snapped.scrollX, y: -snapped.scrollY, width: state.width / state.zoom.value, height: state.height / state.zoom.value };
}

export const documentBackground = (appState: Partial<AppState>) =>
  applyDarkModeFilter(appState.viewBackgroundColor ?? "#ffffff", appState.theme === "dark");
