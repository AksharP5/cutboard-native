import { expect, test } from "bun:test";
import { AppSelection } from "@excalidraw/excalidraw/components/App.selection";
import { AppSelectionTool } from "@excalidraw/excalidraw/components/App.selectionTool";
import { CURSOR_TYPE, DEFAULT_COLLISION_THRESHOLD } from "@excalidraw/common";
import type { PointerDownState } from "@excalidraw/excalidraw/types";
import { DocumentStore } from "../engine/document";
import { getDefaultAppState, Scene, type AppState, type ExcalidrawElement } from "../engine/upstream";

function strictHost(values: Record<string, unknown>) {
  return new Proxy(values, { get(target, key) {
    if (Object.hasOwn(target, key)) return Reflect.get(target, key);
    throw new Error(`Unexpected upstream selection host property ${String(key)}`);
  } });
}

function sourceRelease(store: DocumentStore, point: readonly [number, number], hitId?: string, shift = false, dragged = false) {
  const scene = new Scene(store.document.elements, { skipValidation: true });
  let state: AppState = { ...getDefaultAppState(), width: 1280, height: 800, offsetLeft: 0, offsetTop: 0, selectedElementIds: Object.fromEntries(store.ui.selectedIds.map(id => [id, true])) };
  const values: Record<string, unknown> = {
    get state() { return state; }, scene,
    setState(update: Partial<AppState> | ((previous: AppState) => Partial<AppState>)) { state = { ...state, ...(typeof update === "function" ? update(state) : update) }; },
    finishImageCropping() { if (state.croppingElementId) throw new Error("This selection fixture has no image crop session"); },
    cursor: { set(value: string) { expect(value).toBe(CURSOR_TYPE.AUTO); } },
    getElementHitThreshold(element: ExcalidrawElement) { return Math.max(element.strokeWidth / 2 + 0.1, 0.85 * DEFAULT_COLLISION_THRESHOLD / state.zoom.value); },
  };
  const host = strictHost(values), selection = new AppSelection(host as unknown as ConstructorParameters<typeof AppSelection>[0]);
  values.selection = selection;
  const element = hitId ? scene.getNonDeletedElement(hitId) : null;
  const [x, y] = point;
  const pointer = strictHost({
    origin: { x, y }, boxSelection: { hasOccurred: false },
    hit: { element, allHitElements: element ? [element] : [], wasAddedToSelection: false, cycleTarget: null, hasBeenDuplicated: false, advancedListMarkers: [], editedTextId: null, hasHitCommonBoundingBoxOfSelectedElements: selection.isHittingCommonBoundingBoxOfSelectedElements({ x, y }, scene.getSelectedElements(state)), arrowLabel: false },
    drag: { hasOccurred: dragged, offset: null, origin: { x, y }, lastOffset: { x: 0, y: 0 }, blockDragging: false },
  }) as unknown as PointerDownState;
  new AppSelectionTool(host as unknown as ConstructorParameters<typeof AppSelectionTool>[0]).handleSelectionOnPointerUp(
    strictHost({ shiftKey: shift }) as unknown as PointerEvent, pointer, scene.getNonDeletedElementsMap(),
  );
  return Object.keys(state.selectedElementIds).filter(id => state.selectedElementIds[id]).sort();
}

async function overlappingSelection() {
  const store = new DocumentStore();
  await store.execute("create_elements", { elements: [
    { id: "a", type: "rectangle", x: 0, y: 0, width: 80, height: 80, backgroundColor: "#ff0000", fillStyle: "solid" },
    { id: "b", type: "rectangle", x: 150, y: 0, width: 80, height: 80, backgroundColor: "#ff0000", fillStyle: "solid" },
    { id: "c", type: "rectangle", x: 300, y: 0, width: 80, height: 80, backgroundColor: "#ff0000", fillStyle: "solid" },
  ] });
  await store.execute("select", { ids: ["a", "c"] });
  return store;
}

