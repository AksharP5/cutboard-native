import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadImage } from "@napi-rs/canvas";
import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { semanticDocumentHash } from "../engine/history";
import { frameLabelLayerId, type RenderLayer } from "../engine/render";
import {
  createNativeCanvas, isArrowElement, isTextElement, resolveElementRenderState,
} from "../engine/upstream";

const human = { clientId: "native" }, agent = { clientId: "agent" };
const rectangle = (id: string, x = 40, y = 40) => ({ id, type: "rectangle", x, y, width: 20, height: 20, backgroundColor: "#ff0000", fillStyle: "solid", roughness: 0, strokeColor: "transparent" });
const liveIds = (store: DocumentStore) => store.document.elements.filter(element => !element.isDeleted).map(element => element.id);
const pointer = (store: DocumentStore, phase: "down" | "move" | "up", x: number, y: number, alt = false) => store.execute("ui.pointer", { phase, x, y, alt }, human);
const storeWith = (elements: unknown[]) => new DocumentStore(parseDocument({ type: "excalidraw", version: 2, elements }));
async function alpha(layer: RenderLayer, point?: { x: number; y: number }) {
  const canvas = createNativeCanvas(point ? 1 : layer.width, point ? 1 : layer.height), context = canvas.getContext("2d");
  context.drawImage(await loadImage(Buffer.from(layer.svg)), point ? layer.x - point.x : 0, point ? layer.y - point.y : 0);
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  let maximum = 0;
  for (let index = 3; index < pixels.length; index += 4) maximum = Math.max(maximum, pixels[index]!);
  return maximum;
}

