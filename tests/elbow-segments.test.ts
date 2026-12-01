import { expect, spyOn, test } from "bun:test";
import { rejects } from "node:assert/strict";
import { getGridPoint } from "@excalidraw/common";
import type { NullableGridSize } from "@excalidraw/excalidraw/types";
import { DocumentStore } from "../engine/document";
import { NativeActionSession } from "../engine/actions";
import { parseDocument, type SceneDocument } from "../engine/files";
import { semanticDocumentHash } from "../engine/history";
import { Scene, LinearElementEditor, bindOrUnbindBindingElement, getDefaultAppState, isElbowArrow, isArrowElement, type AppState, type ExcalidrawElement } from "../engine/upstream";

const owner = { clientId: "native" }, foreign = { clientId: "agent" };
const pointer = (store: DocumentStore, phase: "down" | "move" | "up", x: number, y: number, extra = {}) => store.execute("ui.pointer", { phase, x, y, ...extra }, owner);
function content(elements: readonly ExcalidrawElement[]) {
  const map = new Map(elements.map(element => [element.id, element]));
  return elements.filter(element => !element.isDeleted).map(element => {
    const container = element.type === "text" && element.containerId ? map.get(element.containerId) : null;
    const position = element.type === "text" && container && isArrowElement(container) ? LinearElementEditor.getBoundTextElementPosition(container, { ...element, containerId: container.id }, map) : {};
    const { version: _version, versionNonce: _nonce, updated: _updated, ...fields } = element;
    return { ...fields, ...position };
  });
}
const arrow = (store: DocumentStore) => {
  const element = store.document.elements.find(element => !element.isDeleted && isElbowArrow(element));
  if (!element || !isElbowArrow(element)) throw new Error("Missing elbow arrow");
  return element;
};
const fixture = () => new DocumentStore(parseDocument({ type: "excalidraw", version: 2, source: "elbow-segments-test", elements: [
  { id: "elbow", type: "arrow", x: 20, y: 30, width: 240, height: 160, points: [[0, 0], [120, 0], [120, 160], [240, 160]], elbowed: true, customData: { retained: true } },
], appState: {}, files: {} }));

function sourceGesture(document: SceneDocument, point: { x: number; y: number }, gridSize: number | null) {
  const scene = new Scene(structuredClone(document.elements), { skipValidation: true });
  const element = scene.getNonDeletedElements().find(isElbowArrow)!;
  const state = { ...getDefaultAppState(), ...document.appState, width: 1280, height: 800, offsetLeft: 0, offsetTop: 0, zoom: { value: 1 }, gridSize: gridSize ?? 20, gridModeEnabled: gridSize !== null, selectedElementIds: { [element.id]: true } } as AppState;
  const editor = new LinearElementEditor(element, scene.getNonDeletedElementsMap());
  const app = { state, getEffectiveGridSize: () => gridSize } as unknown as Parameters<typeof LinearElementEditor.handlePointerDown>[1];
  const capture = { scheduleCapture() {} } as unknown as Parameters<typeof LinearElementEditor.handlePointerDown>[2];
  const event = { ctrlKey: false, metaKey: false, shiftKey: false, altKey: false } as unknown as Parameters<typeof LinearElementEditor.handlePointerDown>[0];
  const down = LinearElementEditor.handlePointerDown(event, app, capture, point, editor, scene).linearElementEditor;
  if (!down) throw new Error("Source rejected segment handle");
  return { scene, state, editor: down };
}

function sourceRelease(source: ReturnType<typeof sourceGesture>) {
  const element = LinearElementEditor.getElement(source.editor.elementId, source.scene.getNonDeletedElementsMap());
  if (element) source.scene.mutateElement(element, {});
}

