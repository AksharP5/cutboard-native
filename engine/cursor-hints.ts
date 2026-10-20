import { renderToStaticMarkup } from "react-dom/server";
import { EVENT } from "@excalidraw/common";
import { positionElementBesideCursor } from "@excalidraw/excalidraw/components/positionElementBesideCursor";
import { CURSOR_HINT_FADE_DURATION, CURSOR_HINT_GAP, startCursorHintLifecycle } from "./cursor-hint-lifecycle.generated";
import type { CursorHints } from "@excalidraw/excalidraw/components/CursorHint";

export { CURSOR_HINT_DURATION, CURSOR_HINT_FADE_DURATION, CURSOR_HINT_GAP } from "./cursor-hint-lifecycle.generated";

type Source = typeof import("@excalidraw/excalidraw/components/CursorHint");
type ArrowType = Parameters<CursorHints["onArrowTypeCycled"]>[0];
type ToolShortcut = Parameters<CursorHints["onToolShortcut"]>;
type Placement = Parameters<typeof positionElementBesideCursor>[0];
type Position = ReturnType<typeof positionElementBesideCursor>;
type Hint = { svg: string; nonce: number; fading: boolean };

/** Per-document source controller and source-generated lifecycle, without a React mount or shared atom store. */
export class NativeCursorHints {
  static async create(onChange: () => void) {
    const { getDefaultAppState } = await import("./upstream");
    // CursorHint imports App contexts. Load App first to resolve that source module cycle.
    await import("@excalidraw/excalidraw/components/App");
    const source = await import("@excalidraw/excalidraw/components/CursorHint");
    return new NativeCursorHints(source, getDefaultAppState().currentItemArrowType, onChange);
  }

  private readonly controller: CursorHints;
  private readonly pointer = { x: 0, y: 0 };
  private readonly state: { currentItemArrowType: ArrowType };
  private readonly events = new EventTarget();
  private hint: Hint | null = null;
  private cleanup: (() => void) | undefined;
  private layout: Pick<Placement, "container" | "element"> | null = null;
  private disposed = false;

  private constructor(source: Source, arrowType: ArrowType, private readonly onChange: () => void) {
    this.state = { currentItemArrowType: arrowType };
    const values = {
      state: this.state,
      viewport: { lastPosition: this.pointer },
      updateEditorAtom: (atom: unknown, value: { content: Parameters<typeof renderToStaticMarkup>[0]; nonce: number }) => {
        if (atom !== source.cursorHintAtom) throw new Error("Upstream CursorHints changed its native atom contract");
        this.show({ svg: renderToStaticMarkup(value.content), nonce: value.nonce, fading: false });
      },
    };
    const host = new Proxy(values, { get(target, key, receiver) {
      if (!(key in target)) throw new Error(`Upstream CursorHints requires a new native host property: ${String(key)}`);
      return Reflect.get(target, key, receiver);
    } });
    this.controller = new source.CursorHints(host as unknown as ConstructorParameters<Source["CursorHints"]>[0]);
  }

  arrowTypeCycled(type: ArrowType) {
    if (this.disposed) return;
    this.state.currentItemArrowType = type;
    this.controller.onArrowTypeCycled(type);
  }

  toolShortcut(tool: ToolShortcut[0], source: ToolShortcut[1], arrowType: ArrowType) {
    if (this.disposed) return;
    this.state.currentItemArrowType = arrowType;
    this.controller.onToolShortcut(tool, source);
  }

  pointerMove(point: Placement["cursor"]) {
    if (this.disposed || this.pointer.x === point.x && this.pointer.y === point.y) return;
    const before = this.position();
    Object.assign(this.pointer, point);
    if (this.hint && !samePosition(before, this.position())) this.onChange();
  }

  pointerDown() {
    if (!this.disposed) this.events.dispatchEvent(new Event(EVENT.POINTER_DOWN));
  }

  /** Client coordinates and measured island dimensions; the returned position is container-local. */
  setViewport(container: Placement["container"], element: Placement["element"]) {
    if (this.disposed) return;
    const before = this.position();
    this.layout = { container: { ...container }, element: { ...element } };
    if (this.hint && !samePosition(before, this.position())) this.onChange();
  }

  snapshot() {
    return this.hint ? { ...this.hint, fadeDurationMs: CURSOR_HINT_FADE_DURATION, position: this.position() } : null;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.clear();
  }

  private position() {
    return this.layout ? positionElementBesideCursor({ cursor: this.pointer, ...this.layout, gap: CURSOR_HINT_GAP }) : null;
  }

  private show(hint: Hint) {
    if (this.disposed) return;
    this.cleanup?.();
    this.hint = hint;
    this.cleanup = startCursorHintLifecycle({
      window: {
        setTimeout: globalThis.setTimeout,
        clearTimeout: globalThis.clearTimeout,
        addEventListener: this.events.addEventListener.bind(this.events),
        removeEventListener: this.events.removeEventListener.bind(this.events),
      },
      nonce: hint.nonce,
      setIsFadingOut: fading => {
        if (!this.hint || this.hint.fading === fading) return;
        this.hint = { ...this.hint, fading };
        this.onChange();
      },
      setHint: () => this.clear(),
    });
    this.onChange();
  }

  private clear() {
    this.cleanup?.();
    this.cleanup = undefined;
    if (!this.hint) return;
    this.hint = null;
    this.onChange();
  }
}

function samePosition(a: Position | null, b: Position | null) {
  return a?.left === b?.left && a?.top === b?.top;
}
