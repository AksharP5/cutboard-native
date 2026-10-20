import { parseHTML } from "linkedom";
import { EraserTrail } from "@excalidraw/excalidraw/eraser";
import {
  fixBindingsAfterDeletion, isBoundToContainer, newElementWith,
  type AppState, type ExcalidrawElement, type NonDeletedExcalidrawElement, Scene,
} from "./upstream";

type EraserContext = {
  scene: Scene;
  state: AppState;
  visibleElements: readonly NonDeletedExcalidrawElement[];
};

// GPUI requests trail frames; the browser animation scheduler is not a native host.
class NativeEraserTrail extends EraserTrail {
  override start() {}
}

const svgDocument = parseHTML("<html></html>").document;

function createTrail(context: () => EraserContext) {
  const host = {
    get scene() { return context().scene; },
    get state() { return context().state; },
    get visibleElements() { return context().visibleElements; },
  };
  const app = new Proxy(host, {
    get(target, key, receiver) {
      if (key in target) return Reflect.get(target, key, receiver);
      throw new Error(`Unsupported upstream eraser host: ${String(key)}`);
    },
  });
  // AnimatedTrail creates one detached SVG path synchronously in its constructor.
  // Keep that DOM host scoped; the engine's normal rendering remains Canvas2D.
  const previous = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: svgDocument });
  try {
    return new NativeEraserTrail(app as unknown as ConstructorParameters<typeof EraserTrail>[0]);
  } finally {
    if (previous) Object.defineProperty(globalThis, "document", previous);
    else Reflect.deleteProperty(globalThis, "document");
  }
}

/** Source segment collision, group/bound-label expansion, and Alt restoration. */
export class NativeEraser {
  private context: EraserContext;
  private readonly trail: NativeEraserTrail;
  private pending: string[] = [];

  constructor(context: EraserContext) {
    this.context = context;
    this.trail = createTrail(() => this.context);
  }

  sync(context: EraserContext) { this.context = context; }

  get pendingIds(): readonly string[] { return this.pending; }

  start(x: number, y: number) {
    this.pending = [];
    this.trail.startPath(x, y);
  }

  move(x: number, y: number, restore = false): readonly string[] {
    this.pending = this.trail.addPointToPath(x, y, restore);
    return this.pending;
  }

  /** Supply source point-hit IDs only for a zero-displacement pointer-up click. */
  finish(clickHitIds: readonly string[] = []): readonly string[] {
    const ids = [...new Set([...this.pending, ...clickHitIds])];
    this.cancel();
    return ids;
  }

  cancel() {
    this.trail.endPath();
    this.pending = [];
  }

  frame(zoom: number = this.context.state.zoom.value) {
    const trail = this.trail.getCurrentTrail();
    const outline = trail?.getStrokeOutline(trail.options.size / zoom) ?? [];
    return {
      active: !!trail,
      outlines: outline.length ? [outline.map(([x, y]): [number, number] => [x, y])] : [],
    };
  }
}

/** Expand source erasure, then repair every removed element before one history capture. */
export function eraseElements(scene: Scene, ids: Iterable<string>): readonly string[] {
  const pending = new Set(ids), deleted: ExcalidrawElement[] = [];
  const elements = scene.getElementsIncludingDeleted().map(element => {
    if (!pending.has(element.id) && !(element.frameId && pending.has(element.frameId)) &&
      !(isBoundToContainer(element) && pending.has(element.containerId))) return element;
    deleted.push(element);
    return newElementWith(element, { isDeleted: true });
  });
  if (deleted.length) {
    // App.eraseElements cleans only direct hits, leaving arrows bound to deleted frame children.
    fixBindingsAfterDeletion(elements, deleted);
    scene.replaceAllElements(elements);
  }
  return deleted.map(element => element.id);
}