test("ordinary selection drags both shapes from empty space inside their common bounds", async () => {
  const store = new DocumentStore();
  await store.execute("create_elements", { elements: [
    { id: "a", type: "rectangle", x: 100, y: 100, width: 40, height: 40 },
    { id: "b", type: "rectangle", x: 220, y: 100, width: 40, height: 40 },
  ] });
  const source = new AppSelection({
    state: { ...getDefaultAppState(), selectedElementIds: { a: true, b: true } },
  } as unknown as ConstructorParameters<typeof AppSelection>[0]);
  expect(source.isHittingCommonBoundingBoxOfSelectedElements({ x: 180, y: 120 }, store.document.elements)).toBe(true);
  await store.execute("ui.pointer", { phase: "down", x: 180, y: 120 });
  await store.execute("ui.pointer", { phase: "move", x: 200, y: 150 });
  await store.execute("ui.pointer", { phase: "up", x: 200, y: 150 });
  expect(store.document.elements.map(element => [element.x, element.y])).toEqual([[120, 130], [240, 130]]);
  expect(store.ui.selectedIds).toEqual(["a", "b"]);
  await store.execute("undo");
  expect(store.document.elements.filter(element => !element.isDeleted).map(element => [element.x, element.y])).toEqual([[100, 100], [220, 100]]);
});

test("click release inside common bounds matches source clearing, selecting and Shift toggling", async () => {
  for (const fixture of [
    { point: [120, 40] as const, expected: [] },
    { point: [190, 40] as const, hitId: "b", expected: ["b"] },
    { point: [190, 40] as const, hitId: "b", shift: true, expected: ["a", "b", "c"] },
    { point: [40, 40] as const, hitId: "a", shift: true, expected: ["c"] },
  ]) {
    const store = await overlappingSelection(), before = structuredClone(store.document.elements);
    const expected = sourceRelease(store, fixture.point, fixture.hitId, fixture.shift);
    expect(expected).toEqual(fixture.expected);
    const [x, y] = fixture.point;
    await store.execute("ui.pointer", { phase: "down", x, y, shift: fixture.shift });
    expect(store.ui.selectedIds).toEqual(["a", "c"]);
    await store.execute("ui.pointer", { phase: "up", x, y, shift: fixture.shift });
    expect([...store.ui.selectedIds].sort()).toEqual(expected); expect(store.document.elements).toEqual(before);
  }
});

test("dragging an unselected shape inside common bounds keeps the previous selection until actual movement", async () => {
  const store = await overlappingSelection(), point = [190, 40] as const;
  const expected = sourceRelease(store, point, "b", false, true);
  expect(expected).toEqual(["a", "c"]);
  await store.execute("ui.pointer", { phase: "down", x: point[0], y: point[1] });
  expect(store.ui.selectedIds).toEqual(expected); expect(store.document.elements.map(element => element.x)).toEqual([0, 150, 300]);
  await store.execute("ui.pointer", { phase: "move", x: 210, y: 60 });
  await store.execute("ui.pointer", { phase: "up", x: 210, y: 60 });
  expect(store.ui.selectedIds).toEqual(expected); expect(store.document.elements.map(element => [element.x, element.y])).toEqual([[20, 20], [150, 0], [320, 20]]);
});

test("clicking only the transparent interior of a selected shape clears selection as upstream does", async () => {
  const store = new DocumentStore();
  await store.execute("create_elements", { elements: [{ id: "a", type: "rectangle", x: 0, y: 0, width: 80, height: 80 }] });
  const expected = sourceRelease(store, [40, 40], "a"), before = structuredClone(store.document.elements);
  expect(expected).toEqual([]);
  await store.execute("ui.pointer", { phase: "down", x: 40, y: 40 });
  await store.execute("ui.pointer", { phase: "up", x: 40, y: 40 });
  expect(store.ui.selectedIds).toEqual(expected); expect(store.document.elements).toEqual(before);
});
