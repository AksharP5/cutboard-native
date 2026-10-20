import { arrayToMap, toBrandedType, type EditorInterface } from "@excalidraw/common";
import { renderInteractiveScene } from "@excalidraw/excalidraw/renderer/interactiveScene";
import type { InteractiveSceneRenderConfig, RenderableElementsMap } from "@excalidraw/excalidraw/scene/types";
import { getTextAutoResizeHandle } from "@excalidraw/excalidraw/textAutoResizeHandle";
import { EngineError } from "./protocol";
import type { RenderLayer } from "./render";
import {
  LinearElementEditor, createVectorCanvas, getBoundTextElement, getCommonBounds,
  getContainerElement, getDefaultAppState, getNonDeletedElements, getTextElementWithAccuratePosition,
  isArrowElement, isBindableElement, isNonDeletedElement, isTextElement, syncInvalidIndices, type AppState, type ExcalidrawElement, type NonDeletedSceneElementsMap,
} from "./upstream";

let cached: { key: string; layer: RenderLayer } | undefined;

/** Bounded native SVG of the source text tool's boxes, shape outlines and arrow anchors. */
export function renderTextFeedback(
  elements: readonly ExcalidrawElement[], state: AppState, editorInterface: EditorInterface,
  pointer: { x: number; y: number } | null,
): RenderLayer | null {
  if (state.viewModeEnabled) return null;
  const editing = state.editingTextElement && !state.editingTextElement.autoResize ? state.editingTextElement : null;
  const hover = state.textToolHover;
  const selectedIds = Object.keys(state.selectedElementIds).filter(id => state.selectedElementIds[id]);
  const selected = selectedIds.length === 1 ? elements.find(element => element.id === selectedIds[0] && !element.isDeleted) : null;
  const selectedText = selected && isNonDeletedElement(selected) && isTextElement(selected) && !selected.autoResize ? selected : null;
  if (!editing && !hover && !selectedText) return null;
  const live = getNonDeletedElements(elements), map = arrayToMap(syncInvalidIndices(live));
  const hovered = hover ? map.get(hover.elementId) : null;
  const zoom = state.zoom.value;
  const boxes: (readonly number[])[] = [];
  if (editing) boxes.push(getCommonBounds([editing], map));
  const activeText = editing ?? selectedText;
  const handle = activeText && getTextAutoResizeHandle(activeText, zoom, editorInterface.formFactor);
  if (handle) boxes.push([
    Math.min(handle.start[0], handle.end[0]), Math.min(handle.start[1], handle.end[1]),
    Math.max(handle.start[0], handle.end[0]), Math.max(handle.start[1], handle.end[1]),
  ]);
  if (hovered) {
    if (hover?.type === "arrow" && isArrowElement(hovered)) {
      const anchor = hover.anchor === "label" ? LinearElementEditor.getBoundTextElementCenter(hovered, map)
        : LinearElementEditor.getPointAtIndexGlobalCoordinates(hovered, hover.anchor === "start" ? 0 : -1, map);
      boxes.push([anchor[0], anchor[1], anchor[0], anchor[1]]);
    } else if (hover?.type === "text" && isTextElement(hovered)) {
      boxes.push(getCommonBounds([getTextElementWithAccuratePosition(hovered, map)], map));
    } else if (hover?.type === "container" && isBindableElement(hovered)) {
      boxes.push(getCommonBounds([hovered], map));
    }
  }
  if (!boxes.length) return null;
  const bounds = [Math.min(...boxes.map(box => box[0]!)), Math.min(...boxes.map(box => box[1]!)),
    Math.max(...boxes.map(box => box[2]!)), Math.max(...boxes.map(box => box[3]!))];
  const margin = 32;
  const left = Math.max(Math.floor(bounds[0]! * zoom - margin), Math.floor(-state.scrollX * zoom));
  const top = Math.max(Math.floor(bounds[1]! * zoom - margin), Math.floor(-state.scrollY * zoom));
  const right = Math.min(Math.ceil(bounds[2]! * zoom + margin), Math.ceil(-state.scrollX * zoom + state.width));
  const bottom = Math.min(Math.ceil(bounds[3]! * zoom + margin), Math.ceil(-state.scrollY * zoom + state.height));
  if (right <= left || bottom <= top) return null;
  const x = left / zoom, y = top / zoom, width = right - left, height = bottom - top;
  const targets = [editing, selectedText, hovered].filter(element => element != null);
  const dependencies = targets.map(target => [target, isTextElement(target) ? getContainerElement(target, map) : null,
    target.frameId ? map.get(target.frameId) : null, getBoundTextElement(target, map)]);
  const key = JSON.stringify([dependencies, hover, !!editing,
    zoom, state.theme, editorInterface.formFactor, state.gridModeEnabled, state.isMidpointSnappingEnabled,
    state.currentItemArrowType, hover?.type === "container" ? pointer : null, x, y, width, height]);
  if (cached?.key === key) return cached.layer;
  const canvas = createVectorCanvas(width, height);
  const host = new Proxy({ lastPointerMoveCoords: pointer }, { get(values, property) {
    if (property === "lastPointerMoveCoords") return values.lastPointerMoveCoords;
    throw new EngineError("UPSTREAM_HOST_CHANGED", `Text feedback requires a new host property: ${String(property)}`);
  } });
  renderInteractiveScene({
    app: host as unknown as InteractiveSceneRenderConfig["app"],
    canvas: canvas as unknown as HTMLCanvasElement,
    elementsMap: toBrandedType<RenderableElementsMap>(map), allElementsMap: toBrandedType<NonDeletedSceneElementsMap>(map),
    visibleElements: [], selectedElements: selectedText ? [selectedText] : [], scale: 1, editorInterface, deltaTime: 0,
    appState: {
      ...getDefaultAppState(), theme: state.theme, zoom: state.zoom, scrollX: -x, scrollY: -y,
      width, height, offsetLeft: 0, offsetTop: 0, editingTextElement: editing, textToolHover: hover,
      // Ordinary selection borders/handles are already painted by the native canvas.
      newElement: state.newElement ?? selectedText,
      gridModeEnabled: state.gridModeEnabled, isMidpointSnappingEnabled: state.isMidpointSnappingEnabled,
      currentItemArrowType: state.currentItemArrowType,
    },
    renderConfig: {
      selectionColor: state.theme === "dark" ? "#b4b0ff" : "#6965db",
      remoteSelectedElementIds: new Map(), remotePointerViewportCoords: new Map(),
      remotePointerUserStates: new Map(), remotePointerUsernames: new Map(), remotePointerButton: new Map(),
      lastViewportPosition: { x: 0, y: 0 }, renderScrollbars: false,
    },
    callback: () => {},
  });
  const layer: RenderLayer = { id: "cutboard-text-feedback", version: Bun.hash(key).toString(16),
    x, y, width: width / zoom, height: height / zoom, svg: canvas.getContent().toString() };
  cached = { key, layer };
  return layer;
}
