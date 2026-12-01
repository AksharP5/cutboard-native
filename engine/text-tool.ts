import { AppText } from "@excalidraw/excalidraw/components/App.text";
import { AppTextTool } from "@excalidraw/excalidraw/components/App.textTool";
import { actionTextAutoResize } from "@excalidraw/excalidraw/actions/actionTextAutoResize";
import { AppArrowText } from "@excalidraw/excalidraw/components/App.arrowText";
import { getFontString, getGridPoint, getStrokeWidthByKey, sceneCoordsToViewportCoords, type EditorInterface } from "@excalidraw/common";
import { SnapCache, getReferenceSnapPoints, getVisibleGaps, isSnappingEnabled, snapNewElement } from "@excalidraw/excalidraw/snapping";
import type { NullableGridSize, PointerDownState } from "@excalidraw/excalidraw/types";
import { SceneHitTest } from "./hit";
import { EngineError } from "./protocol";
import { Scene, dragNewElement, getFrameChildrenInsertionIndex, getMinTextElementWidth, isTextElement, nativeFonts, renderEnvironment, type AppState, type ExcalidrawElement } from "./upstream";

type Pointer = { pointerType?: "mouse" | "pen" | "touch"; x: number; y: number; ctrl?: boolean; alt?: boolean; shift?: boolean };
type EditRequest = { elementId: string; options: Parameters<AppText["handleTextWysiwyg"]>[1] };
function strictHost(values: Record<string, unknown>) {
  return new Proxy(values, { get(target, key) {
    if (Object.hasOwn(target, key)) return Reflect.get(target, key);
    throw new EngineError("UPSTREAM_HOST_CHANGED", `Text tool requires a new native host property: ${String(key)}`);
  } });
}

/** Hover uses source queries without constructing a Scene that could repair saved indices. */
export function resolveTextHover(elements: readonly ExcalidrawElement[], state: AppState, editorInterface: EditorInterface,
  input: { point: Pointer } | { pointer: Pick<PointerEvent, "clientX" | "clientY" | "pointerType">; modifiers: Parameters<AppTextTool["refresh"]>[0] }) {
  let query: SceneHitTest | null = null;
  const host = strictHost({
    get state() { return state; },
    setState: (update: Partial<AppState>) => { state = { ...state, ...update }; query = null; },
    lastPointerMoveEvent: "pointer" in input ? input.pointer : null,
    pan: { isNavigating: () => false }, cursor: { set: () => {} },
  }) as unknown as ConstructorParameters<typeof AppTextTool>[0];
  const tool = new AppTextTool(host);
  tool.getTargetAt = (point, modifiers) => {
    query ??= new SceneHitTest(elements, state, { editorInterface });
    return query.getTextToolTarget(point.x, point.y, modifiers);
  };
  if ("pointer" in input) tool.refresh(input.modifiers);
  else tool.updateHover(input.point, { ctrlKey: !!input.point.ctrl, metaKey: !!input.point.ctrl });
  return state.textToolHover;
}

/** A source text-tool press; the document owns cancellation and its eventual edit lease. */
export class NativeTextTool {
  readonly scene: Scene;
  state: AppState;
  edit: EditRequest | null = null;
  private readonly tool: AppTextTool;
  private readonly text: AppText;
  private readonly arrowText: AppArrowText;
  private readonly pointer: PointerDownState;
  private readonly host: ConstructorParameters<typeof AppTextTool>[0];
  private hoverPointer: Pick<PointerEvent, "clientX" | "clientY" | "pointerType"> | null = null;
  private hitQuery: { state: AppState; sceneNonce: ReturnType<Scene["getSceneNonce"]>; query: SceneHitTest } | null = null;

