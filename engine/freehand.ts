import { Emitter, viewportCoordsToSceneCoords } from "@excalidraw/common";
import type { EditorInterface } from "@excalidraw/common";
import type { AppClassProperties } from "@excalidraw/excalidraw/types";
import type { ActionResult } from "@excalidraw/excalidraw/actions/types";
import { actionFinalize } from "@excalidraw/excalidraw/actions/actionFinalize";
import { AppSelection } from "@excalidraw/excalidraw/components/App.selection";
import type { ExcalidrawFreeDrawElement, ExcalidrawFrameLikeElement, NonDeleted } from "@excalidraw/element/types";
import type { AppState, Scene, ExcalidrawElement, CaptureUpdateActionType } from "./upstream";
import { SceneHitTest } from "./hit";
import { EngineError } from "./protocol";
import { discardIncidentalFreehand } from "./touch-lifecycle.generated";
import { cancelFreehandPointer, cleanupFreehandPointer, detectPen, freehandStrokeWidth, insertFreehandElement, insertFreehandElements, moveFreehand, releaseFreehand, startFreehand } from "./freehand-lifecycle.generated";

export type FreehandEvent = Pick<PointerEvent, "clientX" | "clientY" | "pressure" | "type" | "timeStamp" | "button" | "altKey" | "shiftKey" | "ctrlKey" | "metaKey"> & { pointerType: "mouse" | "pen" | "touch"; pointerId?: number };
export type FreehandCanvasEvent = FreehandEvent & { nativeEvent: FreehandEvent };
type StateUpdate = Partial<AppState> | ((previous: AppState) => Partial<AppState>);

/** Typed host for the generated App branches and the actual source finalize action. */
export class NativeFreehand {
  readonly missingPointerEventCleanupEmitter = new Emitter<[FreehandEvent | null]>();
  readonly pan = { end: () => this.contacts?.endPan() };
  readonly host = { runPendingPointerUp() {} };
  removePointer(event: FreehandEvent) { this.contacts?.remove(event); }
  readonly maybeCleanupAfterMissingPointerUp = cleanupFreehandPointer;
  readonly insertNewElements = insertFreehandElements;
  readonly insertNewElement = insertFreehandElement;
  readonly getCurrentItemStrokeWidth = freehandStrokeWidth;
  private readonly app: AppClassProperties;
  private elementId: string | null = null;
  private downUpdates: StateUpdate[] | null = null;
  result: Exclude<ActionResult, false> | null = null;

  constructor(public scene: Scene, public state: AppState, private readonly editorInterface: EditorInterface, private readonly contacts?: { remove: (event: FreehandEvent) => void; endPan: () => void }) {
    const native = this;
    const values = {
      get scene() { return native.scene; },
      get state() { return native.state; },
      setState: (update: StateUpdate) => this.setState(update),
      finishImageCropping: () => this.setState({ croppingElementId: null }),
      focusContainer() {},
      drawShape: { hasPendingGesture: () => false },
      isToolLocked: () => this.state.activeTool.locked,
      cursor: { applyForTool() {} },
    };
    this.app = new Proxy(values, { get(target, key, receiver) {
      if (!(key in target)) throw new EngineError("UPSTREAM_HOST_CHANGED", `Freehand finalization requires ${String(key)}`);
      return Reflect.get(target, key, receiver);
    } }) as unknown as AppClassProperties;
  }

  readonly actionManager = { executeAction: (action: typeof actionFinalize) => {
    if (action !== actionFinalize) throw new EngineError("UPSTREAM_HOST_CHANGED", "Freehand finalization action changed");
    const result = action.perform(this.scene.getElementsIncludingDeleted(), this.state, undefined, this.app);
    if (!result || result instanceof Promise) throw new EngineError("UPSTREAM_HOST_CHANGED", "Freehand finalization must remain synchronous");
    if (result.elements) this.scene.replaceAllElements(result.elements);
    this.setState(result.appState ?? {});
    this.result = result;
  } };

  setState(update: StateUpdate) {
    if (this.downUpdates) { this.downUpdates.push(update); return; }
    const patch = typeof update === "function" ? update(this.state) : update;
    this.state = { ...this.state, ...patch };
  }
  updateScene(update: { elements?: readonly ExcalidrawElement[]; appState: Partial<AppState>; captureUpdate: CaptureUpdateActionType }) {
    if (update.elements) this.scene.replaceAllElements(update.elements);
    this.setState(update.appState);
  }
  cleanupForTouch(event: FreehandEvent) {
    this.downUpdates = [];
    try {
      this.maybeCleanupAfterMissingPointerUp(event);
      discardIncidentalFreehand.call(this, event);
    } finally {
      const updates = this.downUpdates; this.downUpdates = null;
      for (const update of updates) this.setState(update);
    }
  }
  updateFrameToHighlight(frame: NonDeleted<ExcalidrawFrameLikeElement> | null) { this.setState({ frameToHighlight: frame }); }
  getTopLayerFrameAtSceneCoords(point: { x: number; y: number }) {
    return new SceneHitTest(this.scene.getElementsIncludingDeleted(), this.state, { editorInterface: this.editorInterface }).getTopLayerFrameAtSceneCoords(point);
  }
  sync(scene: Scene, state: AppState) {
    this.scene = scene;
    this.state = { ...state, newElement: this.element() };
  }
  private element(): NonDeleted<ExcalidrawFreeDrawElement> {
    const element = this.elementId && this.scene.getNonDeletedElement(this.elementId);
    if (!element || element.type !== "freedraw") throw new EngineError("INVALID_INTERACTION", "The active freehand element is missing");
    return element;
  }
  start(event: FreehandEvent) {
    const origin = viewportCoordsToSceneCoords(event, this.state);
    // React batches the down handler. First-pen detection changes the default
    // for the next stroke; this stroke still reads the pre-event variability.
    this.downUpdates = [];
    detectPen.call(this, event);
    new AppSelection(this.app as unknown as ConstructorParameters<typeof AppSelection>[0]).clear();
    startFreehand.call(this, { ...event, nativeEvent: event }, { origin });
    const updates = this.downUpdates; this.downUpdates = null;
    for (const update of updates) this.setState(update);
    this.elementId = this.state.newElement!.id;
    return this.element();
  }
  private assertGeometry() {
    const element = this.element(), last = element.points.at(-1)!;
    if (![element.x, element.y, element.width, element.height, ...last].every(Number.isFinite)) throw new EngineError("INVALID_PARAMS", "Freehand geometry exceeded the finite numeric range.");
  }
  move(event: FreehandEvent) { moveFreehand.call(this, event, this.element()); this.assertGeometry(); }
  release(event: FreehandEvent) { releaseFreehand.call(this, event, this.element()); this.assertGeometry(); }
  cancelPointer(event: FreehandEvent) { cancelFreehandPointer.call(this, { ...event, nativeEvent: event }); }
  dispose() { this.missingPointerEventCleanupEmitter.clear(); }
}
