import { expect, test } from "bun:test";
import { loadImage } from "@napi-rs/canvas";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { semanticDocumentHash } from "../engine/history";
import { createNativeCanvas } from "../engine/upstream";

function fixture(width: number, height: number) {
  const canvas = createNativeCanvas(width, height), context = canvas.getContext("2d");
  context.fillStyle = "red"; context.fillRect(0, 0, width / 4, height);
  context.fillStyle = "blue"; context.fillRect(width / 4, 0, width * 3 / 4, height);
  return parseDocument({ type: "excalidraw", elements: [
    { id: "image", type: "image", x: 100, y: 100, width: 100, height: 80, fileId: "pixels", status: "saved", scale: [1, 1] },
  ], files: { pixels: { id: "pixels", mimeType: "image/png", created: 1, dataURL: canvas.toDataURL("image/png") } } });
}

async function warmCrop(store: DocumentStore) {
  await store.execute("ui.key", { key: "Escape" });
  await store.execute("select", { ids: ["image"] });
  await store.execute("ui.key", { key: "Enter" });
  await store.execute("ui.pointer", { phase: "move", x: 0, y: 0 });
}

async function cropHalf(store: DocumentStore) {
  const snapshot = await store.snapshot();
  if (!("ui" in snapshot) || !snapshot.ui) throw new Error("Expected a full snapshot");
  const handle = snapshot.ui.handles.find(handle => handle.kind === "se");
  if (!handle) throw new Error("Expected a southeast crop handle");
  await store.execute("ui.pointer", { phase: "down", x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 });
  await store.execute("ui.pointer", { phase: "move", x: 150, y: 140 });
  await store.execute("ui.pointer", { phase: "up", x: 150, y: 140 });
  return store.document.elements.find(element => element.id === "image");
}

test("crop uses current image pixels after same-ID import and undo/redo", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-crop-"));
  const store = new DocumentStore(fixture(200, 160));
  try {
    await warmCrop(store);
    await store.execute("ui.key", { key: "Escape" });
    const original = semanticDocumentHash(store.document);
    const path = join(directory, "replacement.excalidraw");
    await Bun.write(path, JSON.stringify(fixture(400, 320)));
    await store.execute("import_file", { path });
    const imported = semanticDocumentHash(store.document);
    const expected = { x: 0, y: 0, width: 200, height: 160, naturalWidth: 400, naturalHeight: 320 };
    await warmCrop(store);
    expect(await cropHalf(store)).toMatchObject({ width: 50, height: 40, crop: expected });
    const cropped = semanticDocumentHash(store.document);
    const output = await store.execute("export_file", { format: "png" }) as { data: string };
    const image = await loadImage(Buffer.from(output.data, "base64"));
    const canvas = createNativeCanvas(image.width, image.height), context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    expect(Array.from(context.getImageData(20, 20, 1, 1).data)).toEqual([255, 0, 0, 255]);
    expect(Array.from(context.getImageData(50, 20, 1, 1).data)).toEqual([0, 0, 255, 255]);
    await store.execute("undo"); expect(semanticDocumentHash(store.document)).toBe(imported);
    // Entering the crop editor is a separate upstream history step.
    await store.execute("undo");
    await store.execute("undo"); expect(semanticDocumentHash(store.document)).toBe(original);
    await warmCrop(store);
    await store.execute("redo"); expect(semanticDocumentHash(store.document)).toBe(imported);
    await warmCrop(store);
    await store.execute("redo");
    await store.execute("redo"); expect(semanticDocumentHash(store.document)).toBe(cropped);
    await store.execute("undo");
    await warmCrop(store);
    expect(await cropHalf(store)).toMatchObject({ crop: expected });
  } finally { store.dispose(); await rm(directory, { recursive: true, force: true }); }
});

test("crop rejects missing or unreadable replacement files and follows in-place byte changes", async () => {
  const store = new DocumentStore(fixture(200, 160));
  try {
    await warmCrop(store);
    const file = store.document.files.pixels!;
    for (const missing of [true, false]) {
      if (missing) delete store.document.files.pixels;
      else store.document.files.pixels = { ...file, dataURL: `data:image/png;base64,${Buffer.from("not a valid image").toString("base64")}` as typeof file.dataURL };
      const before = structuredClone(store.document), revision = store.revision;
      await expect(store.execute("ui.pointer", { phase: "move", x: 0, y: 0 })).rejects.toThrow();
      expect(store.document).toEqual(before);
      expect(store.revision).toBe(revision);
      store.document.files.pixels = file;
      await warmCrop(store);
    }
    file.dataURL = fixture(400, 320).files.pixels!.dataURL;
    expect(await cropHalf(store)).toMatchObject({ crop: {
      x: 0, y: 0, width: 200, height: 160, naturalWidth: 400, naturalHeight: 320,
    } });
  } finally { store.dispose(); }
});