test("elbow creation retains inside bindings for shapes that enclosed the start of the gesture", async () => {
  const store = new DocumentStore();
  await store.execute("create_elements", { elements: [
    { id: "outer", type: "rectangle", x: 0, y: 0, width: 600, height: 400 },
    { id: "inner", type: "rectangle", x: 60, y: 100, width: 120, height: 120, backgroundColor: "#a5d8ff" },
    { id: "sibling", type: "rectangle", x: 360, y: 100, width: 120, height: 120 },
  ] });
  const before = semanticDocumentHash(store.document);
  await store.execute("run_action", { name: "changeArrowType", data: "elbow" });
  await store.execute("set_tool", { tool: "arrow" });
  await pointer(store, "down", 110, 160);
  await pointer(store, "move", 150, 160);
  expect(store.document.appState.suggestedBinding).toMatchObject({ element: { id: "inner" }, inside: true });
  await pointer(store, "move", 410, 160);
  expect(store.document.appState.suggestedBinding).toMatchObject({ element: { id: "sibling" }, inside: false });
  await pointer(store, "move", 260, 160);
  expect(store.document.appState.suggestedBinding).toMatchObject({ element: { id: "outer" }, inside: true });
  await pointer(store, "up", 260, 160);
  expect(arrow(store).startBinding).toMatchObject({ elementId: "inner", mode: "orbit" });
  expect(arrow(store).endBinding).toMatchObject({ elementId: "outer", mode: "inside" });
  await store.execute("undo");
  expect(semanticDocumentHash(store.document)).toBe(before);
});

test("click-placed elbows commit both inside bindings on the second press", async () => {
  const store = new DocumentStore();
  await store.execute("create_elements", { elements: [{ id: "box", type: "rectangle", x: 100, y: 100, width: 200, height: 200 }] });
  const before = semanticDocumentHash(store.document);
  await store.execute("run_action", { name: "changeArrowType", data: "elbow" });
  await store.execute("set_tool", { tool: "arrow" });
  await pointer(store, "down", 220, 200);
  await pointer(store, "up", 220, 200);
  await pointer(store, "move", 260, 220);
  await pointer(store, "down", 260, 220);
  expect(arrow(store).startBinding).toMatchObject({ elementId: "box", mode: "inside" });
  expect(arrow(store).endBinding).toMatchObject({ elementId: "box", mode: "inside" });
  expect(store.ui.multiElementId).toBeUndefined();
  await store.execute("undo");
  expect(semanticDocumentHash(store.document)).toBe(before);
});

test("elbow knobs expose actual source midpoints and distinguish fixed, phantom and short segments", async () => {
  const store = fixture();
  await store.execute("select", { ids: ["elbow"] });
  const state = { ...getDefaultAppState(), zoom: { value: 1 } } as AppState;
  const scene = new Scene(store.document.elements, { skipValidation: true });
  const points = LinearElementEditor.getEditorMidPoints(arrow(store), scene.getNonDeletedElementsMap(), state);
  expect((await store.snapshot()).ui!.linearMidpoints).toEqual(points.flatMap((point, index) => point ? [{ index: index + 1, x: point[0], y: point[1], elbowed: true, phantom: true, radius: LinearElementEditor.POINT_HANDLE_SIZE / 2 }] : []));
  await pointer(store, "down", 140, 110); await pointer(store, "move", 170, 110); await pointer(store, "up", 170, 110);
  expect((await store.snapshot()).ui!.linearMidpoints.find(point => point.index === 2)).toMatchObject({ phantom: false });
  await store.execute("set_viewport", { zoom: 0.05 });
  const zoomed = { ...state, zoom: { value: 0.05 } } as AppState;
  const expected = LinearElementEditor.getEditorMidPoints(arrow(store), new Scene(store.document.elements, { skipValidation: true }).getNonDeletedElementsMap(), zoomed).filter(Boolean);
  expect((await store.snapshot()).ui!.linearMidpoints).toHaveLength(expected.length);
  expect(expected.length).toBeLessThan(points.filter(Boolean).length);

  const line = new DocumentStore(parseDocument({ type: "excalidraw", version: 2, source: "test", elements: [{ id: "line", type: "line", x: 0, y: 0, width: 200, height: 0, points: [[0, 0], [200, 0]] }], files: {}, appState: {} }));
  await line.execute("select", { ids: ["line"] });
  expect((await line.snapshot()).ui!.linearMidpoints).toEqual([{ index: 1, x: 100, y: 0 }]);
});

