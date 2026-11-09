import { expect, spyOn, test } from "bun:test";
import { rejects } from "node:assert/strict";
import { DRAGGING_THRESHOLD, type EditorInterface } from "@excalidraw/common";
import { AppArrowText } from "@excalidraw/excalidraw/components/App.arrowText";
import { actionFinalize } from "@excalidraw/excalidraw/actions/actionFinalize";
import type { AppClassProperties, PointerDownState } from "@excalidraw/excalidraw/types";
import { DocumentStore } from "../engine/document";
import { semanticDocumentHash } from "../engine/history";
import { SceneHitTest } from "../engine/hit";
import { LinearElementEditor, Scene, getBoundTextElement, getDefaultAppState, isArrowElement, isElbowArrow, type AppState, type ExcalidrawElement } from "../engine/upstream";

const owner = { clientId: "human" }, foreign = { clientId: "agent" };
const pointer = (store: DocumentStore, phase: "down" | "move" | "up", point: { x: number; y: number }, extra = {}) => store.execute("ui.pointer", { phase, ...point, ...extra }, owner);
const editorInterface: EditorInterface = { formFactor: "desktop", desktopUIMode: "full", userAgent: { isMobileDevice: false, platform: "unknown" }, isTouchScreen: false, canFitSidebar: true, isLandscape: true };
const live = (store: DocumentStore) => store.document.elements.filter(element => !element.isDeleted);
const arrow = (store: DocumentStore) => {
  const element = live(store).find(isArrowElement); if (!element) throw new Error("Missing arrow"); return element;
};
const label = (store: DocumentStore) => {
  const text = live(store).find(element => element.type === "text" && element.containerId); if (!text || text.type !== "text" || !text.containerId) throw new Error("Missing bound label"); return { ...text, containerId: text.containerId };
};
function content(elements: readonly ExcalidrawElement[]) {
  const map = new Map(elements.map(element => [element.id, element]));
  return elements.filter(element => !element.isDeleted).map(element => {
    const container = element.type === "text" && element.containerId ? map.get(element.containerId) : null;
    const position = element.type === "text" && container && isArrowElement(container) ? LinearElementEditor.getBoundTextElementPosition(container, { ...element, containerId: container.id }, map) : {};
    const { version, versionNonce, updated, ...attributes } = element; return { ...attributes, ...position };
  });
}
async function fixture(kind: "straight" | "curved" | "elbow" = "straight") {
  const builder = new DocumentStore();
  await builder.execute("create_elements", { elements: [{ id: "from", type: "rectangle", x: 20, y: 20, width: 100, height: 80 }, { id: "to", type: "rectangle", x: 620, y: 220, width: 100, height: 80 }] });
  await builder.execute("connect", { fromId: "from", toId: "to", elbowed: kind === "elbow", label: "A long arrow label\nwith a lower second line" });
  if (kind === "curved") {
    const element = arrow(builder), last = element.points.at(-1)!;
    await builder.execute("update_elements", { updates: [{ id: element.id, fields: { points: [[0, 0], [140, 150], [320, -70], [...last]], roundness: { type: 2 } } }] });
  }
  const store = new DocumentStore(structuredClone(builder.document));
  await store.execute("select", { ids: [arrow(store).id] });
  return store;
}
function grab(store: DocumentStore) {
  const bounds = store.ui.arrowLabelDrag; if (!bounds) throw new Error("No label affordance");
  return { x: bounds.x + 8, y: bounds.y + bounds.height - 4 };
}
function source(store: DocumentStore) {
  const scene = new Scene(structuredClone(store.document.elements), { skipValidation: true }), map = scene.getNonDeletedElementsMap();
  const element = scene.getNonDeletedElements().find(isArrowElement)!;
  let state = { ...getDefaultAppState(), ...store.document.appState, width: store.ui.width, height: store.ui.height, offsetLeft: 0, offsetTop: 0,
    zoom: { value: store.ui.zoom }, selectedElementIds: { [element.id]: true }, selectedLinearElement: new LinearElementEditor(element, map),
    gridModeEnabled: store.ui.gridSize !== null, gridSize: store.ui.gridSize ?? 20 } as AppState;
  let cursor: string | null = null;
  const query = new SceneHitTest(scene.getElementsIncludingDeleted(), state, { editorInterface });
  const values: Record<string, unknown> = { get state() { return state; }, scene, focusContainer() {},
    getEffectiveGridSize: () => state.gridModeEnabled ? state.gridSize : null,
    getElementsAtPosition: (...args: Parameters<SceneHitTest["getElementsAtPosition"]>) => query.getElementsAtPosition(...args),
    hitElement: (...args: Parameters<SceneHitTest["hitElement"]>) => query.hitElement(...args),
    cursor: { set(value: string) { cursor = value; } },
    setState(patch: Partial<AppState>) { state = { ...state, ...patch }; },
  };
  const app = new Proxy(values, { get(target, key) { if (Object.hasOwn(target, key)) return Reflect.get(target, key); throw new Error(`Unexpected source arrow host property: ${String(key)}`); } }) as unknown as AppClassProperties;
  const controller = new AppArrowText(app as unknown as ConstructorParameters<typeof AppArrowText>[0]); values.arrowText = controller;
  let down: { origin: { x: number; y: number }; hit: { arrowLabel: boolean }; drag: { hasOccurred: boolean } };
  const event = { ctrlKey: false, metaKey: false, shiftKey: false, altKey: false } as PointerEvent;
  return {
    scene, element, controller, get state() { return state; }, get cursor() { return cursor; },
    down(point: { x: number; y: number }) {
      const capture = { scheduleCapture() {} } as unknown as Parameters<typeof LinearElementEditor.handlePointerDown>[2];
      const result = LinearElementEditor.handlePointerDown(event as unknown as Parameters<typeof LinearElementEditor.handlePointerDown>[0], app, capture, point, state.selectedLinearElement!, scene);
      state = { ...state, selectedLinearElement: result.linearElementEditor };
      down = { origin: point, hit: { arrowLabel: result.hitBoundText }, drag: { hasOccurred: false } }; return result;
    },
    move(point: { x: number; y: number }) { return controller.maybeDragLabel(state.selectedLinearElement!, down as unknown as PointerDownState, point); },
    async up(point: { x: number; y: number }) {
      if (isElbowArrow(element)) scene.mutateElement(element, {});
      const result = await actionFinalize.perform(scene.getElementsIncludingDeleted(), state, { event, sceneCoords: point, hitBoundText: down.hit.arrowLabel }, app);
      if (result) { state = { ...state, ...result.appState }; if (result.elements) scene.replaceAllElements(result.elements); }
    },
  };
}

