import { expect, test } from "bun:test";
import { FRAME_STYLE } from "@excalidraw/common";
import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import type { GenerationContext } from "../engine/generation";
import { semanticDocumentHash } from "../engine/history";
import { getCommonBounds, isMagicFrameElement, Scene } from "../engine/upstream";

const owner = { clientId: "native" };
const fixture = (elements: unknown[] = []) => new DocumentStore(parseDocument({ type: "excalidraw", version: 2, elements }));
const shape = (id: string, x = 100, patch = {}) => ({ id, type: "rectangle", x, y: 120, width: 80, height: 40, ...patch });
const selectTool = (store: DocumentStore) => store.execute("select_magicframe_tool", {}, owner);

test("magic-frame selection uses source bounds and exact membership, then keeps wrapping and completed output in one undo", async () => {
  const store = fixture([
    shape("first", 100, { locked: true, customData: { retained: "application" } }),
    shape("second", 250, { angle: Math.PI / 4 }),
    shape("neighbor", 70, { y: 90, width: 20, height: 20 }),
    shape("foreign-child", 120, { frameId: "foreign" }),
    { id: "foreign", type: "frame", x: 2000, y: 2000, width: 200, height: 200 },
  ]);
  const { ids: [labelId] } = await store.execute("add_text", { text: "Bound label", containerId: "first" }) as { ids: string[] };
  await store.execute("set_tool", { tool: "rectangle" });
  await store.execute("select", { ids: ["first", "second"] });
  await store.execute("set_style", { ids: [], style: { opacity: 17, strokeColor: "#ff0000", roughness: 2 } });
  const before = semanticDocumentHash(store.document);
  const selected = new Scene(store.document.elements).getSelectedElements({ selectedElementIds: { first: true, second: true } });
  const [left, top, right, bottom] = getCommonBounds(selected);
  const started = await selectTool(store) as GenerationContext;
  const frame = store.document.elements.find(element => element.id === started.frame.id)!;
  expect(frame).toMatchObject({ type: "magicframe", x: left - 50, y: top - 50, width: right - left + 100,
    height: bottom - top + 100, opacity: 100, locked: false, strokeColor: FRAME_STYLE.strokeColor,
    strokeWidth: FRAME_STYLE.strokeWidth, roughness: FRAME_STYLE.roughness });
  expect(store.document.elements.find(element => element.id === "first")).toMatchObject({ frameId: frame.id, locked: true,
    customData: { retained: "application" } });
  expect(store.document.elements.find(element => element.id === "second")?.frameId).toBe(frame.id);
  expect(store.document.elements.find(element => element.id === labelId)?.frameId).toBeNull();
  expect(store.document.elements.find(element => element.id === "neighbor")?.frameId).toBeNull();
  expect(store.document.elements.find(element => element.id === "foreign-child")?.frameId).toBe("foreign");
  expect(started.children.map(element => element.id)).toEqual(["first", "second", "neighbor", labelId]);
  expect(started.iframe).toMatchObject({ x: frame.x + frame.width + 30, y: frame.y,
    width: frame.width, height: frame.height, opacity: 17, locked: false });
  expect(store.ui.tool).toBe("rectangle");
  expect(store.ui.selectedIds).toEqual([started.iframe.id]);
  const html = "<!DOCTYPE html><html><body>Completed selection</body></html>";
  await store.execute("generation_finish", { jobId: started.jobId, result: { status: "done", html } }, owner);
  await store.execute("undo");
  expect(semanticDocumentHash(store.document)).toBe(before);
  expect(store.document.elements.filter(element => !element.isDeleted).map(element => element.id))
    .toEqual(["first", "second", "neighbor", "foreign-child", "foreign", labelId]);
  await store.execute("redo");
  expect(store.document.elements.find(element => element.id === started.iframe.id))
    .toMatchObject({ isDeleted: false, customData: { generationData: { status: "done", html } } });
  expect(await store.execute("get_generations")).toMatchObject({ jobs: [] });
});

