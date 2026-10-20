import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadImage } from "@napi-rs/canvas";
import { DocumentStore } from "../engine/document";
import { createNativeCanvas, getCommonBounds } from "../engine/upstream";

test("multiple local images normalize and share cursor layout, frame membership and one undo boundary", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-images-"));
  try {
    const large = join(directory, "large.png"), small = join(directory, "small.png");
    await writeFile(large, createNativeCanvas(2400, 1600).toBuffer("image/png"));
    await writeFile(small, createNativeCanvas(16, 32).toBuffer("image/png"));
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [{ type: "frame", id: "frame", x: -1000, y: -1000, width: 3000, height: 3000, children: [] }] });
    await store.execute("set_viewport", { width: 1000, height: 800, zoom: 2 });
    const before = structuredClone(store.document);
    const result = await store.execute("add_images", { paths: [large, small, small], x: 300, y: 250 });
    expect(result).toMatchObject({ warnings: [], ids: expect.arrayContaining([expect.any(String)]) });
    const images = store.document.elements.filter(element => element.type === "image").filter(element => !element.isDeleted);
    expect(images).toHaveLength(3);
    expect(new Set(images.map(image => image.fileId)).size).toBe(2);
    expect(images.map(image => [image.width, image.height])).toEqual([[300, 200], [16, 32], [16, 32]]);
    expect(images.every(image => image.frameId === "frame" && image.crop === null)).toBe(true);
    expect(store.ui.selectedIds).toEqual(images.map(image => image.id));
    const bounds = getCommonBounds(images);
    expect([(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2]).toEqual([300, 250]);
    const first = images[0]!, binary = store.document.files[first.fileId!]!;
    expect(binary.id).toHaveLength(40);
    const decoded = await loadImage(binary.dataURL);
    expect([decoded.width, decoded.height]).toEqual([1440, 960]);
    const geometry = images.map(({ id, x, y, width, height, fileId, frameId }) => ({ id, x, y, width, height, fileId, frameId }));
    await store.execute("undo");
    expect(store.document.elements.filter(element => !element.isDeleted)).toEqual(before.elements);
    expect(store.document.files).toEqual(before.files);
    await store.execute("redo");
    expect(store.document.elements.filter(element => element.type === "image").filter(element => !element.isDeleted).map(({ id, x, y, width, height, fileId, frameId }) => ({ id, x, y, width, height, fileId, frameId }))).toEqual(geometry);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("bulk image failures preserve valid inputs in order and all-invalid input preserves redo", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-images-"));
  try {
    const valid = join(directory, "valid.png"), bad = join(directory, "bad.png"), missing = join(directory, "missing.png");
    await writeFile(valid, createNativeCanvas(8, 16).toBuffer("image/png"));
    await writeFile(bad, "broken PNG");
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [{ type: "rectangle", id: "redo", x: 0, y: 0, width: 100, height: 100 }] });
    await store.execute("undo");
    const before = await store.snapshot();
    expect(await store.execute("add_images", { paths: [bad, missing] })).toMatchObject({ ids: [], warnings: [expect.stringContaining("bad.png"), expect.stringContaining("missing.png")] });
    expect(await store.snapshot()).toEqual(before);
    await store.execute("redo");
    expect(store.document.elements.some(element => element.id === "redo" && !element.isDeleted)).toBe(true);
    const placed = await store.execute("add_images", { paths: [bad, valid, missing, valid], x: 450, y: 300 });
    expect(placed).toMatchObject({ ids: [expect.any(String), expect.any(String)], warnings: [expect.stringContaining("bad.png"), expect.stringContaining("missing.png")] });
    expect(store.document.elements.filter(element => element.type === "image" && !element.isDeleted)).toHaveLength(2);
    expect(Object.keys(store.document.files)).toHaveLength(1);
    await store.execute("undo");
    expect(store.document.elements.filter(element => !element.isDeleted).map(element => element.id)).toEqual(["redo"]);
    expect(store.document.files).toEqual({});
  } finally { await rm(directory, { recursive: true, force: true }); }
});