test("label dragging matches the source controller and finalize across bound straight, curved and elbow paths", async () => {
  for (const kind of ["straight", "curved", "elbow"] as const) {
    const store = await fixture(kind);
    await store.execute("set_viewport", { zoom: 1.25, gridSize: 20 });
    const before = content(store.document.elements), baseline = semanticDocumentHash(store.document), originalArrow = structuredClone(arrow(store)), wasDirty = store.dirty;
    const start = grab(store), oracle = source(store);
    expect(oracle.controller.isBoundTextGrabbable(oracle.element, start.x, start.y)).toBe(true);
    const layers = (await store.snapshot()).layers;
    await pointer(store, "move", start); expect(store.ui.arrowLabelDrag?.cursor).toBe("grab");
    const revision = store.revision; await pointer(store, "move", start); expect(store.revision).toBe(revision);
    expect((await store.snapshot()).layers).toBe(layers);
    expect(oracle.down(start).hitBoundText).toBe(true);
    await pointer(store, "down", start);
    expect(store.document.appState.selectedLinearElement?.pointerOffset).toEqual(oracle.state.selectedLinearElement!.pointerOffset);
    const near = { x: start.x + DRAGGING_THRESHOLD / store.ui.zoom / 3, y: start.y };
    oracle.move(near); await pointer(store, "move", near);
    expect(oracle.cursor).toBe(store.ui.arrowLabelDrag?.cursor ?? null);
    expect(semanticDocumentHash(store.document)).toBe(baseline); expect(store.dirty).toBe(wasDirty);
    const target = LinearElementEditor.getPointAtPathParameter(oracle.element, 0.8, oracle.scene.getNonDeletedElementsMap())!;
    const offset = oracle.state.selectedLinearElement!.pointerOffset, end = { x: target[0] + offset.x, y: target[1] + offset.y };
    oracle.move(end); await pointer(store, "move", end, { ctrl: true, shift: true });
    expect(content(store.document.elements)).toEqual(content(oracle.scene.getElementsIncludingDeleted()));
    const moved = label(store).labelPosition; expect(moved).toBeGreaterThan(0.7);
    await oracle.up(end); await pointer(store, "up", end);
    expect(content(store.document.elements)).toEqual(content(oracle.scene.getElementsIncludingDeleted()));
    expect(store.document.appState.selectedLinearElement).toMatchObject({ pointerOffset: { x: 0, y: 0 }, selectedPointsIndices: null, isDragging: false });
    for (const key of ["points", "x", "y", "width", "height", "startBinding", "endBinding", "boundElements"] as const) expect(arrow(store)[key]).toEqual(originalArrow[key]);
    expect(label(store).text).toBe("A long arrow label\nwith a lower second line");
    await store.execute("undo"); expect(content(store.document.elements)).toEqual(before);
    expect((await store.snapshot()).canUndo).toBe(false);
    await store.execute("redo"); expect(label(store).labelPosition).toBe(moved);
  }
});

