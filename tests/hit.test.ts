import { describe, expect, test } from "bun:test";
import { createUserAgentDescriptor, DEFAULT_COLLISION_THRESHOLD, KEYS, type EditorInterface } from "@excalidraw/common";
import { SceneHitTest } from "../engine/hit";
import { parseDocument } from "../engine/files";
import {
  convertToExcalidrawElements, getDefaultAppState, getTextElementWithAccuratePosition,
  hitElementBoundText, hitElementBoundingBox, hitElementItself, isCursorInFrame,
  isNonDeletedElement, isTextElement, newElementWith, pointFrom,
  type AppState, type ExcalidrawElement, type ExcalidrawElementSkeleton, type FileId, type GlobalPoint, type LocalPoint, type Radians,
} from "../engine/upstream";

const editorInterface: EditorInterface = {
  formFactor: "desktop", desktopUIMode: "full", userAgent: createUserAgentDescriptor(""),
  isTouchScreen: false, canFitSidebar: true, isLandscape: true,
};
const host = { editorInterface };
const state = (patch: Partial<AppState> = {}): AppState => ({ ...getDefaultAppState(), width: 1280, height: 800, offsetLeft: 0, offsetTop: 0, ...patch });
const shapes = (elements: ExcalidrawElementSkeleton[]) => convertToExcalidrawElements(elements, { regenerateIds: false });
const ids = (elements: readonly ExcalidrawElement[]) => elements.map(element => element.id);
const noModifiers = { ctrlKey: false, metaKey: false };
const ctrlOrCmd = { ...noModifiers, [KEYS.CTRL_OR_CMD]: true };