test("elbow drags follow source routing and its changing segment index, grid and Ctrl behavior with one undo", async () => {
  const store = fixture();
  await store.execute("select", { ids: ["elbow"] });
  await store.execute("set_viewport", { gridSize: 20 });
  const initial = semanticDocumentHash(store.document), before = content(store.document.elements);
  const source = sourceGesture(store.document, { x: 80, y: 30 }, 20);
  await pointer(store, "down", 80, 30);
  for (const point of [{ x: 111, y: 73, ctrl: false }, { x: 113, y: 87, ctrl: true }]) {
    const [x, y] = getGridPoint(point.x, point.y, (point.ctrl ? null : 20) as NullableGridSize);
    const next = LinearElementEditor.moveFixedSegment(source.editor, source.editor.initialState.segmentMidpoint.index!, x, y, source.scene);
    source.editor = { ...source.editor, isDragging: true, initialState: next.initialState, segmentMidPointHoveredCoords: next.segmentMidPointHoveredCoords };
    await pointer(store, "move", point.x, point.y, { ctrl: point.ctrl });
    expect(content(store.document.elements)).toEqual(content(source.scene.getElementsIncludingDeleted()));
    expect(store.document.appState.selectedLinearElement?.initialState.segmentMidpoint).toEqual(source.editor.initialState.segmentMidpoint);
  }
  expect(source.editor.initialState.segmentMidpoint.index).toBe(2);
  sourceRelease(source);
  await pointer(store, "up", 113, 87, { ctrl: true });
  expect(content(store.document.elements)).toEqual(content(source.scene.getElementsIncludingDeleted()));
  const moved = semanticDocumentHash(store.document);
  expect(moved).not.toBe(initial);
  expect(store.document.appState.selectedLinearElement?.isDragging).toBe(false);
  await store.execute("undo"); expect(content(store.document.elements)).toEqual(before);
  expect(semanticDocumentHash(store.document)).toBe(initial);
  expect((await store.snapshot()).canUndo).toBe(false);
  await store.execute("redo"); expect(semanticDocumentHash(store.document)).toBe(moved);
});

test("idle elbow hover follows source endpoint precedence and publishes only changed presentation", async () => {
  const store = fixture();
  await store.execute("select", { ids: ["elbow"] });
  const baseline = semanticDocumentHash(store.document), initial = await store.snapshot(), revision = store.revision;
  await pointer(store, "move", 140, 110);
  expect([...store.document.appState.selectedLinearElement!.segmentMidPointHoveredCoords!]).toEqual([140, 110]);
  expect(store.revision).toBe(revision + 1);
  const hovered = await store.snapshot();
  expect(hovered.ui!.linearFeedbackLayer!.version).not.toBe(initial.ui!.linearFeedbackLayer!.version);
  expect(hovered.layers).toBe(initial.layers);
  await pointer(store, "move", 140, 110);
  expect(store.revision).toBe(revision + 1);
  expect(await store.snapshot(store.revision)).toMatchObject({ unchanged: true });
  await pointer(store, "move", 20, 30);
  expect(store.document.appState.selectedLinearElement).toMatchObject({ hoverPointIndex: 0, segmentMidPointHoveredCoords: null });
  await pointer(store, "move", 500, 500);
  expect(store.document.appState.selectedLinearElement).toMatchObject({ hoverPointIndex: -1, segmentMidPointHoveredCoords: null });
  expect(semanticDocumentHash(store.document)).toBe(baseline);
  expect(store.dirty).toBe(false);
  expect((await store.snapshot()).canUndo).toBe(false);
});