test("source hit precedence respects knobs, endpoints, z-order, frame clipping, locked arrows and view mode", async () => {
  const store = await fixture(), initialLabel = label(store);
  const midpoint = (await store.snapshot()).ui!.linearMidpoints[0]!;
  const oracle = source(store); expect(oracle.down(midpoint).hitBoundText).toBe(false);
  await pointer(store, "move", midpoint); expect(store.ui.arrowLabelDrag?.cursor).toBeNull();
  await pointer(store, "down", midpoint); await pointer(store, "move", { x: midpoint.x, y: midpoint.y + 50 });
  expect(arrow(store).points).toHaveLength(3); expect(label(store).labelPosition).toBe(initialLabel.labelPosition);
  await store.execute("cancel_gesture", {}, owner);
  const start = grab(store);
  await store.execute("create_elements", { elements: [{ id: "cover", type: "rectangle", x: start.x - 15, y: start.y - 15, width: 30, height: 30, backgroundColor: "#ff0000", fillStyle: "solid" }] });
  await store.execute("select", { ids: [arrow(store).id] });
  expect(source(store).controller.isBoundTextGrabbable(source(store).element, start.x, start.y)).toBe(false);
  await pointer(store, "move", start); expect(store.ui.arrowLabelDrag?.cursor).toBeNull();
  await store.execute("reorder", { ids: ["cover"], position: "back" });
  await store.execute("select", { ids: [arrow(store).id] });
  await pointer(store, "move", start); expect(store.ui.arrowLabelDrag?.cursor).toBe("grab");
  await store.execute("lock", { ids: [arrow(store).id] }); expect(store.ui.arrowLabelDrag).toBeNull();
  await store.execute("unlock", { ids: [arrow(store).id] }); await store.execute("select", { ids: [arrow(store).id] });
  await store.execute("set_interface", { viewMode: true }); expect(store.ui.arrowLabelDrag).toBeNull();
  const before = content(store.document.elements);
  await pointer(store, "down", start); await pointer(store, "move", { x: start.x + 100, y: start.y }); await pointer(store, "up", start);
  expect(content(store.document.elements)).toEqual(before);
  await store.execute("set_interface", { viewMode: false });
  await store.execute("update_elements", { updates: [{ id: label(store).id, fields: { labelPosition: 0 } }] });
  await store.execute("select", { ids: [arrow(store).id] });
  const endpoint = { x: arrow(store).x, y: arrow(store).y };
  expect(source(store).down(endpoint).hitBoundText).toBe(false);
  await pointer(store, "move", endpoint); expect(store.ui.arrowLabelDrag?.cursor).toBeNull();
  await pointer(store, "down", endpoint); expect(store.document.appState.selectedLinearElement?.selectedPointsIndices).toEqual([0]);
  await store.execute("cancel_gesture", {}, owner);

  const clipped = await fixture();
  const point = grab(clipped), bounds = clipped.ui.arrowLabelDrag!;
  await clipped.execute("create_elements", { elements: [{ id: "frame", type: "frame", x: arrow(clipped).x - 20, y: arrow(clipped).y - 20, width: 30, height: 30, children: [] }] });
  await clipped.execute("update_elements", { updates: [arrow(clipped), label(clipped)].map(element => ({ id: element.id, fields: { frameId: "frame" } })) });
  await clipped.execute("select", { ids: [arrow(clipped).id] });
  expect(point.y).toBeGreaterThan(bounds.y);
  const clippedOracle = source(clipped); expect(clippedOracle.controller.isBoundTextGrabbable(clippedOracle.element, point.x, point.y)).toBe(true);
  await pointer(clipped, "move", point); expect(clipped.ui.arrowLabelDrag?.cursor).toBe("grab");
});

