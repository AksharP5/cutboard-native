import { DEFAULT_COLLISION_THRESHOLD, type EditorInterface } from "@excalidraw/common";
import { AppArrowText } from "@excalidraw/excalidraw/components/App.arrowText";
import { AppText } from "@excalidraw/excalidraw/components/App.text";
import { AppTextTool, type Modifiers } from "@excalidraw/excalidraw/components/App.textTool";
import type { FrameNameBoundsCache } from "@excalidraw/excalidraw/types";
import type App from "@excalidraw/excalidraw/components/App";
import { EngineError } from "./protocol";
import {
  getContainingFrame, hasBoundingBox, hitElementBoundText, hitElementBoundingBox,
  hitElementItself, isCursorInFrame, isFrameClippable, isFrameLikeElement, isIframeLikeElement,
  isNonDeletedElement, isTextElement, pointFrom,
  type AppState, type ExcalidrawElement, type GlobalPoint, type NonDeletedExcalidrawElement,
} from "./upstream";

type HitOptions = { includeBoundTextElement?: boolean; includeLockedElements?: boolean };
type PositionOptions = (HitOptions | { allHitElements: readonly NonDeletedExcalidrawElement[] }) & { preferSelected?: boolean };
type HitHost = { editorInterface: EditorInterface; frameNameBounds?: FrameNameBoundsCache["get"] };
export type { TextToolTarget } from "@excalidraw/excalidraw/components/App.textTool";

function strictTextHost(values: Record<string, unknown>) {
  return new Proxy(values, { get(target, key) {
    if (Object.hasOwn(target, key)) return Reflect.get(target, key);
    throw new EngineError("UPSTREAM_HOST_CHANGED", `Text hit queries require a new host property: ${String(key)}`);
  } });
}

/** Native routing for App's hit queries; all shape geometry stays upstream. */
export class SceneHitTest {
  private readonly elements: NonDeletedExcalidrawElement[];
  private readonly elementsMap: Map<string, NonDeletedExcalidrawElement>;
  private text: AppText | null = null;
  private textTool: AppTextTool | null = null;
  private arrowText: AppArrowText | null = null;

  constructor(private readonly allElements: readonly ExcalidrawElement[], private readonly state: AppState, private readonly host: HitHost) {
    this.elements = this.allElements.filter(isNonDeletedElement);
    this.elementsMap = new Map(this.elements.map(element => [element.id, element]));
  }

  getElementHitThreshold(element: ExcalidrawElement) {
    return Math.max(element.strokeWidth / 2 + 0.1, 0.85 * DEFAULT_COLLISION_THRESHOLD / this.state.zoom.value);
  }

  getTextBindableContainerAtPosition(x: number, y: number) {
    return this.sourceText().getTextBindableContainerAtPosition(x, y);
  }

  getTextElementAtPosition(x: number, y: number) {
    return this.sourceText().getTextElementAtPosition(x, y);
  }

  isBoundTextGrabbable(element: NonDeletedExcalidrawElement, x: number, y: number) {
    if (!this.arrowText) {
      const app = strictTextHost({
        scene: strictTextHost({ getNonDeletedElementsMap: () => this.elementsMap }),
        getElementsAtPosition: (...args: Parameters<SceneHitTest["getElementsAtPosition"]>) => this.getElementsAtPosition(...args),
        hitElement: (...args: Parameters<SceneHitTest["hitElement"]>) => this.hitElement(...args),
      });
      this.arrowText = new AppArrowText(app as unknown as ConstructorParameters<typeof AppArrowText>[0]);
    }
    return this.arrowText.isBoundTextGrabbable(element, x, y);
  }

  getTextToolTarget(x: number, y: number, modifiers: Modifiers) {
    if (!this.textTool) {
      const values: Record<string, unknown> = {
        state: this.state, text: this.sourceText(),
        scene: strictTextHost({
          getNonDeletedElements: () => this.elements,
          getNonDeletedElementsMap: () => this.elementsMap,
          getElementIndex: (id: string) => this.allElements.findIndex(element => element.id === id),
        }),
        getElementAtPosition: (x: number, y: number, options?: PositionOptions) => this.getElementAtPosition(x, y, options),
      };
      const app = strictTextHost(values);
      values.arrowText = new AppArrowText(app as unknown as ConstructorParameters<typeof AppArrowText>[0]);
      this.textTool = new AppTextTool(app as unknown as ConstructorParameters<typeof AppTextTool>[0]);
    }
    return this.textTool.getTargetAt({ x, y }, modifiers);
  }

