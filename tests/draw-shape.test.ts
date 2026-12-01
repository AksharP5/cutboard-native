import { expect, test } from "bun:test";
import { loadImage } from "@napi-rs/canvas";
import { rasterizeSvg } from "./fixtures/render-svg";
import { ELEMENT_PENDING_DRAW_SHAPE_OPACITY } from "@excalidraw/common";
import { updateActiveTool } from "@excalidraw/excalidraw/appState";
import { createRedoAction, createUndoAction } from "@excalidraw/excalidraw/actions/actionHistory";
import { actionFinalize } from "@excalidraw/excalidraw/actions/actionFinalize";
import { snapScrollToDevicePixels } from "@excalidraw/excalidraw/renderer/helpers";
import { CaptureUpdateAction } from "@excalidraw/history";
import { NativeDrawShape } from "../engine/draw-shape";
import { resolveShortcut } from "../engine/actions";
import { DocumentStore } from "../engine/document";
import { parseDocument, serializeDocument } from "../engine/files";
import { semanticDocumentHash } from "../engine/history";
import { renderDrawShapePreview } from "../engine/render";
import { StateSubscription, type DocumentSnapshot } from "../engine/subscription";
import {
  Scene, convertToShape, createNativeCanvas, getDefaultAppState, isArrowElement,
  newElement, syncInvalidIndices, type AppState,
} from "../engine/upstream";

const human = { clientId: "human" }, agent = { clientId: "agent" };
const rectanglePath = [[40, 40], [90, 40], [140, 40], [190, 40], [240, 40], [240, 90], [240, 140], [240, 190], [190, 190], [140, 190], [90, 190], [40, 190], [40, 140], [40, 90], [40, 40]] as const;
const linePath = [[500, 100], [550, 100], [600, 100], [650, 100]] as const;
const smallPath = [[600, 100], [610, 105], [620, 100]] as const;
type Path = readonly (readonly [number, number])[];
const live = (store: DocumentStore) => store.document.elements.filter(element => !element.isDeleted);
const sourceState = (): AppState => {
  const state = getDefaultAppState();
  return { ...state, activeTool: updateActiveTool(state, { type: "autoshape" }), width: 800, height: 600, offsetLeft: 0, offsetTop: 0,
    currentItemBackgroundColor: "#ff0000", currentItemFillStyle: "solid", currentItemRoughness: 0, currentItemOpacity: 40 };
};
async function sketch(store: DocumentStore, points: Path) {
  await store.execute("set_tool", { tool: "autoshape" }, human);
  const [x, y] = points[0]!;
  expect(await store.execute("ui.pointer", { phase: "down", x, y }, human)).toMatchObject({ pointerMode: "samples" });
  for (const [x, y] of points.slice(1)) await store.execute("ui.pointer", { phase: "move", x, y }, human);
}