test("fast eraser crossings dim source layers without changing saved content, then delete in one undo step", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-eraser-"));
  try {
    const path = join(directory, "drawing.excalidraw"), store = storeWith([rectangle("crossed"), rectangle("unaffected", 300)]);
    await store.execute("save", { path }); await store.execute("set_tool", { tool: "eraser" }, human);
    const before = semanticDocumentHash(store.document), snapshot = await store.snapshot();
    const normal = snapshot.layers!.find(layer => layer.id === "crossed")!;
    expect(await alpha(normal, { x: 50, y: 50 })).toBe(255);
    expect(await pointer(store, "down", 0, 50)).toMatchObject({ pointerMode: "samples" });
    expect(store.ui.erasurePendingIds).toEqual([]); expect(store.ui.eraserActive).toBe(true);
    expect(liveIds(store)).toEqual(["crossed", "unaffected"]);
    await pointer(store, "move", 100, 50);
    expect(store.ui.erasurePendingIds).toEqual(["crossed"]); expect(store.dirty).toBe(false);
    expect(semanticDocumentHash(store.document)).toBe(before);
    const pending = await store.snapshot(), dimmed = pending.layers!.find(layer => layer.id === "crossed")!;
    expect(dimmed.version).not.toBe(normal.version);
    expect(pending.layers!.find(layer => layer.id === "unaffected")).toBe(snapshot.layers!.find(layer => layer.id === "unaffected"));
    expect(await alpha(dimmed, { x: 50, y: 50 })).toBe(51);
    const exported = await store.execute("export_file", { format: "excalidraw" }) as { data: string };
    expect(JSON.parse(exported.data).elements.map((element: { id: string }) => element.id)).toEqual(["crossed", "unaffected"]);
    expect(JSON.parse(await readFile(path, "utf8")).elements).toHaveLength(2);
    await pointer(store, "up", 100, 50);
    expect(liveIds(store)).toEqual(["unaffected"]); expect(store.dirty).toBe(true); expect(store.ui.tool).toBe("eraser");
    expect(store.ui).toMatchObject({ eraserActive: false, eraserOutlines: [], erasurePendingIds: [] });
    await store.execute("save");
    expect(parseDocument(JSON.parse(await readFile(path, "utf8"))).elements.filter(element => !element.isDeleted).map(element => element.id)).toEqual(["unaffected"]);
    expect(await store.execute("undo")).toMatchObject({ changed: true });
    expect(semanticDocumentHash(store.document)).toBe(before); expect(await store.execute("undo")).toMatchObject({ changed: false });
    await store.execute("redo"); expect(liveIds(store)).toEqual(["unaffected"]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("Alt restoration and Escape/cancel preserve group labels, locked shapes, and existing redo", async () => {
  const store = new DocumentStore();
  await store.execute("create_elements", { elements: [
    { ...rectangle("grouped"), groupIds: ["group"], label: { text: "Label" } },
    { ...rectangle("groupmate", 300), groupIds: ["group"] }, { ...rectangle("locked"), locked: true },
  ] });
  const label = store.document.elements.find(isTextElement)!;
  await store.execute("update_elements", { updates: [{ id: "groupmate", fields: { x: 320 } }] });
  await store.execute("undo");
  const before = semanticDocumentHash(store.document);
  await store.execute("set_tool", { tool: "eraser" }, human);
  await pointer(store, "down", 0, 50); await pointer(store, "move", 100, 50);
  expect(new Set(store.ui.erasurePendingIds)).toEqual(new Set(["grouped", "groupmate", label.id]));
  await pointer(store, "move", 0, 50, true); expect(store.ui.erasurePendingIds).toEqual([]);
  await pointer(store, "up", 100, 50);
  expect(semanticDocumentHash(store.document)).toBe(before); expect((await store.snapshot()).canRedo).toBe(true);
  for (const cancel of ["escape", "cancel_gesture"]) {
    await store.execute("set_tool", { tool: "eraser" }, human);
    await pointer(store, "down", 0, 50); await pointer(store, "move", 100, 50);
    await store.execute(cancel === "escape" ? "ui.key" : cancel, cancel === "escape" ? { key: "Escape" } : {}, human);
    expect(semanticDocumentHash(store.document)).toBe(before); expect(store.ui.erasurePendingIds).toEqual([]);
    expect((await store.snapshot()).canRedo).toBe(true);
  }
  await store.execute("redo"); expect(store.document.elements.find(element => element.id === "groupmate")?.x).toBe(320);
});

test("animation ticks cannot mark an unrendered erasure or Alt restoration as already painted", async () => {
  const store = storeWith([rectangle("crossed")]);
  await store.execute("set_tool", { tool: "eraser" }, human);
  const before = (await store.snapshot()).layers![0]!;
  await pointer(store, "down", 0, 50); await pointer(store, "move", 100, 50);
  await store.execute("ui.animate");
  const dimmed = (await store.snapshot()).layers![0]!;
  expect(dimmed.version).not.toBe(before.version);
  expect(await alpha(dimmed, { x: 50, y: 50 })).toBe(51);
  await pointer(store, "move", 0, 50, true);
  await store.execute("ui.animate");
  const restored = (await store.snapshot()).layers![0]!;
  expect(restored.version).toBe(before.version);
  expect(await alpha(restored, { x: 50, y: 50 })).toBe(255);
  await store.execute("cancel_gesture", {}, human);
});

test("eraser uses raw coordinates and source click hits without inventing an UP segment", async () => {
  const store = storeWith([rectangle("first"), rectangle("second"), { ...rectangle("locked"), locked: true }]);
  await store.execute("set_tool", { tool: "eraser" }, human);
  await pointer(store, "down", 0, 50); await pointer(store, "up", 100, 50);
  expect(liveIds(store)).toEqual(["first", "second", "locked"]); expect((await store.snapshot()).canUndo).toBe(false);
  await pointer(store, "down", 50, 50); expect(liveIds(store)).toHaveLength(3);
  await pointer(store, "up", 50, 50);
  expect(liveIds(store)).toEqual(["locked"]); await store.execute("undo");
  expect(liveIds(store)).toEqual(["first", "second", "locked"]);

  const grid = storeWith([{ ...rectangle("small", 5, 5), width: 3, height: 3 }]);
  await grid.execute("set_viewport", { gridSize: 20 }); await grid.execute("set_tool", { tool: "eraser" }, human);
  await pointer(grid, "down", 0, 6); await pointer(grid, "move", 12, 6); await pointer(grid, "up", 12, 6);
  expect(liveIds(grid)).toEqual([]); expect(grid.ui.tool).toBe("eraser");
});

test("pending frame erasure dims its children, bound glyphs and source title without changing their opacity", async () => {
  const store = new DocumentStore();
  await store.execute("create_elements", { elements: [
    { id: "frame", type: "frame", x: 100, y: 100, width: 200, height: 180, opacity: 80, name: "Roadmap", children: ["child"] },
    { ...rectangle("child", 120, 120), width: 120, height: 80, opacity: 50, label: { text: "Bound" } },
    rectangle("outside", 400, 120),
  ] });
  const before = semanticDocumentHash(store.document), original = structuredClone(store.document.elements);
  await store.execute("set_tool", { tool: "eraser" }, human);
  const normal = await store.snapshot(), map = new Map(store.document.elements.map(element => [element.id, element]));
  const label = store.document.elements.find(isTextElement)!;
  expect(label.frameId).toBe("frame");
  await pointer(store, "down", 80, 150); await pointer(store, "move", 110, 150);
  expect(store.ui.erasurePendingIds).toEqual(["frame"]);
  const pending = await store.snapshot(), source = resolveElementRenderState(map.get("child")!, map, { elementsPendingErasure: new Set(["frame"]), pendingFlowchartNodes: null });
  expect(source.opacity).toBeCloseTo(0.08);
  expect(await alpha(pending.layers!.find(layer => layer.id === "child")!, { x: 125, y: 125 })).toBe(Math.round(source.opacity * 255));
  const titleId = frameLabelLayerId("frame", new Set(map.keys()));
  const beforeTitle = normal.layers!.find(layer => layer.id === titleId)!, afterTitle = pending.layers!.find(layer => layer.id === titleId)!;
  expect(Math.abs(await alpha(afterTitle) - Math.round(await alpha(beforeTitle) * 0.2))).toBeLessThanOrEqual(1);
  expect(pending.layers!.find(layer => layer.id === "outside")).toBe(normal.layers!.find(layer => layer.id === "outside"));
  expect(store.document.elements).toEqual(original); expect(semanticDocumentHash(store.document)).toBe(before);
  await pointer(store, "up", 110, 150); expect(liveIds(store)).toEqual(["outside"]);
  await store.execute("undo"); expect(semanticDocumentHash(store.document)).toBe(before);
});

test("competing mutations and tool switches cancel previews, while real missing-release cleanup commits pending IDs", async () => {
  const store = storeWith([rectangle("crossed"), rectangle("agent", 300)]);
  await store.execute("set_tool", { tool: "eraser" }, human);
  await pointer(store, "down", 0, 50); await pointer(store, "move", 100, 50);
  await expect(store.execute("ui.pointer", { phase: "up", x: 100, y: 50 }, agent)).rejects.toThrow("belongs to another");
  await store.execute("update_elements", { updates: [{ id: "agent", fields: { x: 350 } }] }, agent);
  expect(store.ui.erasurePendingIds).toEqual([]); expect(liveIds(store)).toEqual(["crossed", "agent"]);
  await pointer(store, "up", 100, 50); expect(liveIds(store)).toEqual(["crossed", "agent"]);
  await store.execute("undo"); expect(store.document.elements.find(element => element.id === "agent")?.x).toBe(300);
  await pointer(store, "down", 0, 50); await pointer(store, "move", 100, 50);
  await store.execute("set_tool", { tool: "rectangle" }, human);
  expect(liveIds(store)).toEqual(["crossed", "agent"]); expect((await store.snapshot()).canRedo).toBe(true);
  await store.execute("set_tool", { tool: "eraser" }, human);
  await pointer(store, "down", 0, 50); await pointer(store, "move", 100, 50);
  await store.releaseClient(human.clientId);
  expect(liveIds(store)).toEqual(["agent"]); expect(store.ui.eraserActive).toBe(false);
  await store.execute("undo"); expect(liveIds(store)).toEqual(["crossed", "agent"]);
  for (const cleanup of ["replacement-down", "view-mode"]) {
    const interrupted = storeWith([rectangle("crossed")]);
    await interrupted.execute("set_tool", { tool: "eraser" }, human);
    await pointer(interrupted, "down", 0, 50); await pointer(interrupted, "move", 100, 50);
    if (cleanup === "view-mode") await interrupted.execute("set_interface", { viewMode: true }, agent);
    else { await pointer(interrupted, "down", 200, 200); await interrupted.execute("cancel_gesture", {}, human); }
    expect(liveIds(interrupted)).toEqual([]); expect(interrupted.ui.erasurePendingIds).toEqual([]);
    await interrupted.execute("undo"); expect(liveIds(interrupted)).toEqual(["crossed"]);
  }
});

test("erasing a bound target repairs the shared arrow and unsafe source counters roll back the whole stroke", async () => {
  const store = new DocumentStore();
  await store.execute("create_elements", { elements: [
    { ...rectangle("target"), width: 80, height: 60, label: { text: "Label" } }, rectangle("other", 300),
  ] });
  const connection = await store.execute("connect", { fromId: "target", toId: "other" }) as { arrowId: string };
  const before = semanticDocumentHash(store.document);
  await store.execute("set_tool", { tool: "eraser" }, human);
  await pointer(store, "down", 0, 50); await pointer(store, "move", 100, 50); await pointer(store, "up", 100, 50);
  const arrow = store.document.elements.find(isArrowElement)!;
  expect(arrow.startBinding).toBeNull(); expect(arrow.endBinding?.elementId).toBe("other");
  expect(liveIds(store)).toEqual(["other", connection.arrowId]);
  await store.execute("undo"); expect(semanticDocumentHash(store.document)).toBe(before);

  const exhausted = storeWith([{ ...rectangle("exhausted"), index: "a0", version: Number.MAX_SAFE_INTEGER }]);
  const initial = structuredClone(exhausted.document);
  await exhausted.execute("set_tool", { tool: "eraser" }, human);
  await pointer(exhausted, "down", 0, 50); await pointer(exhausted, "move", 100, 50);
  await expect(pointer(exhausted, "up", 100, 50)).rejects.toMatchObject({ code: "VERSION_EXHAUSTED" });
  expect(exhausted.document.elements).toEqual(initial.elements); expect(exhausted.ui.erasurePendingIds).toEqual([]);
  expect((await exhausted.snapshot()).canUndo).toBe(false); expect(exhausted.dirty).toBe(false);
});

test("erasing a frame repairs live arrows bound to removed children and one Undo restores the entire connection", async () => {
  const store = new DocumentStore();
  await store.execute("create_elements", { elements: [
    { id: "frame", type: "frame", x: 100, y: 100, width: 200, height: 200, children: ["child"] },
    { ...rectangle("child", 140, 140), width: 40, height: 40, label: { text: "Inside" } },
    { ...rectangle("outside", 400, 140), width: 40, height: 40 },
  ] });
  const connection = await store.execute("connect", { fromId: "child", toId: "outside" }) as { arrowId: string };
  const before = semanticDocumentHash(store.document), label = store.document.elements.find(isTextElement)!;
  await store.execute("set_tool", { tool: "eraser" }, human);
  await pointer(store, "down", 80, 120); await pointer(store, "move", 110, 120);
  expect(store.ui.erasurePendingIds).toEqual(["frame"]);
  await pointer(store, "up", 110, 120);
  expect(liveIds(store)).toEqual(["outside", connection.arrowId]);
  expect(store.document.elements.find(element => element.id === label.id)?.isDeleted).toBe(true);
  const arrow = store.document.elements.find(isArrowElement)!;
  expect(arrow.startBinding).toBeNull(); expect(arrow.endBinding?.elementId).toBe("outside");
  const exported = await store.execute("export_file", { format: "excalidraw" }) as { data: string };
  const restored = parseDocument(JSON.parse(exported.data));
  expect(restored.elements.find(isArrowElement)?.startBinding).toBeNull();
  await store.execute("undo"); expect(semanticDocumentHash(store.document)).toBe(before);
  expect(store.document.elements.find(isArrowElement)?.startBinding?.elementId).toBe("child");
  await store.execute("redo"); expect(store.document.elements.find(isArrowElement)?.startBinding).toBeNull();
});
