import { expect, test } from "bun:test";
import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { semanticDocumentHash } from "../engine/history";
import { createNativeCanvas } from "../engine/upstream";

function fixture(count = 2) {
  const canvas = createNativeCanvas(4, 4), context = canvas.getContext("2d");
  context.fillStyle = "red"; context.fillRect(0, 0, 2, 4);
  context.fillStyle = "blue"; context.fillRect(2, 0, 2, 4);
  const image = { type: "image", width: 40, height: 40, fileId: "pixels", status: "saved", scale: [1, 1],
    crop: { x: 1, y: 1, width: 2, height: 2, naturalWidth: 4, naturalHeight: 4 } };
  return parseDocument({ type: "excalidraw", futureDocument: { retained: true }, elements: [
    { id: "frame", type: "frame", x: 50, y: 50, width: 500, height: 500 },
    ...Array.from({ length: count }, (_, index) => ({ ...image, id: `image-${index}`, x: 100 + index % 20 * 70, y: 100 + Math.floor(index / 20) * 70,
      angle: index === 1 ? 0.6 : 0, scale: index === 1 ? [-1, 1] : [1, 1], locked: index === 1,
      frameId: index < 2 ? "frame" : null, customData: { retained: index }, futureImage: { retained: true } })),
    { ...image, id: "untouched", x: 1800, y: 0 },
    { ...image, id: "deleted", x: 1900, y: 0, isDeleted: true },
    { id: "shape", type: "rectangle", x: 2000, y: 0, width: 40, height: 40 },
  ], files: { pixels: { id: "pixels", mimeType: "image/png", created: 1, dataURL: canvas.toDataURL("image/png"), futureFile: { retained: true } } } });
}

function content(store: DocumentStore) {
  return { ...store.document, elements: store.document.elements.map(({ updated: _updated, versionNonce: _nonce, ...element }) => element) };
}

test("bulk uncrop resets more than 1000 images in one undo step without touching other content", async () => {
  const store = new DocumentStore(fixture(1001));
  try {
    await store.execute("select", { ids: ["image-1", "shape"] });
    const ids = store.document.elements.filter(element => element.id.startsWith("image-")).map(element => element.id);
    const before = semanticDocumentHash(store.document), selection = [...store.ui.selectedIds], revision = store.revision;
    const untouched = structuredClone(store.document.elements.filter(element => !ids.includes(element.id)));
    const files = structuredClone(store.document.files);
    expect(await store.execute("uncrop_images", { ids: [...ids].reverse().concat(ids[0]!) })).toMatchObject({ ids });
    expect(store.revision).toBe(revision + 1);
    expect(store.document.elements.filter(element => element.id.startsWith("image-")).every(element => element.type === "image" && element.crop === null)).toBe(true);
    expect(store.document.elements.find(element => element.id === "image-0")).toMatchObject({ x: 80, y: 80, width: 80, height: 80, frameId: "frame", futureImage: { retained: true } });
    expect(store.document.elements.filter(element => !ids.includes(element.id))).toEqual(untouched);
    expect(store.document.files).toEqual(files);
    expect(store.ui.selectedIds).toEqual(selection);
    const after = semanticDocumentHash(store.document);
    await store.execute("undo"); expect(semanticDocumentHash(store.document)).toBe(before); expect(store.dirty).toBe(false);
    await store.execute("redo"); expect(semanticDocumentHash(store.document)).toBe(after);
    const state = structuredClone(store.document), currentRevision = store.revision;
    expect(await store.execute("uncrop_images", { ids: [] })).toMatchObject({ ids: [] });
    expect(store.document).toEqual(state); expect(store.revision).toBe(currentRevision);
  } finally { store.dispose(); }
});

test("bulk uncrop matches individual source commands for rotated, flipped, framed and bound images", async () => {
  const setup = new DocumentStore(fixture());
  await setup.execute("connect", { fromId: "image-0", toId: "image-1", label: "Attached" });
  const document = structuredClone(setup.document); setup.dispose();
  const bulk = new DocumentStore(structuredClone(document)), singles = new DocumentStore(structuredClone(document));
  try {
    await bulk.execute("uncrop_images", { ids: ["image-1", "image-0"] });
    await singles.execute("batch", { commands: ["image-0", "image-1"].map(id => ({ method: "uncrop_image", params: { id } })) });
    expect(content(bulk)).toEqual(content(singles));
    const before = semanticDocumentHash(document);
    await bulk.execute("undo"); expect(semanticDocumentHash(bulk.document)).toBe(before);
    await singles.execute("undo"); expect(content(bulk)).toEqual(content(singles));
    await bulk.execute("redo"); await singles.execute("redo");
    expect(content(bulk)).toEqual(content(singles));
    expect(await singles.execute("uncrop_image", { id: "image-0" })).toMatchObject({ id: "image-0" });
  } finally { bulk.dispose(); singles.dispose(); }
});

test("invalid uncrop targets and failed outer batches preserve state and redo atomically", async () => {
  const store = new DocumentStore(fixture());
  try {
    await store.execute("update_elements", { updates: [{ id: "shape", fields: { x: 2100 } }] });
    await store.execute("undo");
    const before = { document: structuredClone(store.document), ui: structuredClone(store.ui), revision: store.revision, dirty: store.dirty };
    for (const id of ["missing", "deleted", "shape"]) {
      const message = id === "shape" ? "Uncrop requires an image" : `Unknown element: ${id}`;
      await expect(store.execute("uncrop_images", { ids: ["image-0", id] })).rejects.toThrow(message);
      await expect(store.execute("uncrop_image", { id })).rejects.toThrow(message);
      expect({ document: store.document, ui: store.ui, revision: store.revision, dirty: store.dirty }).toEqual(before);
    }
    await expect(store.execute("batch", { commands: [
      { method: "uncrop_images", params: { ids: ["image-0", "image-1"] } },
      { method: "update_elements", params: { updates: [{ id: "missing", fields: { x: 0 } }] } },
    ] })).rejects.toThrow("Unknown element: missing");
    expect({ document: store.document, ui: store.ui, revision: store.revision, dirty: store.dirty }).toEqual(before);
    await store.execute("redo"); expect(store.document.elements.find(element => element.id === "shape")!.x).toBe(2100);
  } finally { store.dispose(); }
});