  constructor(elements: readonly ExcalidrawElement[], state: AppState, point: Pointer, private readonly editorInterface: EditorInterface) {
    this.scene = new Scene(elements, { skipValidation: true });
    this.state = { ...state, newElement: null, originSnapOffset: null };
    const [x, y] = getGridPoint(point.x, point.y, point.ctrl ? null : this.gridSize());
    this.pointer = strictHost({ origin: { x: point.x, y: point.y }, originInGrid: { x, y }, lastCoords: { x: point.x, y: point.y } }) as unknown as PointerDownState;
    const controller = this;
    const values: Record<string, unknown> = {
      get state() { return controller.state; }, scene: this.scene, props: {}, editorInterface, fonts: nativeFonts,
      renderEnvironment: renderEnvironment(),
      setState: (update: Partial<AppState> | ((state: AppState) => Partial<AppState> | null), callback?: () => void) => {
        const patch = typeof update === "function" ? update(this.state) : update;
        if (patch) this.state = { ...this.state, ...patch };
        callback?.();
      },
      isToolLocked: () => this.state.activeTool.locked,
      cursor: { reset: () => {}, set: () => {} },
      pan: { isNavigating: () => false },
      get lastPointerMoveEvent() { return controller.hoverPointer; },
      getEffectiveGridSize: () => this.gridSize(),
      getCurrentItemStrokeWidth: (type: ExcalidrawElement["type"]) => getStrokeWidthByKey(type, this.state.currentItemStrokeWidthKey),
      getElementAtPosition: (...args: Parameters<SceneHitTest["getElementAtPosition"]>) => this.query().getElementAtPosition(...args),
      getElementHitThreshold: (...args: Parameters<SceneHitTest["getElementHitThreshold"]>) => this.query().getElementHitThreshold(...args),
      isClippedByFrameAt: (...args: Parameters<SceneHitTest["isClippedByFrameAt"]>) => this.query().isClippedByFrameAt(...args),
      getTopLayerFrameAtSceneCoords: (...args: Parameters<SceneHitTest["getTopLayerFrameAtSceneCoords"]>) => this.query().getTopLayerFrameAtSceneCoords(...args),
      insertNewElement: (element: ExcalidrawElement) => this.scene.insertElementsAtIndex([element], element.frameId ? getFrameChildrenInsertionIndex(this.scene.getElementsIncludingDeleted(), element.frameId) : null),
      maybeDragNewGenericElement: (_pointer: PointerDownState, event: PointerEvent) => this.drag(event),
    };
    const host = strictHost(values) as unknown as ConstructorParameters<typeof AppTextTool>[0];
    this.host = host;
    this.text = new AppText(host, { getContainer: () => null, getStylesPanelMode: () => "full" });
    this.text.handleTextWysiwyg = (element, options) => { this.edit = { elementId: element.id, options }; };
    this.arrowText = new AppArrowText(host);
    values.text = this.text; values.arrowText = this.arrowText;
    this.tool = new AppTextTool(host);
  }
  private gridSize() { return (this.state.gridModeEnabled ? this.state.gridSize : null) as NullableGridSize; }
  private query() {
    const sceneNonce = this.scene.getSceneNonce();
    if (!this.hitQuery || this.hitQuery.state !== this.state || this.hitQuery.sceneNonce !== sceneNonce) {
      this.hitQuery = { state: this.state, sceneNonce,
        query: new SceneHitTest(this.scene.getElementsIncludingDeleted(), this.state, { editorInterface: this.editorInterface }),
      };
    }
    return this.hitQuery.query;
  }
  private withHitQuery(operation: () => void) {
    // Source callbacks query once per element; retain their lookup only for this operation.
    try { operation(); } finally { this.hitQuery = null; }
  }
  private event(point: Pointer, type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel") {
    const cursor = sceneCoordsToViewportCoords({ sceneX: point.x, sceneY: point.y }, this.state);
    return { type, pointerType: point.pointerType ?? "mouse", clientX: cursor.x, clientY: cursor.y, ctrlKey: !!point.ctrl, metaKey: !!point.ctrl, shiftKey: !!point.shift, altKey: !!point.alt } as PointerEvent;
  }
  syncView(state: AppState) {
    const { width, height, offsetLeft, offsetTop, zoom, scrollX, scrollY, gridSize, gridModeEnabled, isBindingEnabled } = state;
    this.state = { ...this.state, width, height, offsetLeft, offsetTop, zoom, scrollX, scrollY, gridSize, gridModeEnabled, isBindingEnabled };
  }
  down(point: Pointer) {
    this.withHitQuery(() => this.tool.handlePointerDown(this.event(point, "pointerdown") as unknown as Parameters<AppTextTool["handlePointerDown"]>[0], this.pointer));
  }
  move(point: Pointer) {
    this.pointer.lastCoords.x = point.x; this.pointer.lastCoords.y = point.y;
    const event = this.event(point, "pointermove");
    this.withHitQuery(() => { if (!this.tool.handlePointerMove(event, this.pointer)) this.drag(event); });
  }
  up(point: Pointer, type: "pointerdown" | "pointerup" | "pointercancel" = "pointerup") {
    this.withHitQuery(() => {
      this.tool.handlePointerUp(this.event(point, type), this.pointer);
      const element = this.state.newElement;
      if (element && isTextElement(element) && !this.edit) {
        const minWidth = getMinTextElementWidth(getFontString(element), element.lineHeight, renderEnvironment());
        if (element.width < minWidth) this.scene.mutateElement(element, { autoResize: true });
        this.text.handleTextWysiwyg(element, { isExistingElement: true });
      }
    });
  }
  hover(point: Pointer) { this.withHitQuery(() => { this.tool.updateHover(point, this.event(point, "pointermove")); }); }
  refresh(pointer: NonNullable<NativeTextTool["hoverPointer"]>, modifiers: Parameters<AppTextTool["refresh"]>[0]) {
    this.hoverPointer = pointer;
    this.withHitQuery(() => this.tool.refresh(modifiers));
  }
  cancel() { this.tool.cancel(); this.tool.clearHover(); }
  private drag(event: PointerEvent) {
    const element = this.state.newElement;
    if (!element || !isTextElement(element)) return;
    const pointer = this.pointer.lastCoords;
    if (this.arrowText.maybeDragNewText(element, pointer)) return;
    const [x, y] = getGridPoint(pointer.x, pointer.y, event.ctrlKey ? null : this.gridSize());
    const app = this.host;
    const elements = this.scene.getNonDeletedElements(), map = this.scene.getNonDeletedElementsMap();
    if (isSnappingEnabled({ event, app, selectedElements: [element] })) {
      if (!SnapCache.getReferenceSnapPoints()) SnapCache.setReferenceSnapPoints(getReferenceSnapPoints(elements, [element], this.state, map));
      if (!SnapCache.getVisibleGaps()) SnapCache.setVisibleGaps(getVisibleGaps(elements, [element], this.state, map));
    }
    const origin = this.pointer.originInGrid;
    const snapped = snapNewElement(element, app, event, origin, { x: x - origin.x, y: y - origin.y }, map);
    this.state = { ...this.state, snapLines: snapped.snapLines };
    dragNewElement({ newElement: element, elementType: this.state.activeTool.type, originX: origin.x, originY: origin.y,
      x: x + snapped.snapOffset.x, y: y + snapped.snapOffset.y, width: Math.abs(x - origin.x), height: Math.abs(y - origin.y),
      shouldMaintainAspectRatio: !!event.shiftKey, shouldResizeFromCenter: !!event.altKey, zoom: this.state.zoom.value,
      scene: this.scene, renderEnvironment: renderEnvironment(), originOffset: this.state.originSnapOffset,
    });
  }
}

/** Resolve the source handle before a canvas click deselects or submits its text. */
export function textAutoResizeRequest(scene: Scene, state: AppState, point: { x: number; y: number }, editorInterface: EditorInterface) {
  let target: Parameters<AppText["handleTextWysiwyg"]>[0] | null = null;
  const host = strictHost({ state, scene, editorInterface, cursor: { reset: () => {} },
    actionManager: { executeAction: (action: typeof actionTextAutoResize, _source: string, element: Parameters<AppText["handleTextWysiwyg"]>[0]) => {
      if (action !== actionTextAutoResize) throw new EngineError("UPSTREAM_HOST_CHANGED", "The source text handle requested an unsupported action.");
      target = element;
    } },
  }) as unknown as ConstructorParameters<typeof AppText>[0];
  new AppText(host, { getContainer: () => null, getStylesPanelMode: () => "full" }).handleTextAutoResizeHandlePointerDown(scene.getSelectedElements(state), point);
  return target;
}