test("actual source recognition previews are transient, stable, and painted with source pending opacity", async () => {
  const state = sourceState(), scene = new Scene([]), documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, "document");
  const controller = new NativeDrawShape({ scene, state });
  try {
    controller.start(...rectanglePath[0]);
    for (const [x, y] of rectanglePath.slice(1)) controller.move(x, y);
    const preview = controller.preview!;
    const recognized = convertToShape(controller.points, state, scene.getNonDeletedElementsMap(), null, scene.getNonDeletedFramesLikes())!;
    expect(preview).toMatchObject({ type: "rectangle", x: recognized.x, y: recognized.y, width: recognized.width, height: recognized.height,
      opacity: ELEMENT_PENDING_DRAW_SHAPE_OPACITY, seed: 1 });
    expect(scene.getElementsIncludingDeleted()).toHaveLength(0);
    controller.move(40, 40); expect(controller.preview?.id).toBe(preview.id);
    expect(controller.layer("trail")?.svg).toContain('fill="rgba(0, 0, 0, 0.2)"');
    for (const scale of [1, 1.5, 2]) {
      const layer = renderDrawShapePreview([], { ...state, newElement: preview }, scale)!;
      const bitmap = await loadImage(await rasterizeSvg(layer.svg));
      const canvas = createNativeCanvas(bitmap.width, bitmap.height), context = canvas.getContext("2d");
      context.drawImage(bitmap, 0, 0);
      const sourceAlpha = Math.round(ELEMENT_PENDING_DRAW_SHAPE_OPACITY / 100 * 255);
      expect([...context.getImageData(100 * scale, 80 * scale, 1, 1).data]).toEqual([255, 0, 0, sourceAlpha]);
      expect([...context.getImageData(10 * scale, 10 * scale, 1, 1).data]).toEqual([0, 0, 0, 0]);
      context.fillStyle = "white"; context.fillRect(0, 0, canvas.width, canvas.height); context.drawImage(bitmap, 0, 0);
      expect([...context.getImageData(100 * scale, 80 * scale, 1, 1).data]).toEqual([255, 255 - sourceAlpha, 255 - sourceAlpha, 255]);
    }
    expect(controller.finish().elements).toMatchObject([{ id: preview.id, type: "rectangle", opacity: 40 }]);
    expect(controller.pending).toBe(false); expect(controller.layer("trail")).toBeNull();
  } finally { controller.cancel(); }
  expect(Object.getOwnPropertyDescriptor(globalThis, "document")).toEqual(documentDescriptor);
});

test("shared snapshots show the source rectangle preview without provisional saved elements and release captures once", async () => {
  const store = new DocumentStore(), before = semanticDocumentHash(store.document);
  await sketch(store, rectanglePath);
  const pending = await store.snapshot();
  expect(pending.ui!.drawShapeActive).toBe(true); expect(pending.layers).toHaveLength(2);
  expect(store.document.appState.newElement ?? null).toBeNull(); expect(live(store)).toHaveLength(0);
  expect(JSON.parse(serializeDocument(store.document.elements, store.document.appState, store.document.files)).elements).toEqual([]);
  expect(semanticDocumentHash(store.document)).toBe(before); expect(store.dirty).toBe(false); expect(pending.canUndo).toBe(false);
  expect(await store.execute("ui.key", { key: "h" }, human)).toMatchObject({ handled: false });
  await store.execute("ui.pointer", { phase: "up", x: 999, y: 999 }, human);
  expect(live(store)).toMatchObject([{ type: "rectangle", x: 40, y: 40, width: 200, height: 150 }]);
  expect(store.ui.tool).toBe("autoshape"); expect(store.ui.selectedIds).toEqual([]);
  expect((await store.snapshot()).layers!.map(layer => layer.id)).toEqual([live(store)[0]!.id]);
  await store.execute("ui.pointer", { phase: "up", x: 999, y: 999 }, human);
  await store.execute("undo"); expect(live(store)).toHaveLength(0); expect(await store.execute("undo")).toMatchObject({ changed: false });
  await store.execute("redo"); expect(live(store)).toHaveLength(1);
});

