import { expect, test } from "bun:test";
import { DocumentStore } from "../engine/document";
import { createNativeCanvas } from "../engine/upstream";

const data = createNativeCanvas(2400, 1600).toBuffer("image/png").toString("base64");

test("cursor image insertion uses source zoom sizing and raw-point centering while ordinary API placement stays explicit", async () => {
  for (const zoom of [0.25, 1, 2]) {
    const store = new DocumentStore();
    await store.execute("set_viewport", { width: 1000, height: 800, zoom, gridSize: 20 });
    const beforeDirty = store.dirty;
    await store.execute("paste_image", { data, mimeType: "image/png", x: 113, y: 87, positioning: "cursor" });
    const image = store.document.elements.find(element => element.type === "image")!;
    const height = Math.min(1600, 680, 400 / zoom);
    expect([image.width, image.height]).toEqual([height * 1.5, height]);
    expect([image.x + image.width / 2, image.y + image.height / 2]).toEqual([113, 87]);
    const fileIds = Object.keys(store.document.files); expect(fileIds).toHaveLength(1);
    await store.execute("undo"); expect(store.document.elements.filter(element => !element.isDeleted)).toEqual([]); expect(store.document.files).toEqual({}); expect(store.dirty).toBe(beforeDirty);
    await store.execute("redo"); expect(Object.keys(store.document.files)).toEqual(fileIds);
  }
  const store = new DocumentStore();
  await store.execute("paste_image", { data, mimeType: "image/png", x: 113, y: 87, width: 300 });
  expect(store.document.elements[0]).toMatchObject({ x: 113, y: 87, width: 300, height: 200 });
});

test("cursor images keep source frame-at-snapped-placeholder membership and ordered rendering", async () => {
  const store = new DocumentStore();
  await store.execute("set_viewport", { gridSize: 20 });
  await store.execute("create_elements", { elements: [{ id: "frame", type: "frame", x: 116, y: 76, width: 100, height: 100 }] });
  await store.execute("paste_image", { data, mimeType: "image/png", x: 113, y: 87, positioning: "cursor" });
  const image = store.document.elements.find(element => element.type === "image")!;
  expect(image.frameId).toBe("frame"); expect(store.document.elements.indexOf(image)).toBeLessThan(store.document.elements.findIndex(element => element.id === "frame"));
  expect([image.x + image.width / 2, image.y + image.height / 2]).toEqual([113, 87]);
  await store.execute("undo"); expect(store.document.elements.filter(element => !element.isDeleted).map(element => element.id)).toEqual(["frame"]);
});

test("an ambiguous cursor/explicit-width request rejects before changing files, redo, or revision", async () => {
  const store = new DocumentStore();
  await store.execute("paste_image", { data, mimeType: "image/png" }); await store.execute("undo");
  const before = { document: structuredClone(store.document), ui: structuredClone(store.ui), revision: store.revision };
  await expect(store.execute("paste_image", { data, mimeType: "image/png", width: 300, positioning: "cursor" })).rejects.toMatchObject({ code: "INVALID_PARAMS" });
  expect({ document: store.document, ui: store.ui, revision: store.revision }).toEqual(before); expect((await store.snapshot()).canRedo).toBe(true);
});

test("cursor image insertion resolves source frame ownership before new images can occlude the hit", async () => {
  const small = createNativeCanvas(8, 8).toBuffer("image/png").toString("base64");
  for (const cover of ["none", "locked-frame", "overlay"] as const) {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [
      { type: "frame", id: "frame", x: 0, y: 0, width: 500, height: 500, locked: cover === "locked-frame", children: [] },
      ...(cover === "overlay" ? [{ type: "rectangle", id: "overlay", x: 10, y: 10, width: 400, height: 400, backgroundColor: "#ff0000", frameId: null }] : []),
    ] });
    await store.execute("select", { ids: [] });
    await store.execute("paste_image", { data: small, mimeType: "image/png", x: 100, y: 100, positioning: "cursor" });
    const image = store.document.elements.find(element => element.type === "image")!;
    expect(image.frameId).toBe(cover === "none" ? "frame" : null);
  }
});

test("pasting a 4K screenshot over 8 MB of base64 inserts it, while malformed data still rejects", async () => {
  const canvas = createNativeCanvas(3840, 2160); const context = canvas.getContext("2d");
  const noise = context.createImageData(3840, 500);
  for (let index = 0; index < noise.data.length; index++) noise.data[index] = (Math.random() * 256) | 0;
  context.putImageData(noise, 0, 0);
  const screenshot = canvas.toBuffer("image/png").toString("base64");
  expect(screenshot.length).toBeGreaterThan(8 * 1024 * 1024);
  const store = new DocumentStore();
  await store.execute("paste_image", { data: screenshot, mimeType: "image/png" });
  expect(store.document.elements.map(element => element.type)).toEqual(["image"]);
  for (const malformed of ["A===", "AA=A", "AAA", "AA*A"])
    await expect(store.execute("paste_image", { data: malformed, mimeType: "image/png" })).rejects.toMatchObject({ code: "INVALID_PARAMS" });
}, 30_000);
