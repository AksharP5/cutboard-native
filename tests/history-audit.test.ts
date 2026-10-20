import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { semanticDocumentHash } from "../engine/history";
import { createNativeCanvas } from "../engine/upstream";

test("agent patches cannot hide content edits behind unchanged source version fields", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-history-audit-"));
  try {
    const path = join(directory, "drawing.excalidraw"), store = new DocumentStore();
    await store.execute("create_elements", { elements: [{ id: "a", type: "rectangle", x: 0, y: 0, width: 100, height: 80 }] });
    await store.execute("save", { path });
    await store.execute("update_elements", { updates: [{ id: "a", fields: { x: 10 } }] });
    await store.execute("undo");
    const before = structuredClone(store.document), ui = structuredClone(store.ui), revision = store.revision, bytes = await readFile(path, "utf8");
    const history = await store.snapshot();
    expect(history.canRedo).toBe(true);
    const { version, versionNonce } = before.elements[0]!;
    for (const [method, params] of [
      ["update_elements", { updates: [{ id: "a", fields: { x: 100, version, versionNonce } }] }],
      ["set_style", { ids: [], style: { strokeColor: "#f00", updated: 1 } }],
      ["batch", { commands: [
        { method: "update_elements", params: { updates: [{ id: "a", fields: { x: 200 } }] } },
        { method: "set_style", params: { style: { strokeColor: "#f00", versionNonce } } },
      ] }],
    ] as const) {
      await expect(store.execute(method, params)).rejects.toThrow();
      expect(store.document).toEqual(before); expect(store.ui).toEqual(ui); expect(store.revision).toBe(revision); expect(store.dirty).toBe(false);
      const after = await store.snapshot(); expect([after.canUndo, after.canRedo]).toEqual([history.canUndo, history.canRedo]);
    }
    await store.execute("update_elements", { updates: [{ id: "a", fields: { x: 100 } }] });
    expect(store.revision).toBeGreaterThan(revision); expect(store.dirty).toBe(true);
    await store.execute("undo");
    expect(semanticDocumentHash(store.document)).toBe(semanticDocumentHash(before)); expect(store.dirty).toBe(false);
    expect(await readFile(path, "utf8")).toBe(bytes);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("committed image commands cannot create uninitialized images that source history skips", async () => {
  const store = new DocumentStore();
  await store.execute("paste_image", { data: createNativeCanvas(2, 2).toBuffer("image/png").toString("base64"), mimeType: "image/png", x: 0, y: 0 });
  const id = store.document.elements[0]!.id;
  await store.execute("update_elements", { updates: [{ id, fields: { x: 10 } }] }); await store.execute("undo");
  const before = structuredClone(store.document), ui = structuredClone(store.ui), revision = store.revision, history = await store.snapshot();
  expect(history.canRedo).toBe(true);
  for (const [method, params] of [
    ["update_elements", { updates: [{ id, fields: { fileId: null } }] }],
    ["set_style", { ids: [id], style: { fileId: "" } }],
    ["create_elements", { elements: [
      { id: "preceding", type: "rectangle", x: 200, y: 0, width: 100, height: 80 },
      { id: "uninitialized", type: "image", x: 400, y: 0, width: 100, height: 80, fileId: "" },
    ] }],
  ] as const) {
    await expect(store.execute(method, params)).rejects.toThrow();
    expect(store.document).toEqual(before); expect(store.ui).toEqual(ui); expect(store.revision).toBe(revision);
    const after = await store.snapshot(); expect([after.canUndo, after.canRedo]).toEqual([history.canUndo, history.canRedo]);
  }
  await store.execute("update_elements", { updates: [{ id, fields: { x: 100 } }] }); await store.execute("undo");
  expect(semanticDocumentHash(store.document)).toBe(semanticDocumentHash(before));
  const placeholder = new DocumentStore(parseDocument({ ...before, elements: before.elements.map(element => ({ ...element, fileId: null })) }));
  await placeholder.execute("update_elements", { updates: [{ id, fields: { opacity: 40 } }] });
  expect(placeholder.document.elements[0]!.opacity).toBe(40);
});
