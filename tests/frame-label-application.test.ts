import { expect, test } from "bun:test";
import { DocumentStore } from "../engine/document";
import { layoutFrameLabel } from "../engine/frame-labels";
import { frameLabelLayerId } from "../engine/render";
import { getDefaultAppState, newFrameElement, type AppState } from "../engine/upstream";

async function snapshot(store: DocumentStore) {
  const result = await store.snapshot();
  if ("unchanged" in result) throw new Error("Expected full snapshot");
  return result;
}

test("snapshots invalidate title overlays on zoom while clicks select and double-click titles rename without text creation", async () => {
  const store = new DocumentStore();
  await store.execute("create_elements", { elements: [{ id: "frame", type: "frame", x: 100, y: 200, width: 200, height: 120, name: "Roadmap", children: [] }] });
  const initial = await snapshot(store), titleId = frameLabelLayerId("frame", new Set(["frame"]));
  const body = initial.layers.find(layer => layer.id === "frame")!, label = initial.layers.find(layer => layer.id === titleId)!;
  await store.execute("set_viewport", { zoom: 0.25 });
  const zoomed = await snapshot(store);
  expect(zoomed.layers.find(layer => layer.id === "frame")).not.toBe(body);
  expect(zoomed.layers.find(layer => layer.id === titleId)!.version).not.toBe(label.version);
  const point = { x: 116, y: 153 };
  await store.execute("ui.pointer", { phase: "down", ...point }); await store.execute("ui.pointer", { phase: "up", ...point });
  expect(store.ui.selectedIds).toEqual(["frame"]);
  const before = structuredClone(store.document.elements), canUndo = (await snapshot(store)).canUndo;
  expect(await store.execute("ui.pointer", { phase: "down", clickCount: 2, ...point })).toMatchObject({ editFrameId: "frame", name: "Roadmap" });
  expect(store.document.elements).toEqual(before); expect(store.ui.textSessionId).toBeUndefined(); expect((await snapshot(store)).canUndo).toBe(canUndo);
  await store.execute("create_elements", { elements: [{ id: "cover", type: "rectangle", x: 90, y: 110, width: 230, height: 80, backgroundColor: "#ff0000" }] });
  expect(await store.execute("ui.pointer", { phase: "down", clickCount: 2, ...point })).toMatchObject({ editFrameId: "frame" });
  expect(store.document.elements.some(element => element.type === "text")).toBe(false);
});

test("hidden titles do not claim pointer hits and view mode retains visible labels without opening name editing", async () => {
  const frame = { ...newFrameElement({ x: 100, y: 200, width: 200, height: 120, name: "Roadmap" }), id: "frame" };
  const appState = { ...getDefaultAppState(), width: 800, height: 600, offsetLeft: 0, offsetTop: 0 } as AppState;
  const bounds = layoutFrameLabel(frame, appState)!.bounds, point = { x: bounds.x + 4, y: bounds.y + bounds.height / 2 };
  const hidden = new DocumentStore({ type: "excalidraw", version: 2, source: "test", elements: [frame], appState: { frameRendering: { ...appState.frameRendering, name: false } }, files: {} });
  await hidden.execute("ui.pointer", { phase: "down", ...point }); await hidden.execute("ui.pointer", { phase: "up", ...point });
  expect(hidden.ui.selectedIds).toEqual([]); expect((await snapshot(hidden)).layers.map(layer => layer.id)).toEqual(["frame"]);
  const visible = new DocumentStore({ type: "excalidraw", version: 2, source: "test", elements: [frame], appState: {}, files: {} });
  await visible.execute("set_interface", { viewMode: true });
  const result = await visible.execute("ui.pointer", { phase: "down", clickCount: 2, ...point });
  expect(result).not.toHaveProperty("editFrameId"); expect(visible.ui.textSessionId).toBeUndefined();
  expect((await snapshot(visible)).layers.at(-1)!.id).toBe(frameLabelLayerId("frame", new Set(["frame"])));
});
