import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ToolSchema } from "@modelcontextprotocol/sdk/types.js";
import { performAction } from "../engine/actions";
import { DocumentStore } from "../engine/document";
import { semanticDocumentHash } from "../engine/history";
import { createOpacityPreview } from "../engine/opacity-preview";
import { appPreferences, PreferencesStore } from "../engine/preferences";
import { commandManifest, parseParams } from "../engine/protocol";
import { convertToExcalidrawElements, createNativeCanvas, getDefaultAppState, isTextElement, newIframeElement,
  type ExcalidrawElement, type ExcalidrawElementSkeleton, type Radians } from "../engine/upstream";

const owner = { clientId: "human" }, foreign = { clientId: "agent" };
function drawing(skeletons: ExcalidrawElementSkeleton[] = [{ id: "box", type: "rectangle", x: 100, y: 100, width: 180, height: 100, backgroundColor: "#ff0000" }]) {
  return new DocumentStore({ type: "excalidraw", version: 2, source: "test", appState: {}, files: {},
    elements: convertToExcalidrawElements(skeletons, { regenerateIds: false }) });
}
async function snapshot(store: DocumentStore) {
  const result = await store.snapshot();
  if (!result.ui) throw new Error("Expected complete snapshot");
  return result;
}
async function preview(store: DocumentStore, opacity: number, previewId = "drag", client = owner) {
  const result = await store.execute("preview_opacity", { previewId, opacity, expectedRevision: store.revision, expectedSelection: [...store.ui.selectedIds] }, client);
  return result as { previewId: string; opacityPreview: { previewId: string; opacity: number; revision: number }; revision: number };
}
const cancel = (store: DocumentStore, previewId = "drag", client = owner) => store.execute("preview_opacity", { previewId, opacity: null }, client);
const semanticElements = (elements: readonly ExcalidrawElement[]) => elements.map(({ versionNonce: _nonce, updated: _updated, ...element }) => element);

test("a guarded opacity preview dismisses the shortcut hint in its own publication", async () => {
  const store = drawing();
  try {
    await store.execute("set_viewport", { width: 640, height: 480 });
    await store.execute("ui.pointer", { phase: "move", x: 300, y: 200 }, owner);
    await store.execute("ui.key", { key: "a" }, owner);
    await store.execute("set_tool", { tool: "selection" }, owner);
    await store.execute("select", { ids: ["box"] }, owner);
    const before = await snapshot(store);
    expect(before.ui.cursorHint).not.toBeNull();
    const result = await preview(store, 40);
    const shown = await snapshot(store);
    expect(shown.ui.cursorHint).toBeNull();
    expect(shown.ui.opacityPreview).toEqual(result.opacityPreview);
    expect(shown.revision).toBe(result.revision);
    expect(shown.document).toEqual(before.document);
    expect([shown.dirty, shown.canUndo, shown.canRedo]).toEqual([before.dirty, before.canUndo, before.canRedo]);
    await store.execute("run_action", { name: "changeOpacity", data: 40, expectedRevision: result.revision, expectedSelection: ["box"] }, owner);
    expect(store.document.elements[0]!.opacity).toBe(40);
    await store.execute("undo");
    expect(store.document.elements[0]!.opacity).toBe(100);
  } finally { store.dispose(); }
});