describe("native scene hit queries use pinned source collision semantics", () => {
  test("transparent interiors yield to the figure below while selected bounding boxes remain draggable", () => {
    const elements = shapes([
      { id: "filled", type: "rectangle", x: 40, y: 40, width: 80, height: 80, backgroundColor: "#ff0000", fillStyle: "solid" },
      { id: "outline", type: "rectangle", x: 0, y: 0, width: 200, height: 200 },
    ]);
    const map = new Map(elements.map(element => [element.id, element])), outline = elements[1]!;
    const point = pointFrom<GlobalPoint>(80, 80), threshold = 0.85 * DEFAULT_COLLISION_THRESHOLD;
    expect(hitElementItself({ element: outline, elementsMap: map, point, threshold })).toBe(false);
    expect(hitElementBoundingBox(point, outline, map, threshold)).toBe(true);

    const unselected = new SceneHitTest(elements, state(), host);
    expect(ids(unselected.getElementsAtPosition(point[0], point[1]))).toEqual(["filled"]);
    expect(unselected.getElementAtPosition(point[0], point[1])?.id).toBe("filled");

    const selected = new SceneHitTest(elements, state({ selectedElementIds: { outline: true } }), host);
    expect(ids(selected.getElementsAtPosition(point[0], point[1]))).toEqual(["filled", "outline"]);
    expect(selected.getElementAtPosition(point[0], point[1])?.id).toBe("filled");
    expect(selected.getElementAtPosition(point[0], point[1], { preferSelected: true })?.id).toBe("outline");
    expect(selected.getElementAtPosition(point[0], point[1], { allHitElements: [outline] })?.id).toBe("outline");
  });

  test("frame clipping excludes invisible child hits and follows actual frame-rendering flags", () => {
    const { elements } = parseDocument({ type: "excalidraw", version: 2, elements: [
      { id: "frame", type: "frame", x: 100, y: 100, width: 100, height: 100 },
      { id: "child", type: "rectangle", x: 50, y: 120, width: 100, height: 40, frameId: "frame", backgroundColor: "#ff0000", fillStyle: "solid" },
    ] });
    const frame = elements.find(element => element.id === "frame")!, child = elements.find(element => element.id === "child")!;
    if (!isNonDeletedElement(frame) || !isNonDeletedElement(child) || frame.type !== "frame") throw new Error("Invalid frame fixture");
    const map = new Map(elements.map(element => [element.id, element]));
    expect(isCursorInFrame({ x: 75, y: 140 }, frame, map)).toBe(false);
    expect(hitElementItself({ element: child, elementsMap: map, point: pointFrom(75, 140), threshold: 1 })).toBe(true);
    const appState = state(), query = new SceneHitTest(elements, appState, host);
    expect(query.isClippedByFrameAt(75, 140, child)).toBe(true);
    expect(query.getElementAtPosition(75, 140)).toBeNull();
    expect(query.getElementAtPosition(140, 140)?.id).toBe("child");
    for (const frameRendering of [
      { ...appState.frameRendering, clip: false },
      { ...appState.frameRendering, enabled: false },
    ]) expect(new SceneHitTest(elements, state({ frameRendering }), host).getElementAtPosition(75, 140)?.id).toBe("child");
  });

  test("bound arrow labels hit their container at source-computed positions and are separately opt-in", () => {
    const elements = shapes([{ id: "arrow", type: "arrow", x: 0, y: 80, width: 300, height: 0,
      points: [pointFrom<LocalPoint>(0, 0), pointFrom<LocalPoint>(300, 0)], label: { text: "MMMM", fontSize: 30, fontFamily: 2 } }]);
    const text = elements.find(isTextElement)!;
    const stale = elements.map(element => element.id === text.id ? newElementWith(text, { x: 10_000, y: 10_000 }) : element);
    const map = new Map(stale.map(element => [element.id, element]));
    const positioned = getTextElementWithAccuratePosition(stale.find(isTextElement)!, map), arrow = stale.find(element => element.id === "arrow")!;
    const point = pointFrom<GlobalPoint>(positioned.x + positioned.width / 2, positioned.y + 2);
    expect(hitElementItself({ element: arrow, elementsMap: map, point, threshold: 0.85 * DEFAULT_COLLISION_THRESHOLD })).toBe(false);
    expect(hitElementBoundText(point, arrow, map)).toBe(true);
    const query = new SceneHitTest(stale, state(), host);
    expect(ids(query.getElementsAtPosition(point[0], point[1]))).toEqual(["arrow"]);
    expect(query.getElementAtPosition(point[0], point[1])?.id).toBe("arrow");
    expect(ids(query.getElementsAtPosition(point[0], point[1], { includeBoundTextElement: true }))).toEqual(["arrow", text.id]);
    expect(query.getElementAtPosition(point[0], point[1], { includeBoundTextElement: true })?.id).toBe(text.id);
    expect(query.getTextElementAtPosition(point[0], point[1])?.id).toBe(text.id);
  });

  test("stroke-aware hit thresholds retain thick strokes at high zoom and avoid excess low-zoom tolerance", () => {
    const elements = shapes([{ id: "line", type: "line", x: 0, y: 0, points: [pointFrom<LocalPoint>(0, 0), pointFrom<LocalPoint>(100, 0)], strokeWidth: 40 }]);
    const appState = state({ zoom: { value: 100 as AppState["zoom"]["value"] } }), query = new SceneHitTest(elements, appState, host);
    expect(query.getElementHitThreshold(elements[0]!)).toBe(20.1);
    expect(query.getElementAtPosition(50, 18)?.id).toBe("line");
    expect(query.getElementAtPosition(50, 21)).toBeNull();
    const thin = shapes([{ id: "thin", type: "line", x: 0, y: 0, points: [pointFrom<LocalPoint>(0, 0), pointFrom<LocalPoint>(100, 0)], strokeWidth: 2 }]);
    expect(new SceneHitTest(thin, state(), host).getElementAtPosition(50, 7.5)).toBeNull();
  });

  test("iframe-like overlays outrank scene order, remain unclipped, and honor locked/deleted filters", () => {
    const { elements } = parseDocument({ type: "excalidraw", version: 2, elements: [
      { id: "frame", type: "frame", x: 200, y: 200, width: 100, height: 100 },
      { id: "embed", type: "embeddable", x: 0, y: 0, width: 100, height: 100, frameId: "frame", locked: true },
      { id: "cover", type: "rectangle", x: 0, y: 0, width: 100, height: 100, backgroundColor: "#ff0000", fillStyle: "solid" },
      { id: "deleted", type: "rectangle", x: 0, y: 0, width: 100, height: 100, backgroundColor: "#ff0000", isDeleted: true },
    ] });
    const query = new SceneHitTest(elements, state(), host);
    expect(query.getElementAtPosition(50, 50)?.id).toBe("cover");
    expect(ids(query.getElementsAtPosition(50, 50, { includeLockedElements: true }))).toEqual(["cover", "embed"]);
    expect(query.getElementAtPosition(50, 50, { includeLockedElements: true })?.id).toBe("embed");
    expect(query.isClippedByFrameAt(50, 50, elements.find(element => element.id === "embed")!)).toBe(false);
  });

  test("actual source text-container query ranks centered interiors before scene order and stops at opaque content", () => {
    const elements = shapes([
      { id: "inner", type: "rectangle", x: 120, y: 120, width: 60, height: 60 },
      { id: "outer", type: "rectangle", x: 0, y: 0, width: 300, height: 300 },
    ]);
    const query = new SceneHitTest(elements, state({ selectedElementIds: { outer: true } }), host);
    expect(query.getTextBindableContainerAtPosition(150, 150)?.id).toBe("inner");
    expect(query.getTextBindableContainerAtPosition(40, 40)?.id).toBe("outer");
    expect(new SceneHitTest(elements, state({ selectedElementIds: { inner: true } }), host).getTextBindableContainerAtPosition(150, 150)?.id).toBe("inner");
    const filled = elements.map(element => element.id === "outer" ? newElementWith(element, { backgroundColor: "#ff0000" }) : element);
    expect(new SceneHitTest(filled, state(), host).getTextBindableContainerAtPosition(150, 150)?.id).toBe("outer");
    const covered = shapes([{ id: "cover", type: "image", fileId: "image" as FileId, x: 0, y: 0, width: 300, height: 300 }]);
    expect(new SceneHitTest([...elements, ...covered], state(), host).getTextBindableContainerAtPosition(150, 150)).toBeNull();
  });

  test("actual source text-container query skips clipped children and only hits arrows on their paths", () => {
    const { elements } = parseDocument({ type: "excalidraw", version: 2, elements: [
      { id: "frame", type: "frame", x: 100, y: 100, width: 100, height: 100 },
      { id: "child", type: "rectangle", x: 50, y: 120, width: 100, height: 40, frameId: "frame" },
      { id: "arrow", type: "arrow", x: 0, y: 250, width: 300, height: 80, points: [[0, 0], [150, 80], [300, 0]] },
    ] });
    const query = new SceneHitTest(elements, state(), host);
    expect(query.getTextBindableContainerAtPosition(75, 140)).toBeNull();
    expect(query.getTextBindableContainerAtPosition(140, 140)?.id).toBe("child");
    expect(query.getTextBindableContainerAtPosition(150, 275)).toBeNull();
    expect(query.getTextBindableContainerAtPosition(150, 330)?.id).toBe("arrow");
  });

  test("actual source text query respects rotated text geometry and foreground occlusion", () => {
    const elements = shapes([{ id: "text", type: "text", x: 100, y: 100, text: "MMMMMMMM", angle: (Math.PI / 2) as Radians }]);
    const text = elements.find(isTextElement)!, x = text.x + text.width / 2, y = text.y + text.height / 2 + text.width / 2 - 2;
    expect(y).toBeGreaterThan(text.y + text.height);
    expect(new SceneHitTest(elements, state(), host).getTextElementAtPosition(x, y)?.id).toBe("text");
    const cover = shapes([{ id: "cover", type: "rectangle", x: 0, y: 0, width: 500, height: 500, backgroundColor: "#ff0000", fillStyle: "solid" }]);
    expect(new SceneHitTest([...elements, ...cover], state(), host).getTextElementAtPosition(x, y)).toBeNull();
  });

  test("actual source T-tool only labels centered empty containers and respects Ctrl/Cmd", () => {
    const elements = shapes([{ id: "empty", type: "rectangle", x: 0, y: 0, width: 200, height: 100 }]);
    const query = new SceneHitTest(elements, state(), host);
    expect(query.getTextToolTarget(100, 50, noModifiers)).toMatchObject({ type: "container", element: { id: "empty" } });
    expect(query.getTextBindableContainerAtPosition(20, 20)?.id).toBe("empty");
    expect(query.getTextToolTarget(20, 20, noModifiers)).toEqual({ type: "free" });
    expect(query.getTextToolTarget(100, 50, ctrlOrCmd)).toEqual({ type: "free" });
    const labeled = shapes([{ id: "labeled", type: "rectangle", x: 0, y: 0, width: 200, height: 100, label: { text: "i", fontFamily: 2 } }]);
    const existing = new SceneHitTest(labeled, state(), host);
    expect(existing.getTextToolTarget(100, 50, noModifiers)).toMatchObject({ type: "text" });
    expect(existing.getTextToolTarget(120, 50, noModifiers)).toEqual({ type: "free" });
  });

  test("actual source T-tool returns free endpoint identity and yields to content drawn above it", () => {
    const elements = shapes([{ id: "arrow", type: "arrow", x: 0, y: 100, width: 300, height: 0,
      points: [pointFrom<LocalPoint>(0, 0), pointFrom<LocalPoint>(300, 0)] }]);
    const query = new SceneHitTest(elements, state(), host);
    expect(query.getTextToolTarget(300, 100, noModifiers)).toMatchObject({ type: "endpoint", endpoint: { arrow: { id: "arrow" }, startOrEnd: "end" } });
    expect(query.getTextToolTarget(0, 100, noModifiers)).toMatchObject({ type: "endpoint", endpoint: { arrow: { id: "arrow" }, startOrEnd: "start" } });
    expect(query.getTextToolTarget(150, 100, noModifiers)).toMatchObject({ type: "container", element: { id: "arrow" } });
    // App's modifier handling updates this flag before resolving the target.
    const disabled = new SceneHitTest(elements, state({ isBindingEnabled: false }), host);
    expect(disabled.getTextToolTarget(300, 100, ctrlOrCmd)).toEqual({ type: "free" });
    const cover = shapes([{ id: "cover", type: "rectangle", x: 250, y: 50, width: 100, height: 100, backgroundColor: "#ff0000", fillStyle: "solid" }]);
    expect(new SceneHitTest([...elements, ...cover], state(), host).getTextToolTarget(300, 100, noModifiers)).toMatchObject({ type: "container", element: { id: "cover" } });
    const text = shapes([{ id: "text", type: "text", x: 290, y: 90, text: "above" }]);
    expect(new SceneHitTest([...elements, ...text], state(), host).getTextToolTarget(300, 100, noModifiers)).toMatchObject({ type: "text", element: { id: "text" } });
  });
});