test("recognized Escape matches the source keyboard gate and retains preview, trail and redo until one release capture", async () => {
  const state = sourceState(), scene = new Scene([]), source = new NativeDrawShape({ scene, state });
  try {
    source.start(...rectanglePath[0]);
    for (const [x, y] of rectanglePath.slice(1)) source.move(x, y);
    const pendingState = { ...state, newElement: source.preview };
    expect(source.preview?.type).toBe("rectangle");
    expect(await resolveShortcut({ elements: [], appState: pendingState }, { key: "Escape" })).toBeNull();
    expect(actionFinalize.keyTest?.({ key: "Escape" } as KeyboardEvent, pendingState, syncInvalidIndices([]), {} as never)).toBe(false);
  } finally { source.cancel(); }

  const store = new DocumentStore(parseDocument({ type: "excalidraw", version: 2, elements: [
    { id: "existing", type: "rectangle", x: 500, y: 300, width: 80, height: 60 },
  ] }));
  const baseline = semanticDocumentHash(store.document);
  await store.execute("update_elements", { updates: [{ id: "existing", fields: { x: 520 } }] }); await store.execute("undo");
  await sketch(store, rectanglePath);
  const before = await store.snapshot(), document = structuredClone(store.document), ui = structuredClone(store.ui);
  expect(before.canRedo).toBe(true); expect(before.canUndo).toBe(false); expect(before.layers).toHaveLength(3);
  for (const phase of ["down", "up"] as const) {
    expect(await store.execute("ui.key", { key: "Escape", phase }, human)).toMatchObject({ handled: false });
    const after = await store.snapshot();
    expect(store.document).toEqual(document); expect(store.ui).toEqual(ui); expect(after.revision).toBe(before.revision);
    expect(after.layers).toBe(before.layers); expect(after.canUndo).toBe(false); expect(after.canRedo).toBe(true);
    expect(after.dirty).toBe(before.dirty); expect(store.ui.tool).toBe("autoshape");
  }
  await store.execute("ui.pointer", { phase: "up", x: 999, y: 999 }, human);
  expect(live(store)).toMatchObject([{ id: "existing", x: 500 }, { type: "rectangle", x: 40, y: 40, width: 200, height: 150 }]);
  expect((await store.snapshot()).canRedo).toBe(false);
  await store.execute("ui.pointer", { phase: "up", x: 999, y: 999 }, human);
  await store.execute("undo"); expect(semanticDocumentHash(store.document)).toBe(baseline);
  expect(await store.execute("undo")).toMatchObject({ changed: false });
  await store.execute("redo"); expect(live(store)).toHaveLength(2);

  await store.execute("undo"); await sketch(store, rectanglePath);
  await store.execute("cancel_gesture", {}, human);
  expect(semanticDocumentHash(store.document)).toBe(baseline); expect((await store.snapshot()).canRedo).toBe(true);
  expect((await store.snapshot()).layers!.map(layer => layer.id)).toEqual(["existing"]);
});

test("the recognized-preview Escape guard retains the existing line and unrecognized cancellation policy", async () => {
  for (const points of [linePath, smallPath]) {
    const store = new DocumentStore();
    await sketch(store, points);
    expect((await store.snapshot()).layers).toHaveLength(1);
    expect(await resolveShortcut({ elements: [], appState: sourceState() }, { key: "Escape" })).toEqual({ action: "deselect" });
    await store.execute("ui.key", { key: "Escape" }, human);
    expect(store.ui.tool).toBe("selection"); expect((await store.snapshot()).layers).toHaveLength(0);
    await store.execute("ui.pointer", { phase: "up", x: 999, y: 999 }, human);
    expect(live(store)).toHaveLength(0); expect((await store.snapshot()).canUndo).toBe(false); expect(store.dirty).toBe(false);
  }
});

test("line and unrecognized sketches have only the source trail, while human history stays blocked", async () => {
  for (const points of [linePath, smallPath]) {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [{ type: "rectangle", id: "existing", x: 0, y: 0, width: 100, height: 80 }] });
    await store.execute("update_elements", { updates: [{ id: "existing", fields: { x: 20 } }] }); await store.execute("undo");
    await sketch(store, points);
    const before = structuredClone(store.document), revision = store.revision;
    const pending = await store.snapshot(); expect(pending.layers).toHaveLength(2); expect(pending.canRedo).toBe(true);
    const state = sourceState(), scene = new Scene(before.elements), controller = new NativeDrawShape({ scene, state });
    try {
      controller.start(points[0][0], points[0][1]); for (const [x, y] of points.slice(1)) controller.move(x, y);
      expect(controller.preview).toBeNull();
      let updated = false;
      const history = { undo() { updated = true; }, redo() { updated = true; } } as unknown as Parameters<typeof createUndoAction>[0];
      const host = { drawShape: { hasPendingGesture: () => controller.pending }, flowchart: { isCreatingChart: false } } as Parameters<ReturnType<typeof createUndoAction>["perform"]>[3];
      for (const action of [createUndoAction(history), createRedoAction(history)]) {
        expect(action.perform(syncInvalidIndices(before.elements), state, undefined, host)).toMatchObject({ captureUpdate: CaptureUpdateAction.EVENTUALLY });
      }
      expect(updated).toBe(false);
    } finally { controller.cancel(); }
    for (const input of [{ key: "z", ctrl: true }, { key: "z", ctrl: true, shift: true }, { key: "y", ctrl: true }]) {
      expect(await store.execute("ui.key", input, human)).toMatchObject({ handled: false });
      expect(store.document).toEqual(before); expect(store.revision).toBe(revision);
    }
    for (const name of ["undo", "redo"]) {
      expect(await store.execute("run_action", { name }, human)).toMatchObject({ applied: false });
      expect(store.document).toEqual(before); expect(store.revision).toBe(revision);
    }
    await store.execute("set_tool", { tool: "hand" }, human);
    expect(live(store).map(element => element.type)).toEqual(points === linePath ? ["rectangle", "line"] : ["rectangle"]);
    expect((await store.snapshot()).canRedo).toBe(points === smallPath);
  }
});

