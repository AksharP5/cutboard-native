import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getLineHeight, getFontString } from "@excalidraw/common";
import { loadImage } from "@napi-rs/canvas";
import { DocumentStore } from "../engine/document";
import { semanticDocumentHash } from "../engine/history";
import { appPreferences } from "../engine/preferences";
import { convertToExcalidrawElements, createNativeCanvas, measureText, isTextElement, type ExcalidrawElementSkeleton } from "../engine/upstream";
import type { RenderLayer } from "../engine/render";

const owner = { clientId: "human" }, foreign = { clientId: "agent" };
function store(skeletons: ExcalidrawElementSkeleton[] = [{ type: "text", id: "text", x: 100, y: 100, text: "Preview text" }]) {
  return new DocumentStore({ type: "excalidraw", version: 2, source: "test", elements: convertToExcalidrawElements(skeletons, { regenerateIds: false }), appState: {}, files: {} });
}
async function snapshot(drawing: DocumentStore) {
  const result = await drawing.snapshot();
  if (!result.ui) throw new Error("Expected complete snapshot");
  return result;
}
async function pixels(layer: RenderLayer) {
  const image = await loadImage(Buffer.from(layer.svg)), context = createNativeCanvas(image.width, image.height).getContext("2d");
  context.drawImage(image, 0, 0);
  return context.getImageData(0, 0, image.width, image.height).data;
}

