import { SMALLEST_DELTA } from "@excalidraw/excalidraw/components/Stats/utils";
import type { AppClassProperties } from "@excalidraw/excalidraw/types";
import { changeMultipleDimensions, changeSingleDimension } from "./dimension-lifecycle.generated";
import { EngineError } from "./protocol";
import { deepCopyElement, frameAndChildrenSelectedTogether, isLinearElement, isTextElement } from "./upstream";
import type { AppState, NonDeletedExcalidrawElement, Scene } from "./upstream";

/** Typed Stats input entry, with the pinned source callbacks owning every resize. */
export function setDimension(scene: Scene, elements: readonly NonDeletedExcalidrawElement[], state: AppState, property: "width" | "height", value: number, app: AppClassProperties, displayed: number | null): void {
  if (!elements.length) return;
  if (frameAndChildrenSelectedTogether(elements)) throw new EngineError("INVALID_PARAMS", "Numeric dimensions are unavailable when a frame and its children are selected together.");
  const nextValue = Number(value.toFixed(2));
  if (typeof displayed === "number" && Math.abs(nextValue - displayed) < SMALLEST_DELTA) return;
  const originalElementsMap = new Map(scene.getNonDeletedElements().map(element => [element.id, deepCopyElement(element)]));
  const unsupportedUpdate = () => { throw new EngineError("UPSTREAM_HOST_CHANGED", "Numeric dimension input requested an unsupported host update."); };
  const callback = elements.length === 1 ? changeSingleDimension : changeMultipleDimensions;
  callback({
    accumulatedChange: 0, instantChange: 0, originalElements: elements, originalElementsMap,
    shouldKeepAspectRatio: false, shouldChangeByStepSize: false, scene, nextValue, property,
    originalAppState: state, setInputValue: unsupportedUpdate, app, setAppState: unsupportedUpdate,
  });
  // Degenerate source groups can divide by zero; reject before the transaction commits.
  for (const element of scene.getNonDeletedElements()) {
    const original = originalElementsMap.get(element.id);
    if (original?.version === element.version && original.versionNonce === element.versionNonce) continue;
    if (![element.x, element.y, element.width, element.height, element.angle].every(Number.isFinite)
      || isTextElement(element) && ![element.fontSize, element.lineHeight].every(Number.isFinite)
      || (isLinearElement(element) || element.type === "freedraw") && !element.points.every(point => point.every(Number.isFinite))) {
      throw new EngineError("INVALID_PARAMS", "This size would produce non-finite element geometry.");
    }
  }
}