test("bound labeled elbow segment reset uses source deletion, keeps bindings and is independently undoable", async () => {
  const builder = new DocumentStore();
  await builder.execute("create_elements", { elements: [{ id: "from", type: "rectangle", x: -100, y: -50, width: 100, height: 100 }, { id: "to", type: "rectangle", x: 250, y: 180, width: 100, height: 100 }] });
  await builder.execute("connect", { fromId: "from", toId: "to", label: "Route", elbowed: true });
  const store = new DocumentStore(structuredClone(builder.document));
  const id = arrow(store).id;
  await store.execute("select", { ids: [id] });
  const before = content(store.document.elements), bindings = [arrow(store).startBinding, arrow(store).endBinding];
  const knob = (await store.snapshot()).ui!.linearMidpoints.find(point => point.index === 2)!;
  expect(knob).toBeDefined();
  const source = sourceGesture(store.document, knob, null);
  const next = LinearElementEditor.moveFixedSegment(source.editor, knob.index, knob.x + 50, knob.y + 30, source.scene);
  await pointer(store, "down", knob.x, knob.y); await pointer(store, "move", knob.x + 50, knob.y + 30);
  sourceRelease(source);
  await pointer(store, "up", knob.x + 50, knob.y + 30);
  expect(content(store.document.elements)).toEqual(content(source.scene.getElementsIncludingDeleted()));
  expect([arrow(store).startBinding, arrow(store).endBinding]).toEqual(bindings);
  const label = store.document.elements.find(element => element.type === "text")!;
  const labelPosition = LinearElementEditor.getBoundTextElementPosition(arrow(store), label as Parameters<typeof LinearElementEditor.getBoundTextElementPosition>[1], new Map(store.document.elements.map(element => [element.id, element])));
  expect(labelPosition).toEqual(LinearElementEditor.getBoundTextElementPosition(source.scene.getNonDeletedElement(id)! as ReturnType<typeof arrow>, label as Parameters<typeof LinearElementEditor.getBoundTextElementPosition>[1], source.scene.getNonDeletedElementsMap()));
  const moved = content(store.document.elements);
  const point = next.segmentMidPointHoveredCoords!;
  LinearElementEditor.deleteFixedSegment(source.scene.getNonDeletedElement(id)! as ReturnType<typeof arrow>, source.scene, next.initialState.segmentMidpoint.index!);
  await pointer(store, "down", point[0], point[1], { clickCount: 2 });
  expect(content(store.document.elements)).toEqual(content(source.scene.getElementsIncludingDeleted()));
  expect(arrow(store).fixedSegments ?? []).toEqual([]);
  expect(store.ui.editingTextId).toBeUndefined();
  await store.execute("undo"); expect(content(store.document.elements)).toEqual(moved);
  await store.execute("undo"); expect(content(store.document.elements)).toEqual(before);
});

test("source release removes collapsed elbow segments before dirty and history capture, preserving redo", async () => {
  const original = fixture();
  const store = new DocumentStore({ ...original.document, elements: original.document.elements.map(element => isElbowArrow(element) ? { ...element, startIsSpecial: null, endIsSpecial: null } : element) });
  await store.execute("create_elements", { elements: [{ id: "redo-target", type: "rectangle", x: 500, y: 500, width: 100, height: 80 }] });
  await store.execute("undo");
  await store.execute("select", { ids: ["elbow"] });
  const baseline = semanticDocumentHash(store.document), before = content(store.document.elements);
  expect(store.dirty).toBe(false);
  expect((await store.snapshot()).canRedo).toBe(true);
  const source = sourceGesture(store.document, { x: 80, y: 30 }, null);
  LinearElementEditor.moveFixedSegment(source.editor, 1, 80, 190, source.scene);
  await pointer(store, "down", 80, 30); await pointer(store, "move", 80, 190);
  expect(content(store.document.elements)).toEqual(content(source.scene.getElementsIncludingDeleted()));
  expect(semanticDocumentHash(store.document)).not.toBe(baseline);
  sourceRelease(source);
  expect(content(source.scene.getElementsIncludingDeleted())).toEqual(before);
  await pointer(store, "up", 80, 190);
  expect(content(store.document.elements)).toEqual(content(source.scene.getElementsIncludingDeleted()));
  expect(semanticDocumentHash(store.document)).toBe(baseline);
  expect(arrow(store).fixedSegments).toBeNull();
  expect(store.dirty).toBe(false);
  expect(await store.execute("undo")).toMatchObject({ changed: false });
  expect((await store.snapshot()).canRedo).toBe(true);

  await pointer(store, "down", 80, 30); await pointer(store, "move", 80, 190);
  const failure = spyOn(LinearElementEditor, "handlePointerUp").mockImplementation(() => { throw new Error("Controlled failure after release normalization"); });
  try { await rejects(pointer(store, "up", 80, 190), { code: "GESTURE_FAILED" }); }
  finally { failure.mockRestore(); }
  expect(semanticDocumentHash(store.document)).toBe(baseline);
  expect(store.dirty).toBe(false);
  expect((await store.snapshot()).canUndo).toBe(false);
  expect((await store.snapshot()).canRedo).toBe(true);
  await store.execute("redo");
  expect(store.document.elements.find(element => element.id === "redo-target")?.isDeleted).toBe(false);
});

