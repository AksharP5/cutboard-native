import { expect, test } from "bun:test";
import { loadImage } from "@napi-rs/canvas";
import { createUserAgentDescriptor } from "@excalidraw/common";
import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { SceneHitTest } from "../engine/hit";
import { renderLayers } from "../engine/render";
import { createNativeCanvas, getDefaultAppState } from "../engine/upstream";

const frame = { id: "frame", type: "frame", x: 0, y: 0, width: 300, height: 300 };
const editorInterface = { formFactor: "desktop", desktopUIMode: "full", userAgent: createUserAgentDescriptor(""), isTouchScreen: false, canFitSidebar: true, isLandscape: true } as const;

test("frame arrows and their labels render and hit outside their frame while ordinary children remain clipped", async () => {
  const { elements } = parseDocument({ type: "excalidraw", elements: [
    { id: "arrow", type: "arrow", x: 100, y: 150, width: 550, height: 0, points: [[0, 0], [550, 0]], frameId: "frame", seed: 1, roughness: 0, strokeWidth: 2, boundElements: [{ id: "label", type: "text" }] },
    { id: "label", type: "text", x: 330, y: 137.5, width: 90, height: 25, text: "Cross frame", originalText: "Cross frame", fontFamily: 2, fontSize: 20, lineHeight: 1.25, containerId: "arrow", frameId: "frame" },
    { id: "child", type: "rectangle", x: 280, y: 220, width: 80, height: 40, frameId: "frame", backgroundColor: "#ff0000", fillStyle: "solid", strokeColor: "transparent", roughness: 0 },
    frame,
  ] });
  const before = structuredClone(elements), state = { ...getDefaultAppState(), width: 1000, height: 500, offsetLeft: 0, offsetTop: 0 };
  const query = new SceneHitTest(elements, state, { editorInterface });
  expect(query.getElementAtPosition(470, 150)?.id).toBe("arrow");
  expect(query.getElementAtPosition(375, 150)?.id).toBe("arrow");
  expect(query.getElementAtPosition(375, 150, { includeBoundTextElement: true })?.id).toBe("label");
  expect(query.getElementAtPosition(340, 240)).toBeNull();
  const layers = await renderLayers(elements, state, {});
  const alpha = async (id: string, x: number, y: number) => {
    const layer = layers.find(layer => layer.id === id)!;
    const context = createNativeCanvas(layer.width, layer.height).getContext("2d");
    context.drawImage(await loadImage(Buffer.from(layer.svg)), 0, 0);
    return context.getImageData(x - layer.x, y - layer.y, 1, 1).data[3];
  };
  expect(await alpha("arrow", 470, 150)).toBeGreaterThan(0);
  expect(await alpha("child", 340, 240)).toBe(0);
  expect(elements).toEqual(before);
});

test("nudging both arrow ends outside their frame detaches membership and undo restores it", async () => {
  const store = new DocumentStore(parseDocument({ type: "excalidraw", elements: [frame,
    { id: "arrow", type: "arrow", x: 291, y: 50, width: 5, height: 0, points: [[0, 0], [5, 0]], frameId: "frame" },
  ] }));
  try {
    await store.execute("select", { ids: ["arrow"] });
    for (let step = 0; step < 2; step++) {
      await store.execute("ui.key", { key: "ArrowRight", shift: true });
      await store.execute("ui.key", { key: "ArrowRight", shift: true, phase: "up" });
      expect(store.document.elements.find(element => element.id === "arrow")!.frameId).toBe(step ? null : "frame");
    }
    await store.execute("undo");
    expect(store.document.elements.find(element => element.id === "arrow")).toMatchObject({ x: 296, frameId: "frame" });
  } finally { store.dispose(); }
});

test("dragging an arrow endpoint out of its frame clears stale membership", async () => {
  const store = new DocumentStore(parseDocument({ type: "excalidraw", elements: [frame,
    { id: "arrow", type: "arrow", x: 100, y: 150, width: 550, height: 0, points: [[0, 0], [550, 0]], frameId: "frame" },
  ] }));
  try {
    await store.execute("select", { ids: ["arrow"] });
    await store.execute("ui.pointer", { phase: "down", x: 100, y: 150 });
    await store.execute("ui.pointer", { phase: "move", x: 400, y: 200 });
    await store.execute("ui.pointer", { phase: "up", x: 400, y: 200 });
    expect(store.document.elements.find(element => element.id === "arrow")!.frameId).toBeNull();
    await store.execute("undo");
    expect(store.document.elements.find(element => element.id === "arrow")!.frameId).toBe("frame");
  } finally { store.dispose(); }
});

test("deleted children above a frame do not lift newly drawn children above it", async () => {
  const store = new DocumentStore(parseDocument({ type: "excalidraw", elements: [
    { id: "child", type: "rectangle", x: 100, y: 20, width: 20, height: 20, frameId: "frame" }, frame,
    { id: "deleted", type: "rectangle", x: 100, y: 60, width: 20, height: 20, frameId: "frame", isDeleted: true },
  ] }));
  try {
    await store.execute("set_tool", { tool: "rectangle" });
    await store.execute("ui.pointer", { phase: "down", x: 20, y: 20 });
    await store.execute("ui.pointer", { phase: "move", x: 40, y: 40 });
    await store.execute("ui.pointer", { phase: "up", x: 40, y: 40 });
    const created = store.document.elements.find(element => !["child", "frame", "deleted"].includes(element.id))!;
    expect(created.frameId).toBe("frame");
    expect(store.document.elements.map(element => element.id)).toEqual(["child", created.id, "frame", "deleted"]);
    await store.execute("undo");
    expect(store.document.elements.filter(element => !element.isDeleted).map(element => element.id)).toEqual(["child", "frame"]);
  } finally { store.dispose(); }
});
