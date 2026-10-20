import { arrayToMap, toBrandedType, type EditorInterface } from "@excalidraw/common";
import { renderInteractiveScene } from "@excalidraw/excalidraw/renderer/interactiveScene";
import { snapScrollToDevicePixels } from "@excalidraw/excalidraw/renderer/helpers";
import type { InteractiveSceneRenderConfig, RenderableElementsMap } from "@excalidraw/excalidraw/scene/types";
import { EngineError } from "./protocol";
import type { RenderLayer } from "./render";
import {
  createVectorCanvas, getBoundTextElementId, getCommonBounds, getDefaultAppState,
  getNonDeletedElements, isElbowArrow, isElementInViewport, syncInvalidIndicesImmutable,
  type AppState, type ExcalidrawElement, type NonDeletedSceneElementsMap,
} from "./upstream";

let cached: { key: string; layer: RenderLayer | null } | undefined;

/** Source elbow controls, positioned against raw native scroll with device-pixel snapping baked in. */
export function renderLinearFeedback(
  elements: readonly ExcalidrawElement[], state: AppState, editorInterface: EditorInterface,
  pointer: { x: number; y: number } | null, scale = 1,
): RenderLayer | null {
  if (state.viewModeEnabled || !state.selectedLinearElement) return null;
  const selectedIds = Object.keys(state.selectedElementIds).filter(id => state.selectedElementIds[id]);
  if (selectedIds.length !== 1 || state.selectedLinearElement.elementId !== selectedIds[0]) return null;
  const arrow = elements.find(element => element.id === selectedIds[0] && !element.isDeleted);
  if (!arrow || !isElbowArrow(arrow)) return null;
  const textId = getBoundTextElementId(arrow);
  const text = textId ? elements.find(element => element.id === textId && !element.isDeleted) : null;
  // Elbow hover comes from selectedLinearElement, not raw pointer motion or unrelated scene objects.
  const key = JSON.stringify([arrow, text, state.selectedLinearElement, state.theme, state.zoom,
    state.scrollX, state.scrollY, state.width, state.height, scale, editorInterface,
    state.isBindingEnabled, !!state.newElement, !!state.multiElement]);
  if (cached?.key === key) return cached.layer;

  const map = arrayToMap(getNonDeletedElements([...syncInvalidIndicesImmutable(elements)!.values()]));
  const selected = map.get(arrow.id)!;
  const bounds = [...getCommonBounds([selected], map)];
  const hovered = !state.selectedLinearElement.isDragging && state.selectedLinearElement.segmentMidPointHoveredCoords;
  if (hovered) {
    bounds[0] = Math.min(bounds[0], hovered[0]); bounds[1] = Math.min(bounds[1], hovered[1]);
    bounds[2] = Math.max(bounds[2], hovered[0]); bounds[3] = Math.max(bounds[3], hovered[1]);
  }
  const snapped = snapScrollToDevicePixels(state, scale);
  const resolution = state.zoom.value * scale, margin = 32 * scale;
  const left = Math.max(0, Math.floor((bounds[0] + snapped.scrollX) * resolution - margin));
  const top = Math.max(0, Math.floor((bounds[1] + snapped.scrollY) * resolution - margin));
  const right = Math.min(Math.ceil(state.width * scale), Math.ceil((bounds[2] + snapped.scrollX) * resolution + margin));
  const bottom = Math.min(Math.ceil(state.height * scale), Math.ceil((bounds[3] + snapped.scrollY) * resolution + margin));
  if (right <= left || bottom <= top) {
    cached = { key, layer: null };
    return null;
  }
  const width = right - left, height = bottom - top;
  const canvas = createVectorCanvas(width, height);
  const host = new Proxy({ lastPointerMoveCoords: pointer }, { get(values, property) {
    if (property === "lastPointerMoveCoords") return values.lastPointerMoveCoords;
    throw new EngineError("UPSTREAM_HOST_CHANGED", `Linear feedback requires a new host property: ${String(property)}`);
  } });
  renderInteractiveScene({
    app: host as unknown as InteractiveSceneRenderConfig["app"],
    canvas: canvas as unknown as HTMLCanvasElement,
    elementsMap: toBrandedType<RenderableElementsMap>(map), allElementsMap: toBrandedType<NonDeletedSceneElementsMap>(map),
    visibleElements: isElementInViewport(selected, state.width, state.height, state, map) ? [selected] : [],
    selectedElements: [selected], scale, editorInterface, deltaTime: 0,
    appState: {
      ...getDefaultAppState(), theme: state.theme, zoom: state.zoom,
      scrollX: snapped.scrollX - left / resolution, scrollY: snapped.scrollY - top / resolution,
      width: width / scale, height: height / scale, offsetLeft: 0, offsetTop: 0,
      selectedElementIds: { [selected.id]: true }, selectedLinearElement: state.selectedLinearElement,
      isBindingEnabled: state.isBindingEnabled, newElement: state.newElement, multiElement: state.multiElement,
    },
    renderConfig: {
      selectionColor: state.theme === "dark" ? "#b4b0ff" : "#6965db",
      remoteSelectedElementIds: new Map(), remotePointerViewportCoords: new Map(),
      remotePointerUserStates: new Map(), remotePointerUsernames: new Map(), remotePointerButton: new Map(),
      lastViewportPosition: { x: 0, y: 0 }, renderScrollbars: false,
    },
    callback: () => {},
  });
  const layer: RenderLayer = { id: "cutboard-linear-feedback", version: Bun.hash(key).toString(16),
    x: left / resolution - state.scrollX, y: top / resolution - state.scrollY,
    width: width / resolution, height: height / resolution, svg: canvas.getContent().toString() };
  cached = { key, layer };
  return layer;
}