test("clicks and subthreshold label motion preserve redo; cancellation, errors and ownership roll back drafts", async () => {
  const store = await fixture();
  await store.execute("create_elements", { elements: [{ id: "redo-target", type: "ellipse", x: 900, y: 500, width: 60, height: 60 }] });
  await store.execute("undo"); await store.execute("select", { ids: [arrow(store).id] });
  const baseline = content(store.document.elements), start = grab(store);
  await pointer(store, "down", start); await pointer(store, "move", { x: start.x + 0.5, y: start.y }); await pointer(store, "up", start);
  expect(content(store.document.elements)).toEqual(baseline); expect(store.dirty).toBe(false);
  expect((await store.snapshot()).canUndo).toBe(false); expect((await store.snapshot()).canRedo).toBe(true);
  await pointer(store, "down", start);
  await rejects(store.execute("ui.pointer", { phase: "move", x: start.x + 80, y: start.y }, foreign), { code: "BUSY" });
  await pointer(store, "move", { x: start.x + 80, y: start.y + 30 });
  expect(content(store.document.elements)).not.toEqual(baseline);
  await store.execute("cancel_gesture", {}, owner);
  expect(content(store.document.elements)).toEqual(baseline);
  expect(store.ui.arrowLabelDrag?.cursor).not.toBe("grabbing");
  await pointer(store, "up", { x: start.x + 80, y: start.y + 30 }); expect(content(store.document.elements)).toEqual(baseline);
  await pointer(store, "down", start);
  const drag = LinearElementEditor.handleBoundTextDragging;
  const failure = spyOn(LinearElementEditor, "handleBoundTextDragging").mockImplementation((...args) => { drag(...args); throw new Error("Controlled source label failure"); });
  try { await rejects(pointer(store, "move", { x: start.x + 100, y: start.y + 30 }), { code: "GESTURE_FAILED" }); }
  finally { failure.mockRestore(); }
  expect(content(store.document.elements)).toEqual(baseline);
  expect(store.dirty).toBe(false); expect((await store.snapshot()).canRedo).toBe(true);

  for (const interrupted of [false, true]) {
    await pointer(store, "down", start); await pointer(store, "move", { x: start.x + 100, y: start.y + 30 });
    const failedFinalize = spyOn(actionFinalize, "perform").mockImplementation(() => { throw new Error("Controlled label finalization failure"); });
    try {
      if (interrupted) await rejects(store.execute("create_elements", { elements: [{ id: "failed-agent-edit", type: "rectangle", x: 900, y: 400, width: 50, height: 50 }] }, foreign), /Controlled label finalization failure/);
      else await rejects(pointer(store, "up", { x: start.x + 100, y: start.y + 30 }), { code: "GESTURE_FAILED" });
    } finally { failedFinalize.mockRestore(); }
    expect(content(store.document.elements)).toEqual(baseline);
    expect(store.dirty).toBe(false);
    expect((await store.snapshot()).canRedo).toBe(true);
    expect((await store.snapshot()).canUndo).toBe(false);
  }
});

test("competing semantic edits and owner disconnect finish one label edit without stale grabbing metadata", async () => {
  const store = await fixture(), start = grab(store), before = content(store.document.elements);
  await pointer(store, "down", start); await pointer(store, "move", { x: start.x + 100, y: start.y + 50 });
  const moved = content(store.document.elements);
  await store.execute("create_elements", { elements: [{ id: "agent-rect", type: "rectangle", x: 900, y: 400, width: 50, height: 50 }] }, foreign);
  expect(store.ui.arrowLabelDrag?.cursor).not.toBe("grabbing");
  await store.execute("undo"); expect(content(store.document.elements)).toEqual(moved);
  await store.execute("undo"); expect(content(store.document.elements)).toEqual(before);
  await store.execute("select", { ids: [arrow(store).id] });
  await pointer(store, "down", grab(store)); await pointer(store, "move", { x: start.x + 120, y: start.y + 50 });
  const disconnected = content(store.document.elements), revision = store.revision;
  await store.releaseClient(owner.clientId);
  const snapshot = await store.snapshot(revision);
  expect(snapshot.ui!.arrowLabelDrag?.cursor).not.toBe("grabbing");
  expect(store.document.appState.selectedLinearElement).toMatchObject({ isDragging: false, pointerOffset: { x: 0, y: 0 }, selectedPointsIndices: null });
  expect(snapshot.revision).toBeGreaterThan(revision);
  expect(content(store.document.elements)).toEqual(disconnected);
  await store.execute("undo"); expect(content(store.document.elements)).toEqual(before);
});