  private sourceText() {
    if (this.text) return this.text;
    const app = strictTextHost({
      state: this.state,
      scene: strictTextHost({ getNonDeletedElements: () => this.elements, getNonDeletedElementsMap: () => this.elementsMap }),
      isClippedByFrameAt: (x: number, y: number, element: ExcalidrawElement) => this.isClippedByFrameAt(x, y, element),
      getElementHitThreshold: (element: ExcalidrawElement) => this.getElementHitThreshold(element),
      getElementAtPosition: (x: number, y: number, options?: PositionOptions) => this.getElementAtPosition(x, y, options),
    });
    this.text = new AppText(app as unknown as ConstructorParameters<typeof AppText>[0], strictTextHost({}) as unknown as ConstructorParameters<typeof AppText>[1]);
    return this.text;
  }

  isClippedByFrameAt(x: number, y: number, element: ExcalidrawElement) {
    const frame = getContainingFrame(element, this.elementsMap);
    return !!frame && isNonDeletedElement(frame) && this.state.frameRendering.enabled && this.state.frameRendering.clip &&
      !isIframeLikeElement(element) && isFrameClippable(element, this.elementsMap) && !isCursorInFrame({ x, y }, frame, this.elementsMap);
  }

  hitElement(x: number, y: number, element: NonDeletedExcalidrawElement, considerBoundingBox = true) {
    const point = pointFrom<GlobalPoint>(x, y);
    if (considerBoundingBox && this.state.selectedElementIds[element.id] && hasBoundingBox([element], this.state, this.host.editorInterface) &&
      hitElementBoundingBox(point, element, this.elementsMap, this.getElementHitThreshold(element))) return true;
    if (hitElementBoundText(point, element, this.elementsMap)) return true;
    return hitElementItself({ point, element, elementsMap: this.elementsMap, threshold: this.getElementHitThreshold(element), frameNameBound: this.frameNameBounds(element) });
  }

  getElementsAtPosition(x: number, y: number, options: HitOptions = {}) {
    const hits: NonDeletedExcalidrawElement[] = [];
    const embeds: NonDeletedExcalidrawElement[] = [];
    for (const element of this.elements) {
      if (!options.includeLockedElements && element.locked || !options.includeBoundTextElement && isTextElement(element) && element.containerId) continue;
      if (!this.hitElement(x, y, element) || this.isClippedByFrameAt(x, y, element)) continue;
      (isIframeLikeElement(element) ? embeds : hits).push(element);
    }
    return hits.concat(embeds);
  }

  getElementAtPosition(x: number, y: number, options: PositionOptions = {}): NonDeletedExcalidrawElement | null {
    const hits = "allHitElements" in options ? options.allHitElements : this.getElementsAtPosition(x, y, options);
    if (hits.length < 2) return hits[0] ?? null;
    if (options.preferSelected) {
      for (let index = hits.length - 1; index >= 0; index--) if (this.state.selectedElementIds[hits[index]!.id]) return hits[index]!;
    }
    const top = hits[hits.length - 1]!;
    // The top selected bounding box yields to the figure beneath it.
    return hitElementItself({ point: pointFrom(x, y), element: top, elementsMap: this.elementsMap, threshold: this.getElementHitThreshold(top) / 2, frameNameBound: this.frameNameBounds(top) })
      ? top : hits[hits.length - 2]!;
  }

  /** Pinned App.getTopLayerFrameAtSceneCoords host policy; coordinates are already grid-aligned. */
  getTopLayerFrameAtSceneCoords(point: Parameters<App["getTopLayerFrameAtSceneCoords"]>[0], opts?: Parameters<App["getTopLayerFrameAtSceneCoords"]>[1]) {
    const frames = this.elements.filter(isFrameLikeElement).filter(frame => !frame.locked && isCursorInFrame(point, frame, this.elementsMap));
    const top = frames.at(-1);
    if (!top) return null;
    const hit = this.getElementsAtPosition(point.x, point.y, { includeLockedElements: true }).findLast(element => !opts?.excludeElementIds?.[element.id]);
    if (!hit || isFrameLikeElement(hit) && !hit.locked) return top;
    const hitIndex = this.allElements.findIndex(element => element.id === hit.id), frameIndex = this.allElements.findIndex(element => element.id === top.id);
    if (hitIndex !== -1 && frameIndex !== -1 && hitIndex <= frameIndex) return top;
    // A dragged child keeps its current frame underneath an occluding object.
    const current = opts?.currentFrameId ? frames.find(frame => frame.id === opts.currentFrameId) : null;
    if (current) return current;
    return hit.frameId ? frames.find(frame => frame.id === hit.frameId) ?? null : null;
  }

  private frameNameBounds(element: ExcalidrawElement) {
    // Browser frame-title bounds come from layout; the native host must supply
    // measured bounds before title hits can claim the same behavior.
    return isFrameLikeElement(element) ? this.host.frameNameBounds?.(element) ?? null : null;
  }
}