test("source line finalization upgrades connectors, clips orbit bindings and ignores an unsampled release", async () => {
  for (const mode of ["connector", "inside", "disabled"] as const) {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [
      { id: "left", type: "rectangle", x: 0, y: 0, width: 100, height: 80 },
      { id: "right", type: "rectangle", x: 300, y: 0, width: 100, height: 80 },
    ] });
    const before = semanticDocumentHash(store.document);
    const points = mode === "inside" ? [[10, 40], [30, 40], [50, 40], [80, 40]] as const
      : [[50, 40], [100, 40], [150, 40], [200, 40], [250, 40], [350, 40]] as const;
    await sketch(store, points);
    await store.execute("ui.pointer", { phase: "up", x: 800, y: 400, ctrl: mode === "disabled" }, human);
    const result = live(store).at(-1)!;
    if (mode === "connector") {
      if (!isArrowElement(result)) throw new Error("Source connector should be an arrow");
      expect(result.startBinding).toMatchObject({ elementId: "left", mode: "orbit" });
      expect(result.endBinding).toMatchObject({ elementId: "right", mode: "orbit" });
      expect(result.x).toBeGreaterThan(95); expect(result.x + result.width).toBeLessThan(305);
      for (const id of ["left", "right"]) expect(store.document.elements.find(element => element.id === id)?.boundElements).toContainEqual({ id: result.id, type: "arrow" });
    } else expect(result.type).toBe("line");
    await store.execute("undo"); expect(semanticDocumentHash(store.document)).toBe(before);
    await store.execute("redo"); expect(live(store).at(-1)?.type).toBe(mode === "connector" ? "arrow" : "line");
  }
});

test("missing release, explicit finalize, competing edits and disconnect resolve exactly one source sketch", async () => {
  for (const interruption of ["down", "finalize", "action", "agent", "disconnect"] as const) {
    const store = new DocumentStore();
    await sketch(store, rectanglePath);
    await expect(store.execute("ui.pointer", { phase: "up", x: 40, y: 40 }, agent)).rejects.toMatchObject({ code: "BUSY" });
    if (interruption === "down") {
      await store.execute("ui.pointer", { phase: "down", x: 600, y: 100 }, human);
      expect(live(store)).toHaveLength(1); await store.execute("cancel_gesture", {}, human);
    } else if (interruption === "agent") {
      await store.execute("create_elements", { elements: [{ type: "ellipse", id: "agent", x: 500, y: 300, width: 100, height: 100 }] }, agent);
      expect(live(store)).toHaveLength(2); await store.execute("undo"); expect(live(store).map(element => element.type)).toEqual(["rectangle"]);
    } else if (interruption === "disconnect") await store.releaseClient(human.clientId);
    else await store.execute(interruption === "action" ? "run_action" : "finalize", interruption === "action" ? { name: "finalize" } : {}, human);
    expect(live(store)).toMatchObject([{ type: "rectangle" }]); expect((await store.snapshot()).ui!.drawShapeActive).not.toBe(true);
    await store.execute("ui.pointer", { phase: "up", x: 1000, y: 500 }, human); expect(live(store)).toHaveLength(1);
    await store.execute("undo"); expect(live(store)).toHaveLength(0); expect(await store.execute("undo")).toMatchObject({ changed: false });
  }
});

