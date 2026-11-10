import { clamp, pointFrom, pointRotateRads, round } from "@excalidraw/math";
import { getAtomicUnits, getElementsInAtomicUnit, moveElement } from "@excalidraw/excalidraw/components/Stats/utils";
import { frameAndChildrenSelectedTogether, getCommonBounds, getFlipAdjustedCropPosition, getUncroppedWidthAndHeight, isImageElement, isTextElement, renderEnvironment } from "./upstream";
import { EngineError } from "./protocol";
import type { AppState, ElementsMap, ExcalidrawElement, NonDeletedExcalidrawElement, Scene } from "./upstream";

const topLeft = (element: ExcalidrawElement) => pointRotateRads(
  pointFrom(element.x, element.y),
  pointFrom(element.x + element.width / 2, element.y + element.height / 2),
  element.angle,
);

/** Values shown by the pinned position and dimension inputs, including crop mode. */
export function inspectorPosition(elements: readonly ExcalidrawElement[], elementsMap: ElementsMap, state: AppState) {
  if (frameAndChildrenSelectedTogether(elements)) return null;
  if (!elements.length) return { x: null, y: null, width: null, height: null };
  if (elements.length === 1) {
    const element = elements[0]!;
    const crop = state.croppingElementId === element.id && isImageElement(element) && element.crop
      ? getFlipAdjustedCropPosition(element) : null;
    const [x, y] = crop ? [crop.x, crop.y] : topLeft(element);
    let width = element.width, height = element.height;
    if (crop && isImageElement(element) && element.crop) {
      const uncropped = getUncroppedWidthAndHeight(element);
      width = element.crop.width * (uncropped.width / element.crop.naturalWidth);
      height = element.crop.height * (uncropped.height / element.crop.naturalHeight);
    }
    return { x: round(x, 2), y: round(y, 2), width: round(width, 2), height: round(height, 2) };
  }
  const positions = getAtomicUnits(elements, state).flatMap(unit => {
    const members = getElementsInAtomicUnit(unit, elementsMap).map(member => member.latest);
    if (!members.length) return [];
    const bounds = members.length > 1 ? getCommonBounds(members) : null;
    const [x, y] = bounds ?? topLeft(members[0]!);
    return [{ x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100,
      width: Math.round((bounds ? bounds[2] - bounds[0] : members[0]!.width) * 100) / 100,
      height: Math.round((bounds ? bounds[3] - bounds[1] : members[0]!.height) * 100) / 100 }];
  });
  const common = (property: "x" | "y" | "width" | "height") => positions.length && positions.every(position => position[property] === positions[0]![property]) ? positions[0]![property] : null;
  return {
    x: common("x"), y: common("y"), width: common("width"), height: common("height"),
  };
}

/** Source group bounds are reused across viewport-only snapshots, like MultiPosition's useMemo. */
export class InspectorPosition {
  private elements: { element: ExcalidrawElement; version: number; nonce: number }[] = [];
  private groups: string[] = [];
  private croppingElementId: AppState["croppingElementId"] = null;
  private value: ReturnType<typeof inspectorPosition> | undefined;

  read(elements: readonly ExcalidrawElement[], elementsMap: ElementsMap, state: AppState) {
    const groups = Object.entries(state.selectedGroupIds).filter(([, selected]) => selected).map(([id]) => id);
    if (this.value !== undefined && state.croppingElementId === this.croppingElementId
      && groups.length === this.groups.length && groups.every((id, index) => id === this.groups[index])
      && elements.length === this.elements.length && elements.every((element, index) => {
        const previous = this.elements[index]!;
        return element === previous.element && element.version === previous.version && element.versionNonce === previous.nonce;
      })) return this.value;
    this.elements = elements.map(element => ({ element, version: element.version, nonce: element.versionNonce }));
    this.groups = groups;
    this.croppingElementId = state.croppingElementId;
    this.value = inspectorPosition(elements, elementsMap, state);
    return this.value;
  }
}

/** Numeric nextValue orchestration from Position/MultiPosition; source helpers own movement. */
export function setPosition(scene: Scene, elements: readonly NonDeletedExcalidrawElement[], state: AppState, property: "x" | "y", value: number) {
  if (!elements.length) return;
  if (frameAndChildrenSelectedTogether(elements)) throw new EngineError("INVALID_PARAMS", "Numeric position is unavailable when a frame and its children are selected together.");
  if (elements.length === 1 && state.croppingElementId === elements[0]!.id) {
    const image = elements[0]!;
    if (!isImageElement(image) || !image.crop) return;
    const { width, height } = getUncroppedWidthAndHeight(image), crop = image.crop;
    const next = property === "x"
      ? { ...crop, x: clamp(image.scale[0] === -1 ? crop.naturalWidth - value * (crop.naturalWidth / width) - crop.width : value * (crop.naturalWidth / width), 0, crop.naturalWidth - crop.width) }
      : { ...crop, y: clamp(value * (crop.naturalHeight / height), 0, crop.naturalHeight - crop.height) };
    scene.mutateElement(image, { crop: next });
    return;
  }
  const originalMap = structuredClone(scene.getNonDeletedElementsMap());
  const originalElements = elements.map(element => originalMap.get(element.id)!);
  const environment = renderEnvironment();
  if (originalElements.length === 1) {
    const original = originalElements[0]!;
    const [x, y] = topLeft(original);
    moveElement(property === "x" ? value : x, property === "y" ? value : y, original, scene, state, originalMap, true, environment);
    return;
  }
  const elementsMap = scene.getNonDeletedElementsMap();
  for (const unit of getAtomicUnits(originalElements, state)) {
    const members = getElementsInAtomicUnit(unit, elementsMap, originalMap);
    if (members.length > 1) {
      const [x, y] = getCommonBounds(members.map(member => member.latest));
      const [originalX, originalY] = getCommonBounds(members.map(member => member.original));
      const dx = (property === "x" ? value : x) - originalX, dy = (property === "y" ? value : y) - originalY;
      for (const { original, latest } of members) {
        if (isTextElement(latest) && latest.containerId) continue;
        const [left, top] = topLeft(latest);
        moveElement(left + dx, top + dy, original, scene, state, originalMap, false, environment);
      }
    } else if (members[0]) {
      const original = members[0].original, [x, y] = topLeft(original);
      moveElement(property === "x" ? value : x, property === "y" ? value : y, original, scene, state, originalMap, false, environment);
    }
  }
  scene.triggerUpdate();
}