test("endpoint releases use the same source normalization after point dragging and binding", async () => {
  for (const point of [{ x: 20, y: 30, toX: -20, toY: 70 }, { x: 260, y: 190, toX: 300, toY: 220 }]) {
    const store = fixture();
    await store.execute("select", { ids: ["elbow"] });
    const before = content(store.document.elements), source = sourceGesture(store.document, point, null);
    const session = new NativeActionSession(); session.values.getEffectiveGridSize = () => null;
    const event = { ctrlKey: false, metaKey: false, shiftKey: false, altKey: false } as PointerEvent;
    await pointer(store, "down", point.x, point.y);
    for (const phase of ["move", "up"] as const) {
      const state = { ...source.state, selectedLinearElement: source.editor };
      const next = LinearElementEditor.handlePointDragging(event, session.forScene(source.scene, state), point.toX, point.toY, source.editor);
      if (next?.selectedLinearElement) source.editor = next.selectedLinearElement;
      if (phase === "up") {
        const element = LinearElementEditor.getElement(source.editor.elementId, source.scene.getNonDeletedElementsMap())!;
        if (!isElbowArrow(element)) throw new Error("Source endpoint changed arrow type");
        bindOrUnbindBindingElement(element, new Map((source.editor.selectedPointsIndices ?? []).map(index => [index, { point: element.points[index]!, isDragging: false }])), point.toX, point.toY, source.scene, { ...state, selectedLinearElement: source.editor }, { altKey: false, gridSize: null as NullableGridSize });
        sourceRelease(source);
      }
      await pointer(store, phase, point.toX, point.toY);
      expect(content(store.document.elements)).toEqual(content(source.scene.getElementsIncludingDeleted()));
    }
    expect(store.document.appState.selectedLinearElement?.isDragging).toBe(false);
    await store.execute("undo"); expect(content(store.document.elements)).toEqual(before);
    expect((await store.snapshot()).canUndo).toBe(false);
  }
});

test("clicks and cancelled or rejected elbow drags cannot leave route changes or steal gesture ownership", async () => {
  const store = fixture();
  await store.execute("select", { ids: ["elbow"] });
  const baseline = semanticDocumentHash(store.document);
  await pointer(store, "down", 140, 110); await pointer(store, "up", 140, 110);
  await pointer(store, "down", 140, 110, { clickCount: 2 });
  expect(semanticDocumentHash(store.document)).toBe(baseline);
  expect((await store.snapshot()).canUndo).toBe(false);
  await pointer(store, "down", 140, 110);
  for (const phase of ["move", "up"] as const) await rejects(store.execute("ui.pointer", { phase, x: 180, y: 110 }, foreign), { code: "BUSY" });
  await rejects(store.execute("cancel_gesture", {}, foreign), { code: "BUSY" });
  expect(semanticDocumentHash(store.document)).toBe(baseline);
  await pointer(store, "move", 180, 110);
  const moved = semanticDocumentHash(store.document);
  await rejects(pointer(store, "move", Number.NaN, 110), { code: "INVALID_PARAMS" });
  expect(semanticDocumentHash(store.document)).toBe(moved);
  await store.execute("cancel_gesture", {}, owner);
  expect(semanticDocumentHash(store.document)).toBe(baseline);
  expect(store.dirty).toBe(false);
  expect((await store.snapshot()).canUndo).toBe(false);
  await pointer(store, "up", 200, 110);
  expect(semanticDocumentHash(store.document)).toBe(baseline);
  await pointer(store, "down", 140, 110); await pointer(store, "move", 185, 110);
  await store.execute("ui.key", { key: "Escape" }, owner);
  expect(semanticDocumentHash(store.document)).toBe(baseline);
  expect((await store.snapshot()).canUndo).toBe(false);

  await store.execute("select", { ids: ["elbow"] });
  await pointer(store, "down", 140, 110);
  const move = LinearElementEditor.moveFixedSegment;
  const failure = spyOn(LinearElementEditor, "moveFixedSegment").mockImplementation((...args) => {
    move(...args);
    throw new Error("Controlled failure after source routing");
  });
  try { await rejects(pointer(store, "move", 190, 110), { code: "GESTURE_FAILED" }); }
  finally { failure.mockRestore(); }
  expect(semanticDocumentHash(store.document)).toBe(baseline);
  expect(store.dirty).toBe(false);
  expect((await store.snapshot()).canUndo).toBe(false);
});
