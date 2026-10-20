import { expect, test } from "bun:test";
import { actionDeleteSelected } from "@excalidraw/excalidraw/actions/actionDeleteSelected";
import type { AppClassProperties } from "@excalidraw/excalidraw/types";
import { DocumentStore } from "../engine/document";
import { Scene, createNativeCanvas, getDefaultAppState, isArrowElement, isTextElement, type ExcalidrawElement } from "../engine/upstream";

async function framedScene() {
  const source = new DocumentStore();
  await source.execute("create_elements", { elements: [
    { id: "frame", type: "frame", x: 0, y: 0, width: 400, height: 300, children: [] },
    { id: "inside", type: "rectangle", x: 40, y: 40, width: 100, height: 80, frameId: "frame", groupIds: ["cluster"], label: { text: "Inside" } },
    { id: "peer", type: "ellipse", x: 200, y: 40, width: 100, height: 80, frameId: "frame", groupIds: ["cluster"] },
    { id: "outside", type: "rectangle", x: 600, y: 40, width: 100, height: 80 },
    // Visually nested frames stay independent in the source scene model.
    { id: "inner-frame", type: "frame", x: 150, y: 150, width: 120, height: 100, children: [] },
    { id: "inner-child", type: "rectangle", x: 170, y: 170, width: 40, height: 30, frameId: "inner-frame" },
  ] });
  await source.execute("connect", { fromId: "outside", toId: "inside", label: "request" });
  const image = await source.execute("paste_image", { data: createNativeCanvas(2, 2).toBuffer("image/png").toString("base64"), mimeType: "image/png", x: 300, y: 150, width: 30 }) as { ids: string[] };
  const label = source.document.elements.find(element => isTextElement(element) && element.containerId === "inside")!;
  expect(label.frameId).toBe("frame");
  await source.execute("update_elements", { updates: [
    { id: image.ids[0]!, fields: { frameId: "frame" } },
  ] });
  return new DocumentStore(source.document);
}

function content(elements: readonly ExcalidrawElement[]) {
  return elements.map(({ version: _version, versionNonce: _nonce, updated: _updated, ...element }) => ({
    ...element, boundElements: element.boundElements?.toSorted((left, right) => left.id.localeCompare(right.id)) ?? element.boundElements,
  }));
}

function sourceSelection(store: DocumentStore, ids: string[]) {
  return new Scene(store.document.elements).getSelectedElements({
    selectedElementIds: Object.fromEntries(ids.map(id => [id, true])),
    includeBoundTextElement: true, includeElementsInFrames: true,
  });
}

test("frame copy uses source membership, bound labels, groups and portable image files without changing selection or history", async () => {
  const store = await framedScene();
  await store.execute("select", { ids: ["outside"] });
  const before = structuredClone(store.document), ui = structuredClone(store.ui), revision = store.revision;
  const expected = sourceSelection(store, ["frame"]);
  const copied = await store.execute("copy", { ids: ["frame"] }) as { text: string; ids: string[] };
  const data = JSON.parse(copied.text) as { elements: ExcalidrawElement[]; files: typeof store.document.files };
  expect(copied.ids).toEqual(expected.map(element => element.id)); expect(data.elements).toEqual(expected);
  expect(data.elements.some(element => isTextElement(element) && element.originalText === "Inside")).toBe(true);
  expect(data.elements.filter(element => element.groupIds.includes("cluster"))).toHaveLength(2);
  expect(copied.ids).not.toContain("inner-frame"); expect(copied.ids).not.toContain("inner-child");
  const image = data.elements.find(element => element.type === "image");
  if (image?.type !== "image" || !image.fileId) throw new Error("Missing copied image");
  expect(data.files).toEqual({ [image.fileId]: before.files[image.fileId]! });
  expect(store.document).toEqual(before); expect(store.ui).toEqual(ui); expect(store.revision).toBe(revision);
  expect(store.dirty).toBe(false); expect((await store.snapshot()).canUndo).toBe(false);

  const both = await store.execute("copy", { ids: ["frame", "inner-frame"] }) as { ids: string[] };
  expect(both.ids).toEqual(sourceSelection(store, ["frame", "inner-frame"]).map(element => element.id));
  expect(both.ids).toContain("inner-child");
});