test("empty, frame-like and frame-member selections only enter drawing mode", async () => {
  const elements = [shape("free"), shape("member", 140, { frameId: "regular" }),
    { id: "regular", type: "frame", x: 50, y: 50, width: 300, height: 300 },
    { id: "magic", type: "magicframe", x: 500, y: 50, width: 300, height: 300 }];
  for (const ids of [[], ["regular"], ["member"], ["magic", "free"]]) {
    const store = fixture(elements);
    await store.execute("select", { ids });
    const before = semanticDocumentHash(store.document);
    expect(await selectTool(store)).toMatchObject({ tool: "magicframe" });
    expect(store.ui.selectedIds).toEqual([]);
    expect(semanticDocumentHash(store.document)).toBe(before);
    expect(store.dirty).toBe(false);
    expect(await store.execute("get_generations")).toMatchObject({ jobs: [] });
    expect(await store.execute("undo")).toMatchObject({ changed: false });
  }
});

test("a single locked magic frame is reused, while an empty one uses the actual source tool fallback", async () => {
  const store = fixture([{ id: "magic", type: "magicframe", x: 50, y: 50, width: 300, height: 300, locked: true },
    shape("member", 100, { frameId: "magic" })]);
  await store.execute("select", { ids: ["magic"] });
  const started = await selectTool(store) as GenerationContext;
  expect(started.frame).toMatchObject({ id: "magic", locked: true });
  expect(store.document.elements.filter(isMagicFrameElement)).toHaveLength(1);
  expect(started.iframe.locked).toBe(false);
  expect(started.children.map(element => element.id)).toEqual(["member"]);
  await store.execute("generation_cancel", { jobId: started.jobId }, owner);

  const empty = fixture([{ id: "magic", type: "magicframe", x: 50, y: 50, width: 300, height: 300 }]);
  await empty.execute("select", { ids: ["magic"] });
  const before = semanticDocumentHash(empty.document);
  expect(await selectTool(empty)).toMatchObject({ tool: "magicframe" });
  expect(semanticDocumentHash(empty.document)).toBe(before);
  expect(await empty.execute("get_generations")).toMatchObject({ jobs: [] });
  expect(await empty.execute("undo")).toMatchObject({ changed: false });
  await expect(empty.execute("generation_begin", { frameId: "magic" }, owner))
    .rejects.toMatchObject({ code: "GENERATION_NOT_STARTED", message: "Cannot generate from an empty frame" });
});

test("failed wrapping restores the document, selection, revision and undo baseline without leaving a generation", async () => {
  const store = fixture([shape("exhausted", 100, { version: Number.MAX_SAFE_INTEGER - 1 })]);
  await store.execute("select", { ids: ["exhausted"] });
  const before = structuredClone(store.document), ui = structuredClone(store.ui), revision = store.revision;
  await expect(selectTool(store)).rejects.toMatchObject({ code: "VERSION_EXHAUSTED" });
  expect(store.document).toEqual(before);
  expect(store.ui).toEqual(ui);
  expect(store.revision).toBe(revision);
  expect(await store.execute("get_generations")).toMatchObject({ jobs: [] });
  expect(await store.execute("undo")).toMatchObject({ changed: false });
  expect(await store.execute("redo")).toMatchObject({ changed: false });
});

test("low-level set_tool still only switches tools instead of wrapping a selection", async () => {
  const store = fixture([shape("free")]);
  await store.execute("select", { ids: ["free"] });
  const before = semanticDocumentHash(store.document);
  await store.execute("set_tool", { tool: "magicframe" }, owner);
  expect(store.ui.tool).toBe("magicframe"); expect(store.ui.selectedIds).toEqual([]);
  expect(semanticDocumentHash(store.document)).toBe(before);
  expect(await store.execute("get_generations")).toMatchObject({ jobs: [] });
});