test("mixed free, container and arrow text previews change presentation while saved content, defaults, dirty and redo stay canonical", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-font-preview-"));
  try {
    const drawing = store([
      { type: "text", id: "text", x: 100, y: 100, text: "Preview text" },
      { type: "rectangle", id: "box", x: 300, y: 100, width: 80, height: 40, label: { text: "Words inside a small box" } },
      { type: "arrow", id: "arrow", x: 100, y: 350, width: 300, height: 0, label: { text: "Arrow label" } },
    ]);
    await drawing.execute("create_elements", { elements: [{ type: "ellipse", x: 500, y: 500, width: 20, height: 20 }] });
    await drawing.execute("undo");
    await drawing.execute("select", { ids: ["text", "box", "arrow"] }, owner);
    const path = join(directory, "drawing.excalidraw"); await drawing.execute("save", { path });
    const before = await snapshot(drawing), canonical = structuredClone(drawing.document), hash = semanticDocumentHash(drawing.document);
    const defaults = appPreferences(drawing.document.appState), saved = await readFile(path, "utf8");
    expect(before.canRedo).toBe(true);
    expect(await drawing.execute("preview_font", { fontFamily: 6 }, owner)).toMatchObject({ fontPreview: { fontFamily: 6, skipped: false } });
    const preview = await snapshot(drawing);
    expect(preview.ui.fontPreview).toEqual({ fontFamily: 6, skipped: false });
    expect(preview.document).toEqual(canonical); expect(drawing.document).toEqual(canonical);
    expect(semanticDocumentHash(drawing.document)).toBe(hash); expect(appPreferences(drawing.document.appState)).toEqual(defaults);
    expect([preview.dirty, preview.canUndo, preview.canRedo]).toEqual([false, before.canUndo, true]);
    for (const id of ["text", "box", "arrow"]) expect(preview.layers!.find(layer => layer.id === id)?.version).not.toBe(before.layers!.find(layer => layer.id === id)?.version);
    const projected = await drawing.execute("get_scene");
    expect(projected).toMatchObject({ elements: canonical.elements.filter(element => !element.isDeleted) });
    const exported = await drawing.execute("export_file", { format: "excalidraw" });
    expect(exported).toMatchObject({ data: saved });
    await drawing.execute("save"); expect(await readFile(path, "utf8")).toBe(saved);
    await drawing.execute("preview_font", { fontFamily: null }, owner);
    const restored = await snapshot(drawing);
    expect(restored.ui.fontPreview).toBeNull();
    const geometry = (layer: RenderLayer) => [layer.id, layer.version, layer.x, layer.y, layer.width, layer.height];
    expect(restored.layers!.map(geometry)).toEqual(before.layers!.map(geometry));
    expect(await pixels(restored.layers!.find(layer => layer.id === "arrow")!)).toEqual(await pixels(before.layers!.find(layer => layer.id === "arrow")!));
    expect(restored.canRedo).toBe(true);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("font selection commits once and foreign content changes discard preview without restoring stale objects", async () => {
  const drawing = store(); await drawing.execute("select", { ids: ["text"] }, owner);
  await drawing.execute("preview_font", { fontFamily: 6 }, owner);
  await drawing.execute("preview_font", { fontFamily: 7 }, owner);
  await drawing.execute("run_action", { name: "changeFontFamily", data: { currentItemFontFamily: 6 }, expectedSelection: ["text"] }, owner);
  expect((await snapshot(drawing)).ui.fontPreview).toBeNull();
  expect(drawing.document.elements.find(isTextElement)?.fontFamily).toBe(6);
  await drawing.execute("undo"); expect(drawing.document.elements.find(isTextElement)?.fontFamily).toBe(5);
  expect(await drawing.execute("undo")).toMatchObject({ changed: false });
  await drawing.execute("preview_font", { fontFamily: 6 }, owner);
  await drawing.execute("update_elements", { updates: [{ id: "text", fields: { x: 900, text: "Agent changed this" } }] }, foreign);
  expect((await snapshot(drawing)).ui.fontPreview).toBeNull();
  await drawing.execute("preview_font", { fontFamily: null }, owner);
  expect(drawing.document.elements.find(isTextElement)).toMatchObject({ x: 900, originalText: "Agent changed this", fontFamily: 5 });
  await drawing.execute("undo"); expect(drawing.document.elements.find(isTextElement)).toMatchObject({ x: 100, originalText: "Preview text", fontFamily: 5 });
});

test("owned text preview uses source metrics without changing its draft, caret, lease or history", async () => {
  const drawing = store();
  await drawing.execute("begin_text_edit", { id: "text" }, owner);
  const sessionId = drawing.ui.textSessionId!;
  await drawing.execute("update_text", { sessionId, text: "A draft being edited" }, owner);
  await drawing.execute("ui.key", { key: "ArrowLeft", shift: true }, owner);
  const before = await snapshot(drawing), canonical = structuredClone(drawing.document), caret = drawing.ui.textCaret, selection = drawing.ui.textSelection;
  const text = canonical.elements.find(isTextElement)!;
  await drawing.execute("preview_font", { fontFamily: 6 }, owner);
  const preview = await snapshot(drawing), lineHeight = getLineHeight(6);
  const measured = measureText(text.originalText, getFontString({ fontSize: text.fontSize, fontFamily: 6 }), lineHeight);
    expect(preview.ui.editingTextStyle).toEqual({ fontFamily: 6, fontSize: text.fontSize, lineHeight, opacity: text.opacity });
  expect(preview.ui.editingTextGeometry?.width).toBeCloseTo(measured.width, 5);
  const beforeHandle = before.ui.handles.find(handle => handle.kind === "se")!;
  const previewHandle = preview.ui.handles.find(handle => handle.kind === "se")!;
  expect(previewHandle.x - beforeHandle.x).toBeCloseTo(measured.width - text.width, 5);
  expect([drawing.ui.textSessionId, drawing.ui.textCaret, drawing.ui.textSelection]).toEqual([sessionId, caret, selection]);
  expect(drawing.document).toEqual(canonical); expect(preview.canUndo).toBe(before.canUndo);
  await expect(drawing.execute("preview_font", { fontFamily: 7 }, foreign)).rejects.toMatchObject({ code: "BUSY" });
  await expect(drawing.execute("preview_font", { fontFamily: null }, foreign)).rejects.toMatchObject({ code: "BUSY" });
  expect((await snapshot(drawing)).ui.fontPreview).toEqual({ fontFamily: 6, skipped: false });
  await drawing.execute("preview_font", { fontFamily: null }, owner);
  const restored = await snapshot(drawing);
  expect(restored.ui.editingTextStyle?.fontFamily).toBe(5);
  expect(restored.ui.handles).toEqual(before.ui.handles);
  await drawing.execute("preview_font", { fontFamily: 6 }, owner);
  await drawing.execute("update_text", { sessionId, text: "Latest local draft" }, owner);
  expect((await snapshot(drawing)).ui.fontPreview).toBeNull();
  expect(drawing.document.elements.find(isTextElement)).toMatchObject({ originalText: "Latest local draft", fontFamily: 5 });
  await drawing.execute("preview_font", { fontFamily: 6 }, owner);
  await drawing.releaseClient(owner.clientId);
  expect((await snapshot(drawing)).ui.fontPreview).toBeNull(); expect(drawing.ui.textSessionId).toBeUndefined();
  expect(drawing.document.elements.find(isTextElement)?.originalText).toBe("Latest local draft");
});

test("source preview limits and selection, tool, view and disconnect transitions discard only presentation", async () => {
  for (const skeletons of [
    Array.from({ length: 201 }, (_, index): ExcalidrawElementSkeleton => ({ type: "text", id: `text-${index}`, x: index * 20, y: 0, text: "a" })),
    [{ type: "text", id: "text", x: 0, y: 0, text: "a".repeat(5001) }] satisfies ExcalidrawElementSkeleton[],
  ]) {
    const drawing = store(skeletons); await drawing.execute("select", { ids: drawing.document.elements.map(element => element.id) }, owner);
    const canonical = structuredClone(drawing.document);
    expect(await drawing.execute("preview_font", { fontFamily: 6 }, owner)).toMatchObject({ fontPreview: { fontFamily: 6, skipped: true } });
    expect(drawing.document).toEqual(canonical);
  }
  const drawing = store(); await drawing.execute("select", { ids: ["text"] }, owner);
  for (const transition of ["selection", "tool", "view", "disconnect"]) {
    await drawing.execute("set_interface", { viewMode: false }); await drawing.execute("select", { ids: ["text"] }, owner);
    await drawing.execute("preview_font", { fontFamily: 6 }, owner);
    if (transition === "selection") await drawing.execute("select", { ids: [] }, foreign);
    if (transition === "tool") await drawing.execute("set_tool", { tool: "text" }, owner);
    if (transition === "view") await drawing.execute("set_interface", { viewMode: true }, foreign);
    if (transition === "disconnect") expect(await drawing.releaseClient(owner.clientId)).toBe(true);
    expect((await snapshot(drawing)).ui.fontPreview).toBeNull();
    expect(drawing.document.elements.find(isTextElement)?.fontFamily).toBe(5);
  }
});