test("frame cut applies source deletion and binding repair in one undo step", async () => {
  const store = await framedScene();
  await store.execute("select", { ids: ["frame"] });
  const before = structuredClone(store.document), expectedIds = sourceSelection(store, ["frame"]).map(element => element.id);
  const scene = new Scene(structuredClone(before.elements));
  const state = { ...getDefaultAppState(), ...before.appState, width: store.ui.width, height: store.ui.height, offsetLeft: 0, offsetTop: 0, selectedElementIds: { frame: true as const } };
  const expected = actionDeleteSelected.perform(scene.getElementsIncludingDeleted(), state, { withFrameChildren: true }, { scene, state } as unknown as AppClassProperties);
  if (!expected || expected instanceof Promise || !expected.elements) throw new Error("Expected synchronous source deletion");
  const result = await store.execute("cut") as { text: string; ids: string[] };
  expect(result.ids).toEqual(expectedIds);
  expect(content(store.document.elements)).toEqual(content(expected.elements));
  expect(store.ui.selectedIds).toEqual(Object.keys(expected.appState!.selectedElementIds!).filter(id => expected.appState!.selectedElementIds![id]));
  expect(store.document.elements.find(element => isTextElement(element) && element.originalText === "Inside")?.isDeleted).toBe(true);
  const arrow = store.document.elements.find(isArrowElement)!;
  expect(arrow.isDeleted).toBe(false); expect(arrow.endBinding).toBeNull(); expect(arrow.startBinding?.elementId).toBe("outside");
  expect(store.document.files).toEqual(before.files);
  await store.execute("undo");
  expect(content(store.document.elements)).toEqual(content(before.elements)); expect(store.document.files).toEqual(before.files); expect(store.dirty).toBe(false);
  expect(await store.execute("undo")).toMatchObject({ changed: false });
  await store.execute("redo");
  expect(content(store.document.elements.filter(element => !isArrowElement(element)))).toEqual(content(expected.elements.filter(element => !isArrowElement(element))));
  const expectedArrow = expected.elements.find(isArrowElement)!, redoneArrow = store.document.elements.find(isArrowElement)!;
  // Source history recomputes a bound endpoint, which can differ by machine epsilon.
  for (const key of ["x", "y", "width", "height"] as const) expect(redoneArrow[key]).toBeCloseTo(expectedArrow[key], 8);
  expect(redoneArrow.points).toHaveLength(expectedArrow.points.length);
  for (const [index, point] of redoneArrow.points.entries()) {
    expect(point[0]).toBeCloseTo(expectedArrow.points[index]![0], 8); expect(point[1]).toBeCloseTo(expectedArrow.points[index]![1], 8);
  }
  expect(content([{ ...redoneArrow, x: expectedArrow.x, y: expectedArrow.y, width: expectedArrow.width, height: expectedArrow.height, points: expectedArrow.points }])).toEqual(content([expectedArrow]));
});

test("explicit frame cut ignores unrelated selection and a later failed batch restores bindings, files and redo", async () => {
  const store = await framedScene();
  await store.execute("update_elements", { updates: [{ id: "outside", fields: { x: 650 } }] });
  await store.execute("undo");
  await store.execute("select", { ids: ["outside"] });
  const before = structuredClone(store.document), ui = structuredClone(store.ui), revision = store.revision;
  await expect(store.execute("batch", { commands: [
    { method: "cut", params: { ids: ["frame"] } },
    { method: "update_elements", params: { updates: [{ id: "missing", fields: { x: 20 } }] } },
  ] })).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect(store.document).toEqual(before); expect(store.ui).toEqual(ui); expect(store.revision).toBe(revision);
  expect((await store.snapshot()).canRedo).toBe(true);
  await store.execute("redo"); expect(store.document.elements.find(element => element.id === "outside")?.x).toBe(650);
  await store.execute("cut", { ids: ["frame"] });
  expect(store.document.elements.find(element => element.id === "outside")?.isDeleted).toBe(false);
  expect(store.document.elements.find(element => element.id === "frame")?.isDeleted).toBe(true);
});