test("cancelling a source sketch retains redo and independent trail owners without saving a draft", async () => {
  const store = new DocumentStore();
  await store.execute("create_elements", { elements: [{ type: "ellipse", id: "redo", x: 500, y: 300, width: 100, height: 100 }] }); await store.execute("undo");
  const before = semanticDocumentHash(store.document);
  for (const points of [rectanglePath, linePath]) {
    await sketch(store, points);
    await store.execute("cancel_gesture", {}, human);
    expect(semanticDocumentHash(store.document)).toBe(before); expect((await store.snapshot()).canRedo).toBe(true);
    expect((await store.snapshot()).layers).toHaveLength(0);
  }
  await store.execute("redo"); expect(live(store)).toMatchObject([{ id: "redo", type: "ellipse" }]);
  const scene = new Scene([newElement({ type: "rectangle", x: 0, y: 0, width: 20, height: 20 })]);
  const first = new NativeDrawShape({ scene, state: sourceState() }), second = new NativeDrawShape({ scene, state: sourceState() });
  try {
    first.start(400, 100); second.start(500, 100); first.move(450, 100); second.move(550, 100);
    first.cancel(); first.cancel(); expect(first.layer("first")).toBeNull();
    expect(() => first.finish()).toThrow("has ended"); expect(scene.getNonDeletedElements()).toHaveLength(1);
    expect(second.pending).toBe(true); expect(second.points.map(point => [...point])).toEqual([[500, 100], [550, 100]]);
    expect(second.layer("second")?.svg).toContain("<path");
  } finally { first.cancel(); second.cancel(); }
});

test("raw sketch points survive grid and camera changes without invalidating ordinary scene layers", async () => {
  const store = new DocumentStore();
  await store.execute("create_elements", { elements: [{ type: "rectangle", id: "ordinary", x: 500, y: 400, width: 40, height: 40 }] });
  const baseline = (await store.snapshot()).layers![0]!;
  await store.execute("set_viewport", { gridSize: 20, zoom: 0.75, scale: 1.5, width: 800, height: 600 });
  const path = rectanglePath.map(([x, y]) => [x + 3.5, y + 2.25] as const);
  await sketch(store, path);
  const initial = await store.snapshot(), previewId = initial.layers!.find(layer => layer.id !== "ordinary" && !layer.id.startsWith("cutboard-frame-label:"))!.id;
  expect(initial.layers!.find(layer => layer.id === "ordinary")).toBe(baseline);
  await store.execute("set_viewport", { zoom: 1.5, scrollX: -13.75, scrollY: 7.5, theme: "dark" });
  const moved = await store.snapshot(), preview = moved.layers!.find(layer => layer.id === previewId)!;
  const state = { ...sourceState(), zoom: { value: store.ui.zoom as AppState["zoom"]["value"] }, scrollX: store.ui.scrollX, scrollY: store.ui.scrollY };
  const snapped = snapScrollToDevicePixels(state, store.ui.scale);
  expect([preview.x, preview.y, preview.width, preview.height]).toEqual([-snapped.scrollX, -snapped.scrollY, 800 / 1.5, 600 / 1.5]);
  expect(moved.layers!.at(-1)!.svg).toContain('fill="rgba(255, 255, 255, 0.2)"');
  expect(preview.version).not.toBe(initial.layers!.find(layer => layer.id === previewId)!.version);
  await store.execute("ui.pointer", { phase: "up", x: 999, y: 999 }, human);
  expect(live(store).at(-1)).toMatchObject({ type: "rectangle", x: 43.5, y: 42.25, width: 200, height: 150 });
});

