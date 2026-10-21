import { expect, spyOn, test } from "bun:test";
import { rejects } from "node:assert/strict";
import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { DocumentHistory, semanticDocumentHash } from "../engine/history";
import { SceneHitTest } from "../engine/hit";
import { LinearElementEditor, Scene, getDefaultAppState, isLinearElement, pointFrom, type AppState, type LocalPoint } from "../engine/upstream";

const owner = { clientId: "human" }, foreign = { clientId: "agent" };
const away = { x: 10, y: 400 };
const move = (store: DocumentStore, point = away, extra = {}) => store.execute("ui.pointer", { phase: "move", ...point, ...extra }, owner);
function fixture(labeled = true, elbowed = false) {
  return new DocumentStore(parseDocument({ type: "excalidraw", version: 2, source: "idle-linear-hover-test", retained: { nested: [1, "value"] },
    elements: [{ id: "arrow", type: "arrow", x: 20, y: 30, width: 400, height: 100, elbowed,
      points: elbowed ? [[0, 0], [200, 0], [200, 100], [400, 100]] : [[0, 0], [400, 100]],
      boundElements: labeled ? [{ id: "label", type: "text" }] : [], customData: { retained: true } },
    ...(labeled ? [{ id: "label", type: "text", x: 0, y: 0, width: 160, height: 50, fontSize: 20,
      text: "Label\nsecond line", originalText: "Label\nsecond line", containerId: "arrow", customData: { labelExtra: true } }] : [])],
    appState: { nativeExtension: { values: [1, 2] } }, files: { unused: { id: "unused", mimeType: "image/png", created: 1,
      dataURL: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jFoAAAAAASUVORK5CYII=" } } }));
}
async function ready(store: DocumentStore) {
  await store.execute("select", { ids: ["arrow"] });
  await move(store);
  expect(store.document.appState.selectedLinearElement).toMatchObject({ elementId: "arrow" });
}
function sourceHover(store: DocumentStore, point: { x: number; y: number }) {
  const element = store.document.elements.find(element => element.id === "arrow")!;
  if (!isLinearElement(element)) throw new Error("Missing linear fixture");
  const state = { ...getDefaultAppState(), ...store.document.appState, zoom: { value: store.ui.zoom } } as AppState;
  const map = new Map(store.document.elements.map(element => [element.id, element]));
  const hoverPointIndex = LinearElementEditor.getPointIndexUnderCursor(element, map, state.zoom, point.x, point.y);
  const midpoint = LinearElementEditor.isPointHandle(element, hoverPointIndex) ? null : LinearElementEditor.getSegmentMidpointHitCoords(state.selectedLinearElement!, point, state, map);
  return { hoverPointIndex, segmentMidPointHoveredCoords: midpoint };
}

test("warmed idle hover uses source presentation queries without cloning, scene normalization or history", async () => {
  for (const [labeled, elbowed] of [[true, false], [false, true]]) {
    const store = fixture(labeled, elbowed);
    await store.execute("create_elements", { elements: [{ id: "redo", type: "rectangle", x: 700, y: 700, width: 40, height: 40 }] });
    await store.execute("undo"); await ready(store);
    const initial = await store.snapshot(), baseline = structuredClone(store.document), hash = semanticDocumentHash(store.document), elements = store.document.elements;
    const descriptor = store.ui.arrowLabelDrag;
    const labelPoint = descriptor ? { x: descriptor.x + 4, y: descriptor.y + descriptor.height - 3 } : { x: 220, y: 80 };
    const checkpoints = Reflect.get(store, "checkpointNeeded");
    const clones = spyOn(globalThis, "structuredClone"), scenes = spyOn(Scene.prototype, "replaceAllElements");
    const captures = spyOn(DocumentHistory.prototype, "capture"), observations = spyOn(DocumentHistory.prototype, "observeAppState");
    try {
      for (const point of [labelPoint, { x: 20, y: 30 }, away]) {
        const expected = sourceHover(store, point);
        await move(store, point);
        expect(store.document.appState.selectedLinearElement).toMatchObject(expected);
        const revision = store.revision;
        await move(store, point); expect(store.revision).toBe(revision);
      }
      await move(store, away, { ctrl: true });
      expect(store.document.appState.isBindingEnabled).toBe(false);
      const heldRevision = store.revision;
      await move(store, away, { ctrl: true }); expect(store.revision).toBe(heldRevision);
      await move(store, away); expect(store.document.appState.isBindingEnabled).toBe(true);
      expect(clones.mock.calls).toHaveLength(0); expect(scenes.mock.calls).toHaveLength(0);
      expect(captures.mock.calls).toHaveLength(0); expect(observations.mock.calls).toHaveLength(0);
    } finally { clones.mockRestore(); scenes.mockRestore(); captures.mockRestore(); observations.mockRestore(); }
    expect(store.document.elements).toBe(elements);
    expect(store.document.elements).toEqual(baseline.elements);
    expect(store.document.files).toEqual(baseline.files);
    expect(store.document.retained).toEqual(baseline.retained);
    expect(Reflect.get(store.document.appState, "nativeExtension")).toEqual(Reflect.get(baseline.appState, "nativeExtension"));
    expect(semanticDocumentHash(store.document)).toBe(hash); expect(store.dirty).toBe(false);
    expect(Reflect.get(store, "checkpointNeeded")).toBe(checkpoints);
    const after = await store.snapshot(); expect(after.layers).toBe(initial.layers);
    expect(after.canUndo).toBe(false); expect(after.canRedo).toBe(true);
    expect(await store.snapshot(store.revision)).toMatchObject({ unchanged: true });
    await store.execute("redo"); expect(store.document.elements.find(element => element.id === "redo")?.isDeleted).toBe(false);
  }
});

test("hover stages source queries before presentation writes and preserves guarded render invalidation", async () => {
  const store = fixture(); await ready(store);
  const bounds = store.ui.arrowLabelDrag!;
  const point = { x: bounds.x + 5, y: bounds.y + bounds.height - 3 };
  await move(store, point);
  expect(store.ui.arrowLabelDrag?.cursor).toBe("grab");
  const document = structuredClone(store.document), ui = structuredClone(store.ui), revision = store.revision;
  const pointer = structuredClone(Reflect.get(store, "lastPointer"));
  const query = spyOn(SceneHitTest.prototype, "isBoundTextGrabbable").mockImplementation(() => { throw new Error("Controlled read-only source query failure"); });
  try {
    await rejects(move(store, { x: point.x + 1, y: point.y }, { ctrl: true }), /Controlled read-only source query failure/);
    expect(store.document).toEqual(document); expect(store.ui).toEqual(ui); expect(store.revision).toBe(revision);
    expect(Reflect.get(store, "lastPointer")).toEqual(pointer);
    query.mockClear();
    await rejects(move(store, point, { expectedRevision: revision - 1 }), { code: "REVISION_CONFLICT" });
    expect(query.mock.calls).toHaveLength(0); expect(store.revision).toBe(revision);
  } finally { query.mockRestore(); }

  const before = await store.snapshot();
  await store.execute("update_elements", { updates: [{ id: "arrow", fields: { strokeColor: "#ff0000" } }] });
  await move(store, { x: 20, y: 30 });
  const after = await store.snapshot();
  expect(after.layers!.find(layer => layer.id === "arrow")!.version).not.toBe(before.layers!.find(layer => layer.id === "arrow")!.version);
});

test("missing or unnormalized editors warm through the existing transaction and active leases keep their guards", async () => {
  const store = fixture(); await store.execute("select", { ids: ["arrow"] });
  expect(store.document.appState.selectedLinearElement).toBeFalsy();
  const first = spyOn(globalThis, "structuredClone");
  try { await move(store); expect(first.mock.calls.length).toBeGreaterThan(0); }
  finally { first.mockRestore(); }
  expect(store.document.appState.selectedLinearElement).toMatchObject({ elementId: "arrow" });
  Object.assign(store.document.appState.selectedLinearElement!, { elementId: "stale-editor" });
  const mismatched = spyOn(globalThis, "structuredClone");
  try { await move(store); expect(mismatched.mock.calls.length).toBeGreaterThan(0); }
  finally { mismatched.mockRestore(); }
  expect(store.document.appState.selectedLinearElement).toMatchObject({ elementId: "arrow" });
  const element = store.document.elements.find(element => element.id === "arrow")!;
  if (!isLinearElement(element)) throw new Error("Missing linear fixture");
  Object.assign(element, { points: [pointFrom<LocalPoint>(10, 10), ...element.points.slice(1)] });
  const fallback = spyOn(globalThis, "structuredClone");
  try { await move(store); expect(fallback.mock.calls.length).toBeGreaterThan(0); }
  finally { fallback.mockRestore(); }

  const owned = fixture(); await ready(owned);
  const bounds = owned.ui.arrowLabelDrag!, start = { x: bounds.x + 5, y: bounds.y + bounds.height - 3 };
  await owned.execute("ui.pointer", { phase: "down", ...start }, owner);
  const before = structuredClone(owned.document), revision = owned.revision;
  await rejects(owned.execute("ui.pointer", { phase: "move", x: start.x + 50, y: start.y }, foreign), { code: "BUSY" });
  expect(owned.document).toEqual(before); expect(owned.revision).toBe(revision);
  await move(owned, { x: start.x + 50, y: start.y });
  expect(semanticDocumentHash(owned.document)).not.toBe(semanticDocumentHash(before));
  await owned.execute("cancel_gesture", {}, owner);
  await owned.execute("begin_text_edit", { id: "label" }, owner);
  const text = structuredClone(owned.document);
  await rejects(owned.execute("ui.pointer", { phase: "move", ...start }, foreign), { code: "BUSY" });
  expect(owned.document).toEqual(text);

  const line = new DocumentStore(); await line.execute("set_tool", { tool: "line" });
  await line.execute("ui.pointer", { phase: "down", x: 100, y: 100 }, owner);
  await line.execute("ui.pointer", { phase: "up", x: 100, y: 100 }, owner);
  expect(line.ui.multiElementId).toBeTruthy();
  const version = line.document.elements[0]!.version;
  await move(line, { x: 240, y: 180 });
  expect(line.document.elements[0]!.version).toBeGreaterThan(version);
  expect(line.hasPendingGesture).toBe(true);
});