test("opacity uses actual source targets and rendered presentation while files/defaults/dirty/redo stay canonical; one commit is one undo", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-opacity-"));
  try {
    const store = drawing([
      { id: "box", type: "rectangle", x: 100, y: 100, width: 180, height: 100, label: { text: "Bound label" } },
      { id: "arrow", type: "arrow", x: 100, y: 350, width: 300, height: 0, label: { text: "Arrow label" } },
      { id: "note", type: "stickynote", x: 500, y: 100, label: { text: "Sticky note" } },
      { id: "untouched", type: "ellipse", x: 700, y: 400, width: 80, height: 60 },
      { id: "frame", type: "frame", x: 850, y: 300, width: 200, height: 150, name: "Source title", children: [] },
    ]);
    await store.execute("paste_image", { data: createNativeCanvas(8, 8).toBuffer("image/png").toString("base64"), mimeType: "image/png", x: 600, y: 300 });
    const image = store.document.elements.find(element => element.type === "image")!;
    await store.execute("create_elements", { elements: [{ id: "redo", type: "rectangle", x: 900, y: 0, width: 40, height: 40 }] });
    await store.execute("undo");
    const selected = ["box", "arrow", "note", "frame", image.id];
    await store.execute("select", { ids: selected });
    const path = join(directory, "drawing.excalidraw");
    await store.execute("save", { path });
    const before = await snapshot(store), canonical = structuredClone(store.document), saved = await readFile(path, "utf8"), defaults = appPreferences(store.document.appState);
    const hash = semanticDocumentHash(store.document);
    const state = { ...getDefaultAppState(), ...store.document.appState, width: store.ui.width, height: store.ui.height, offsetLeft: 0, offsetTop: 0,
      selectedElementIds: Object.fromEntries(selected.map(id => [id, true as const])) };
    const source = await performAction("changeOpacity", 40, { elements: structuredClone(store.document.elements), appState: state, files: store.document.files });
    assert(source.applied);
    expect(semanticElements(await createOpacityPreview(store.document.elements, state, store.document.files, 40))).toEqual(semanticElements(source.elements));
    const result = await preview(store, 40);
    expect(result.opacityPreview).toEqual({ previewId: "drag", opacity: 40, revision: result.revision });
    const shown = await snapshot(store);
    expect(shown.ui.opacityPreview).toEqual(result.opacityPreview);
    expect(shown.document).toEqual(canonical);
    expect(store.document).toEqual(canonical);
    expect(semanticDocumentHash(store.document)).toBe(hash);
    expect(appPreferences(store.document.appState)).toEqual(defaults);
    expect([shown.dirty, shown.canUndo, shown.canRedo]).toEqual([false, before.canUndo, true]);
    expect(shown.layers.find(layer => layer.id === "box")?.version).not.toBe(before.layers.find(layer => layer.id === "box")?.version);
    expect(shown.layers.find(layer => layer.kind === "frame-title")?.version).not.toBe(before.layers.find(layer => layer.kind === "frame-title")?.version);
    expect(shown.layers.find(layer => layer.id === "untouched")).toBe(before.layers.find(layer => layer.id === "untouched"));
    expect(await store.execute("export_file", { format: "excalidraw" })).toMatchObject({ data: saved });
    expect(await store.execute("get_scene")).toMatchObject({ elements: canonical.elements.filter(element => !element.isDeleted) });
    await store.execute("save");
    expect(await readFile(path, "utf8")).toBe(saved);
    expect((await snapshot(store)).ui.opacityPreview).toBeNull(); // Save publishes a new revision.
    await preview(store, 20);
    await cancel(store);
    const restored = await snapshot(store);
    expect(restored.layers.map(layer => [layer.id, layer.version])).toEqual(before.layers.map(layer => [layer.id, layer.version]));
    expect(restored.canRedo).toBe(true);
    const final = await preview(store, 30, "commit");
    await store.execute("run_action", { name: "changeOpacity", data: 30, expectedRevision: final.revision, expectedSelection: selected }, owner);
    expect((await snapshot(store)).ui.opacityPreview).toBeNull();
    expect(store.document.elements.find(element => element.id === "box")?.opacity).toBe(30);
    await store.execute("undo");
    expect(store.document.elements.find(element => element.id === "box")?.opacity).toBe(100);
    expect(store.document.elements.find(element => element.id === "redo")?.isDeleted).toBe(true);
    await store.execute("redo");
    expect(store.document.elements.find(element => element.id === "box")?.opacity).toBe(30);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("empty-selection previews leave current defaults and preference bytes untouched until the ordinary source action commits", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-opacity-preferences-"));
  try {
    const preferences = new PreferencesStore(directory);
    await preferences.update({ currentItemOpacity: 63 });
    const store = new DocumentStore(undefined, { preferences });
    await store.refreshPreferences();
    const before = await snapshot(store), saved = await readFile(preferences.path, "utf8");
    await preview(store, 20);
    expect(store.ui.style.opacity).toBe(63);
    expect((await snapshot(store)).document).toEqual(before.document);
    expect(await readFile(preferences.path, "utf8")).toBe(saved);
    await cancel(store);
    expect(await readFile(preferences.path, "utf8")).toBe(saved);
    const final = await preview(store, 40, "default");
    await store.execute("run_action", { name: "changeOpacity", data: 40, expectedRevision: final.revision, expectedSelection: [] }, owner);
    expect(store.ui.style.opacity).toBe(40);
    expect((await preferences.get()).appState.currentItemOpacity).toBe(40);
    const after = await snapshot(store);
    expect([after.dirty, after.canUndo, after.canRedo]).toEqual([before.dirty, before.canUndo, before.canRedo]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("preview ownership, identity, revision/selection fences and strict context invalidation reject late traffic without restoring old content", async () => {
  const store = drawing(); await store.execute("select", { ids: ["box"] });
  const first = await preview(store, 40);
  expect(await preview(store, 40)).toEqual(first);
  expect(await cancel(store, "old")).toMatchObject({ previewId: "old", opacityPreview: first.opacityPreview, revision: first.revision });
  expect(await cancel(store, "drag", foreign)).toMatchObject({ opacityPreview: first.opacityPreview, revision: first.revision });
  await assert.rejects(preview(store, 20, "other", foreign), { code: "BUSY" });
  await assert.rejects(preview(store, 20, "other"), { code: "BUSY" });
  await assert.rejects(store.execute("preview_opacity", { previewId: "drag", opacity: 20, expectedRevision: store.revision, expectedSelection: [] }, owner), { code: "SELECTION_CONFLICT" });
  await store.execute("update_elements", { updates: [{ id: "box", fields: { x: 900, customData: { agent: "latest" } } }] }, foreign);
  expect((await snapshot(store)).ui.opacityPreview).toBeNull();
  await assert.rejects(store.execute("preview_opacity", { previewId: "drag", opacity: 20, expectedRevision: first.revision }, owner), { code: "REVISION_CONFLICT" });
  await assert.rejects(store.execute("run_action", { name: "changeOpacity", data: 20, expectedRevision: first.revision, expectedSelection: ["box"] }, owner), { code: "REVISION_CONFLICT" });
  const current = await preview(store, 70, "new");
  await cancel(store, "drag");
  expect((await snapshot(store)).ui.opacityPreview).toEqual(current.opacityPreview);
  await cancel(store, "new");
  expect(store.document.elements[0]).toMatchObject({ x: 900, opacity: 100, customData: { agent: "latest" } });
  for (const transition of ["viewport", "selection", "tool", "watcher", "disconnect"]) {
    await store.execute("set_tool", { tool: "selection" }); await store.execute("select", { ids: ["box"] });
    const active = await preview(store, 40, transition);
    if (transition === "viewport") await store.execute("set_viewport", { scrollX: 25 }, foreign);
    if (transition === "selection") await store.execute("select", { ids: [] }, foreign);
    if (transition === "tool") await store.execute("set_tool", { tool: "rectangle" }, foreign);
    if (transition === "watcher") store.setAssetCatalogRevision("changed-catalog");
    if (transition === "disconnect") await store.releaseClient(owner.clientId);
    expect((await snapshot(store)).ui.opacityPreview).toBeNull();
    await assert.rejects(store.execute("preview_opacity", { previewId: transition, opacity: 10, expectedRevision: active.revision }, owner), { code: "REVISION_CONFLICT" });
  }
  await store.execute("set_interface", { viewMode: true });
  await assert.rejects(preview(store, 40), { code: "BUSY" });
});

test("owned text previews retain canonical typing/caret/lease and expose source inline/rotated opacity before one durable formatting commit", async () => {
  const store = drawing([{ id: "box", type: "rectangle", x: 100, y: 100, width: 180, height: 100, angle: Math.PI / 4 as Radians, label: { text: "Text draft" } }]);
  const text = store.document.elements.find(isTextElement)!;
  await store.execute("begin_text_edit", { id: text.id }, owner);
  const sessionId = store.ui.textSessionId!;
  await store.execute("update_text", { sessionId, text: "Typed before formatting" }, owner);
  await store.execute("ui.key", { key: "ArrowLeft", shift: true }, owner);
  const canonical = structuredClone(store.document), caret = store.ui.textCaret, selection = store.ui.textSelection;
  const result = await preview(store, 37);
  const shown = await snapshot(store);
  expect(shown.ui.editingTextStyle?.opacity).toBe(37);
  expect(shown.ui.editingTextLayer).not.toBeNull();
  expect(store.document).toEqual(canonical);
  expect([store.ui.textSessionId, store.ui.textCaret, store.ui.textSelection]).toEqual([sessionId, caret, selection]);
  await assert.rejects(preview(store, 10, "foreign", foreign), { code: "BUSY" });
  await cancel(store, "drag", foreign);
  expect((await snapshot(store)).ui.opacityPreview).toEqual(result.opacityPreview);
  await store.execute("run_action", { name: "changeOpacity", data: 37, expectedRevision: store.revision, expectedSelection: [...store.ui.selectedIds] }, owner);
  expect(store.ui.textSessionId).toBe(sessionId);
  expect(store.document.elements.find(element => element.id === text.id)?.opacity).toBe(37);
  expect(store.document.elements.find(element => element.id === "box")?.opacity).toBe(100);
  await store.execute("update_text", { sessionId, text: "Typing after formatting" }, owner);
  await store.execute("finish_text_edit", { sessionId, cancel: true }, owner);
  expect(store.document.elements.find(isTextElement)).toMatchObject({ originalText: "Typed before formatting", opacity: 37 });
  await store.execute("undo");
  expect(store.document.elements.find(isTextElement)).toMatchObject({ originalText: "Text draft", opacity: 100 });
});

test("source preview drives live embed plans, conflicts with font preview, and never finalizes an active drawing gesture", async () => {
  const iframe = newIframeElement({ type: "iframe", x: 200, y: 200, width: 300, height: 200 });
  const store = new DocumentStore({ type: "excalidraw", version: 2, source: "test", appState: {}, files: {}, elements: [
    { ...iframe, id: "page", customData: { generationData: { status: "done", html: "<html><body>Local page</body></html>" } } },
    ...convertToExcalidrawElements([{ type: "text", id: "text", x: 100, y: 100, text: "Font preview" }], { regenerateIds: false }),
  ] });
  await store.execute("select", { ids: ["page"] });
  await snapshot(store);
  const canonical = structuredClone(store.document);
  await preview(store, 25);
  expect((await snapshot(store)).ui.embeds.find(embed => embed.id === "page")?.opacity).toBe(0.25);
  expect(await store.execute("get_embeds")).toMatchObject({ embeds: [{ id: "page", opacity: 0.25 }] });
  expect(store.document).toEqual(canonical);
  await assert.rejects(store.execute("preview_font", { fontFamily: 6 }, owner), { code: "BUSY" });
  await cancel(store);
  await store.execute("select", { ids: ["text"] });
  await store.execute("preview_font", { fontFamily: 6 }, owner);
  await assert.rejects(preview(store, 30), { code: "BUSY" });
  expect((await snapshot(store)).ui.fontPreview).toMatchObject({ fontFamily: 6 });
  await store.execute("preview_font", { fontFamily: null }, owner);
  await store.execute("set_tool", { tool: "rectangle" });
  await store.execute("ui.pointer", { phase: "down", x: 600, y: 400 }, owner);
  const active = await snapshot(store);
  await assert.rejects(preview(store, 20), { code: "BUSY" });
  expect(store.hasPendingGesture).toBe(true);
  expect((await snapshot(store)).document).toEqual(active.document);
  await store.execute("cancel_gesture", {}, owner);
});

test("preview schema and source metadata failures preserve the exact canonical scene and current valid preview", async () => {
  expect(ToolSchema.parse(commandManifest().find(command => command.name === "preview_opacity")).name).toBe("preview_opacity");
  for (const input of [
    { previewId: "drag", opacity: 50 }, { previewId: "", opacity: null },
    { previewId: "drag", opacity: NaN, expectedRevision: 1 }, { previewId: "drag", opacity: 101, expectedRevision: 1 },
    { previewId: "drag", opacity: false, expectedRevision: 1 }, { previewId: "drag", opacity: null, extra: true },
  ]) expect(() => parseParams("preview_opacity", input)).toThrow();
  const store = drawing(); await store.execute("select", { ids: ["box"] });
  const result = await preview(store, 50), canonical = structuredClone(store.document);
  await assert.rejects(store.execute("preview_opacity", { previewId: "drag", opacity: -1, expectedRevision: store.revision }, owner), { code: "INVALID_PARAMS" });
  expect((await snapshot(store)).ui.opacityPreview).toEqual(result.opacityPreview);
  expect(store.document).toEqual(canonical);
  await cancel(store);
  const max = drawing();
  max.document.elements[0] = { ...max.document.elements[0]!, version: Number.MAX_SAFE_INTEGER };
  await max.execute("select", { ids: ["box"] });
  const before = await snapshot(max);
  await assert.rejects(preview(max, 20), { code: "INVALID_ACTION_RESULT" });
  const after = await snapshot(max);
  expect([after.document, after.revision, after.dirty, after.canUndo, after.canRedo, after.ui.opacityPreview])
    .toEqual([before.document, before.revision, before.dirty, before.canUndo, before.canRedo, null]);
});