test("source finalization counter failure removes the runtime sketch without changing committed content or history", async () => {
  const store = new DocumentStore(parseDocument({ type: "excalidraw", version: 2, elements: [
    { id: "exhausted", type: "rectangle", x: 500, y: 400, width: 40, height: 40, index: "a0", version: Number.MAX_SAFE_INTEGER },
  ] }));
  const before = semanticDocumentHash(store.document);
  await sketch(store, rectanglePath);
  await expect(store.execute("ui.pointer", { phase: "up", x: 40, y: 40 }, human)).rejects.toMatchObject({ code: "VERSION_EXHAUSTED" });
  expect(semanticDocumentHash(store.document)).toBe(before); expect(store.dirty).toBe(false);
  const snapshot = await store.snapshot();
  expect(snapshot.ui!.drawShapeActive).toBe(false); expect(snapshot.layers!.map(layer => layer.id)).toEqual(["exhausted"]);
  expect(snapshot.canUndo).toBe(false); expect(snapshot.canRedo).toBe(false);
  expect(store.document.appState.newElement ?? null).toBeNull();
});

test("pan, viewport-only resize and DPR-only changes regenerate source overlays but retain ordinary body layers", async () => {
  const store = new DocumentStore();
  await store.execute("create_elements", { elements: [{ type: "rectangle", id: "ordinary", x: 500, y: 400, width: 40, height: 40 }] });
  await sketch(store, rectanglePath);
  let previous = await store.snapshot();
  const ordinary = previous.layers!.find(layer => layer.id === "ordinary")!;
  const previewId = previous.layers!.find(layer => layer.id !== "ordinary" && !layer.id.startsWith("cutboard-frame-label:"))!.id;
  for (const viewport of [{ scrollX: 50, scrollY: 25 }, { width: 640, height: 480 }, { scale: 2 }]) {
    await store.execute("set_viewport", viewport);
    const next = await store.snapshot(), preview = next.layers!.find(layer => layer.id === previewId)!;
    expect(preview).not.toBe(previous.layers!.find(layer => layer.id === previewId));
    expect(next.layers!.at(-1)).not.toBe(previous.layers!.at(-1));
    expect([preview.x, preview.y, preview.width, preview.height]).toEqual([-50, -25, store.ui.width, store.ui.height]);
    expect(preview.svg).toContain(`width="${store.ui.width * store.ui.scale}" height="${store.ui.height * store.ui.scale}"`);
    expect(next.layers!.at(-1)!.svg).toContain(`viewBox="0 0 ${store.ui.width} ${store.ui.height}"`);
    expect(next.layers!.find(layer => layer.id === "ordinary")).toBe(ordinary);
    previous = next;
  }
  await store.execute("cancel_gesture", {}, human);
});

test("a source frame title and sketch trail have distinct layer IDs in incremental subscriptions", async () => {
  const store = new DocumentStore();
  await store.execute("create_elements", { elements: [{ type: "frame", id: "draw-shape-trail", x: 500, y: 300, width: 200, height: 200, name: "Frame" }] });
  const initial = await store.snapshot(), title = initial.layers!.find(layer => layer.kind === "frame-title")!;
  const subscription = new StateSubscription(initial as DocumentSnapshot);
  await sketch(store, linePath);
  const next = await store.snapshot();
  expect(new Set(next.layers!.map(layer => layer.id)).size).toBe(next.layers!.length);
  expect(next.layers!.find(layer => layer.id === title.id)).toBe(title);
  const patch = subscription.encode(next as DocumentSnapshot).patch;
  expect(patch.layers.upsert).toHaveLength(1); expect(patch.layers.upsert[0]!.id).not.toBe(title.id);
  expect(patch.layers.removed).toEqual([]);
  expect(patch.layers.order).toEqual(next.layers!.map(layer => layer.id));
  await store.execute("cancel_gesture", {}, human);
});
