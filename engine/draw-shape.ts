import { parseHTML } from "linkedom";
import { SVG_NS } from "@excalidraw/common";
import { AppDrawShape } from "@excalidraw/excalidraw/components/App.drawshape";
import { actionFinalize } from "@excalidraw/excalidraw/actions/actionFinalize";
import { snapScrollToDevicePixels } from "@excalidraw/excalidraw/renderer/helpers";
import type { AnimationScheduler } from "@excalidraw/excalidraw/renderer/animation";
import type { ActionResult } from "@excalidraw/excalidraw/actions/types";
import type { RenderLayer } from "./render";
import { EngineError } from "./protocol";
import { getFrameChildrenInsertionIndex, type AppState, type Scene } from "./upstream";

export type DrawShapeContext = { scene: Scene; state: AppState };
const svgDocument = parseHTML("<html></html>").document;

/** Actual source recognition, preview, insertion and connector binding in one scene. */
export class NativeDrawShape {
  private context: DrawShapeContext;
  private readonly controller: AppDrawShape;
  private readonly container = svgDocument.createElementNS(SVG_NS, "svg");
  private readonly frames = new Map<number, () => void>();
  private sequence = 0;
  private stopped = false;
  private readonly scheduler: AnimationScheduler = {
    requestAnimationFrame: callback => this.schedule(() => callback(performance.now())),
    cancelAnimationFrame: id => { this.frames.delete(id); },
    setTimeout: (handler, _timeout, ...args: unknown[]) => {
      if (typeof handler !== "function") throw new EngineError("UPSTREAM_HOST_CHANGED", "Draw-shape scheduler requires a callback");
      return this.schedule(() => Reflect.apply(handler, undefined, args));
    },
    clearTimeout: id => { if (id !== undefined) this.frames.delete(id); },
  };

  constructor(context: DrawShapeContext) {
    this.context = { ...context, state: { ...context.state, newElement: null } };
    const values = {
      get scene() { return native.context.scene; },
      get state() { return native.context.state; },
      get drawShape() { return native.controller; },
      ownerWindow: this.scheduler,
      setState: (update: Partial<AppState>) => { this.context.state = { ...this.context.state, ...update }; },
      focusContainer: () => {},
      isToolLocked: () => this.context.state.activeTool.locked,
      cursor: { applyForTool: () => {} },
      insertNewElement: (element: Parameters<Scene["insertElementsAtIndex"]>[0][number]) => {
        const scene = this.context.scene;
        scene.insertElementsAtIndex([element], element.frameId ? getFrameChildrenInsertionIndex(scene.getElementsIncludingDeleted(), element.frameId) : null);
      },
      actionManager: { executeAction: (action: typeof actionFinalize) => {
        if (action !== actionFinalize) throw new EngineError("UPSTREAM_HOST_CHANGED", "Draw-shape finalization action changed");
        this.performFinalize();
      } },
    };
    const native = this;
    this.app = new Proxy(values, { get(target, property, receiver) {
      if (!(property in target)) throw new EngineError("UPSTREAM_HOST_CHANGED", `Draw-shape requires ${String(property)}`);
      return Reflect.get(target, property, receiver);
    } }) as unknown as ConstructorParameters<typeof AppDrawShape>[0];
    const previous = Object.getOwnPropertyDescriptor(globalThis, "document");
    Object.defineProperty(globalThis, "document", { configurable: true, value: svgDocument });
    try { this.controller = new AppDrawShape(this.app); }
    finally { if (previous) Object.defineProperty(globalThis, "document", previous); else Reflect.deleteProperty(globalThis, "document"); }
    this.controller.trail.start(this.container as unknown as SVGSVGElement);
  }
  private readonly app: ConstructorParameters<typeof AppDrawShape>[0];

  private schedule(callback: () => void) { const id = ++this.sequence; this.frames.set(id, callback); return id; }
  private flush() {
    const frames = [...this.frames.values()]; this.frames.clear();
    for (const frame of frames) frame();
  }
  get pending() { return !this.stopped && this.controller.hasPendingGesture(); }
  get preview() { return this.pending ? this.context.state.newElement : null; }
  get points() { return this.controller.trail.getCurrentPoints(); }

  sync(context: DrawShapeContext) { this.context = { ...context, state: { ...context.state, newElement: this.preview } }; }
  private requireActive() {
    if (this.stopped) throw new EngineError("INVALID_INTERACTION", "This autoshape gesture has ended.");
  }
  start(x: number, y: number) {
    this.requireActive();
    this.controller.handlePointerDown({ lastCoords: { x, y } } as Parameters<AppDrawShape["handlePointerDown"]>[0]);
    this.flush();
  }
  move(x: number, y: number) { this.requireActive(); this.controller.handlePointerMove({ x, y }); this.flush(); }

  private performFinalize(): Exclude<ActionResult, false> {
    const result = actionFinalize.perform(this.context.scene.getElementsIncludingDeleted(), this.context.state, undefined, this.app);
    if (!result || result instanceof Promise) throw new EngineError("UPSTREAM_HOST_CHANGED", "Draw-shape finalization must remain synchronous");
    this.context.state = { ...this.context.state, ...result.appState };
    return result;
  }
  finish() {
    this.requireActive();
    try { return this.performFinalize(); }
    finally { this.cancel(); }
  }
  cancel() {
    if (this.stopped) return;
    this.controller.trail.clearTrails(); this.controller.stop(); this.frames.clear(); this.stopped = true;
  }

  layer(id: string, scale = 1): RenderLayer | null {
    if (!this.pending) return null;
    this.flush();
    const state = this.context.state, zoom = state.zoom.value;
    this.container.setAttribute("xmlns", SVG_NS);
    this.container.setAttribute("width", String(state.width)); this.container.setAttribute("height", String(state.height));
    this.container.setAttribute("viewBox", `0 0 ${state.width} ${state.height}`);
    const svg = this.container.outerHTML, snapped = snapScrollToDevicePixels(state, scale);
    return { id, version: Bun.hash(svg).toString(16), svg, x: -snapped.scrollX, y: -snapped.scrollY, width: state.width / zoom, height: state.height / zoom };
  }
}
