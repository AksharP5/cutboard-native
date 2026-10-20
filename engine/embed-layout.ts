import { DEFAULT_REDUCED_GLOBAL_ALPHA, arrayToMap, sceneCoordsToViewportCoords } from "@excalidraw/common";
import { clamp } from "@excalidraw/math";
import { resolveEmbed } from "./embeds";
import type { PreparedGenerationDisplay } from "./embed-generation";
import type { GenerationStream } from "./generation";
import {
  getCornerRadius, getNonDeletedElements, getRenderElementWithPositionOverride,
  isElementInViewport, isIframeLikeElement, resolveElementRenderState,
  type AppState, type ExcalidrawElement,
} from "./upstream";

/** Source DOM geometry. The host retains initialized, offscreen content and owns activation. */
export function layoutEmbeds(
  elements: readonly ExcalidrawElement[],
  appState: AppState,
  options: { elementsPendingErasure?: ReadonlySet<string>; preparedGenerations?: ReadonlyMap<string, PreparedGenerationDisplay>; generationStreams?: ReadonlyMap<string, GenerationStream> } = {},
) {
  const live = getNonDeletedElements(elements), map = arrayToMap(live);
  const renderConfig = { elementsPendingErasure: new Set(options.elementsPendingErasure), pendingFlowchartNodes: null };
  const reduction = appState.openDialog?.name === "elementLinkSelector" ? DEFAULT_REDUCED_GLOBAL_ALPHA : 1;
  return live.filter(isIframeLikeElement).flatMap(element => {
    const generation = options.preparedGenerations?.get(element.id);
    const resolved = generation?.resolution ?? resolveEmbed(element, appState.theme);
    if (resolved.status !== "ready") return [];
    const stream = options.generationStreams?.get(element.id);
    const resolution = { ...resolved, ...(stream ? { generationStream: { ...stream } } : {}), content: { ...resolved.content }, attributes: { ...resolved.attributes },
      intrinsicSize: { ...resolved.intrinsicSize }, sandbox: { ...resolved.sandbox } };
    const renderState = resolveElementRenderState(element, map, renderConfig);
    const position = sceneCoordsToViewportCoords({ sceneX: element.x, sceneY: element.y }, appState);
    return [{
      id: element.id,
      visible: isElementInViewport(
        getRenderElementWithPositionOverride(element, renderState.offset),
        appState.width, appState.height, appState, map,
      ),
      x: position.x + renderState.offset.x * appState.zoom.value - appState.offsetLeft,
      y: position.y + renderState.offset.y * appState.zoom.value - appState.offsetTop,
      width: element.width, height: element.height, angle: element.angle, zoom: appState.zoom.value,
      cornerRadius: getCornerRadius(Math.min(element.width, element.height), element),
      strokeWidth: element.strokeWidth,
      opacity: renderState.opacity * reduction,
      viewportScale: clamp(resolution.content.type === "video" ? appState.zoom.value : 1, 0.75, 4),
      locked: element.locked,
      interactive: generation?.interactive ?? true,
      pendingOverlay: generation?.pendingOverlay ?? false,
      pendingText: generation?.pendingText ?? null,
      pendingMarkup: generation?.pendingMarkup ?? null,
      resolution,
    }];
  });
}

export type EmbedPlan = ReturnType<typeof layoutEmbeds>[number];
