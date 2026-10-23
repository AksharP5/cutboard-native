import { debounce } from "@excalidraw/common";
import { AppViewport } from "@excalidraw/excalidraw/components/App.viewport";
import { AppPan } from "@excalidraw/excalidraw/components/App.pan";
import { AppSelection } from "@excalidraw/excalidraw/components/App.selection";
import type { AppProps, AppState, Gesture } from "@excalidraw/excalidraw/types";
import type { FreehandEvent } from "./freehand";
import { EngineError } from "./protocol";
import { createTouchLifecycle, isActiveToolPointerCapturing } from "./touch-lifecycle.generated";

export type ContactEvent = FreehandEvent & { pointerId: number };
export type TouchEventInput = { touches: readonly Pick<PointerEvent, "clientX" | "clientY">[] };
type StateUpdate = Partial<AppState> | null | ((state: AppState, props: AppProps) => Partial<AppState> | null);
type Listener = (event: ContactEvent) => void;

/** Per-document source gesture, viewport and pan controllers. Transport leases live in DocumentStore. */
export class NativeTouch {
  readonly gesture: Gesture = { pointers: new Map(), lastCenter: null, initialDistance: null, initialScale: null };
  readonly viewport: AppViewport;
  readonly pan: AppPan;
  readonly selection: AppSelection;
  readonly lifecycle = createTouchLifecycle(this);
  readonly props = {} as AppProps;
  unmounted = false;
  private pending: { update: StateUpdate; callback?: () => void }[] = [];
  private flushing = false;
  private batching = false;
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly frames = new Map<number, ReturnType<typeof setTimeout>>();
  private frameId = 0;
  readonly ownerWindow = {
    navigator: { platform: "" },
    setTimeout: (callback: () => void, delay: number) => Number(setTimeout(callback, delay)),
    clearTimeout: (id: number) => clearTimeout(id),
    requestAnimationFrame: (callback: FrameRequestCallback) => {
      const id = ++this.frameId;
      this.frames.set(id, setTimeout(() => { this.frames.delete(id); callback(performance.now()); }, 16));
      return id;
    },
    cancelAnimationFrame: (id: number) => { clearTimeout(this.frames.get(id)); this.frames.delete(id); },
    addEventListener: (name: string, listener: Listener) => {
      const listeners = this.listeners.get(name) ?? new Set<Listener>();
      listeners.add(listener); this.listeners.set(name, listeners);
    },
    removeEventListener: (name: string, listener: Listener) => { this.listeners.get(name)?.delete(listener); },
  };
  readonly resetShouldCacheIgnoreZoomDebounced = debounce(() => {
    if (!this.unmounted) this.setState({ shouldCacheIgnoreZoom: false });
  }, 300);
  readonly bucketFill: { cancel: () => void };
  readonly textTool: { cancel: () => void };

  constructor(public state: AppState, private readonly changed: (patch: Partial<AppState>, state: AppState) => void, cancelPendingClick: () => void) {
    this.bucketFill = this.textTool = { cancel: cancelPendingClick };
    const native = this;
    const values = {
      get state() { return native.state; },
      props: this.props,
      get unmounted() { return native.unmounted; },
      ownerWindow: this.ownerWindow,
      setState: (update: StateUpdate, callback?: () => void) => this.setState(update, callback),
      requestUnfollow() {}, focusContainer() {}, savePointer() {},
      isInteractionEnabled: () => this.isInteractionEnabled(),
      isNavigationEnabled: () => true,
      isActiveToolPointerCapturing: () => isActiveToolPointerCapturing.call(this),
      finishImageCropping: () => this.setState({ croppingElementId: null }),
      cursor: { set() {}, reset() {} },
      get viewport() { return native.viewport; },
    };
    const host = new Proxy(values, { get(target, key, receiver) {
      if (!(key in target)) throw new EngineError("UPSTREAM_HOST_CHANGED", `Touch navigation requires ${String(key)}`);
      return Reflect.get(target, key, receiver);
    } });
    this.viewport = new AppViewport(host as unknown as ConstructorParameters<typeof AppViewport>[0], {
      getContainer: () => null, getStylesPanelMode: () => "full",
      isGestureActive: () => this.gesture.pointers.size >= 2 || !!this.pan?.isActive(),
    });
    this.pan = new AppPan(host as unknown as ConstructorParameters<typeof AppPan>[0], {
      getPointerCount: () => this.gesture.pointers.size, isDraggingScrollBar: () => false,
    });
    this.selection = new AppSelection(host as unknown as ConstructorParameters<typeof AppSelection>[0]);
  }
  isInteractionEnabled() { return true; }
  resetContextMenuTimer() {}
  sync(state: AppState) { this.state = state; }
  setState(update: StateUpdate, callback?: () => void) {
    this.pending.push({ update, callback });
    if (!this.batching && !this.flushing) this.flush();
  }
  batch(run: () => void) {
    this.batching = true;
    try { run(); } finally { this.batching = false; this.flush(); }
  }
  private flush() {
    this.flushing = true;
    const patch: Partial<AppState> = {}, callbacks: (() => void)[] = [];
    try {
      for (let entry = this.pending.shift(); entry; entry = this.pending.shift()) {
        // An updater can enqueue another updater (AppViewport.translate).
        // Drain it after merging this result, just as a React event flush does.
        const update = typeof entry.update === "function" ? entry.update(this.state, this.props) : entry.update;
        if (update) { this.state = { ...this.state, ...update }; Object.assign(patch, update); }
        if (entry.callback) callbacks.push(entry.callback);
      }
    } finally { this.flushing = false; }
    if (Object.keys(patch).length) this.changed(patch, this.state);
    for (const callback of callbacks) callback();
  }
  startPan(event: ContactEvent) {
    const down = { ...event, preventDefault() {} };
    return this.pan.start(down as unknown as Parameters<AppPan["start"]>[0]);
  }
  move(event: ContactEvent) {
    this.batch(() => {
      this.lifecycle.move(event);
      for (const listener of [...this.listeners.get("pointermove") ?? []]) listener(event);
      this.pan.flushMove();
    });
  }
  release(event: ContactEvent) {
    this.batch(() => {
      this.lifecycle.remove(event);
      if (event.type === "pointercancel") this.pan.end();
      else for (const listener of [...this.listeners.get("pointerup") ?? []]) listener(event);
    });
  }
  retire() {
    this.pan.end();
    this.gesture.pointers.clear();
    this.gesture.lastCenter = this.gesture.initialDistance = this.gesture.initialScale = null;
  }
  dispose() {
    this.unmounted = true;
    this.retire(); this.viewport.destroy(); this.lifecycle.dispose(); this.resetShouldCacheIgnoreZoomDebounced.cancel();
    for (const timer of this.frames.values()) clearTimeout(timer);
    this.frames.clear(); this.listeners.clear();
  }
}
