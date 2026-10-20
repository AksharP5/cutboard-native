import { DEFAULT_REDUCED_GLOBAL_ALPHA, arrayToMap, sceneCoordsToViewportCoords } from "@excalidraw/common";
import { clamp } from "@excalidraw/math";
import { resolveEmbed } from "./embeds";
import {
  getCornerRadius, getNonDeletedElements, getRenderElementWithPositionOverride,
  isElementInViewport, isIframeLikeElement, resolveElementRenderState,
  type AppState, type ExcalidrawElement,
} from "./upstream";

/** Source DOM geometry. The host retains initialized, offscreen content and owns activation. */
export function layoutEmbeds(
  elements: readonly ExcalidrawElement[],
  appState: AppState,
  options: { elementsPendingErasure?: ReadonlySet<string> } = {},
) {
  const live = getNonDeletedElements(elements), map = arrayToMap(live);
  const renderConfig = { elementsPendingErasure: new Set(options.elementsPendingErasure), pendingFlowchartNodes: null };
  const reduction = appState.openDialog?.name === "elementLinkSelector" ? DEFAULT_REDUCED_GLOBAL_ALPHA : 1;
  return live.filter(isIframeLikeElement).flatMap(element => {
    const resolution = resolveEmbed(element, appState.theme);
    if (resolution.status !== "ready") return [];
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
      resolution,
    }];
  });
}

export type EmbedPlan = ReturnType<typeof layoutEmbeds>[number];
