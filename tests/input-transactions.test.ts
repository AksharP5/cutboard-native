import { expect, spyOn, test } from "bun:test";
import assert from "node:assert/strict";
import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { SemanticDocumentHash, semanticDocumentHash } from "../engine/history";
import * as protocol from "../engine/protocol";
import { Scene } from "../engine/upstream";

const owner = { clientId: "pointer" }, foreign = { clientId: "navigator" };
function fixture() {
  return new DocumentStore(parseDocument({ type: "excalidraw", version: 2,
    retained: { nested: ["document extension"] }, appState: { nativeExtension: { retained: true } },
    elements: [
      { id: "node", type: "rectangle", x: 20, y: 30, width: 200, height: 100, customData: { retained: [1, 2] }, groupIds: ["group"], frameId: "frame" },
      { id: "arrow", type: "arrow", x: 300, y: 30, width: 100, height: 50, points: [[0, 0], [100, 50]] },
      { id: "stroke", type: "freedraw", x: 400, y: 300, width: 1418, height: 80, points: Array.from({ length: 1419 }, (_, index) => [index, Math.sin(index / 12) * 40]) },
      { id: "peer", type: "diamond", x: 600, y: 30, width: 100, height: 80, groupIds: ["group"], frameId: "frame" },
      { id: "frame", type: "frame", x: 0, y: 0, width: 800, height: 180 },
    ],
    files: { unused: { id: "unused", mimeType: "image/png", created: 1,
      dataURL: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jFoAAAAAASUVORK5CYII=" } },
  }));
}

test("idle pointer movement retains scene objects and redo without copying document content", async () => {
  const store = fixture();
  try {
    await store.execute("create_elements", { elements: [{ id: "redo", type: "ellipse", x: 900, y: 900, width: 30, height: 30 }] });
    await store.execute("undo");
    const baseline = structuredClone(store.document), contentHash = semanticDocumentHash(store.document);
    for (const { tool, ids } of [
      { tool: "selection", ids: [] }, { tool: "selection", ids: ["node"] },
      { tool: "selection", ids: ["node", "arrow"] }, { tool: "selection", ids: ["frame"] }, { tool: "lasso", ids: ["node"] },
      { tool: "rectangle", ids: [] }, { tool: "freedraw", ids: [] }, { tool: "hand", ids: [] },
    ]) {
      await store.execute("set_tool", { tool }, owner);
      await store.execute("select", { ids }, owner);
      const document = store.document, elements = document.elements, files = document.files, revision = store.revision;
      const copies = spyOn(globalThis, "structuredClone");
      try {
        await store.execute("ui.pointer", { phase: "move", x: -100, y: -100, ctrl: true }, owner);
        await store.execute("ui.pointer", { phase: "move", x: 80, y: 80, alt: true, shift: true }, owner);
        expect(copies.mock.calls.some(([value]) => value === document || value === elements || value === files)).toBe(false);
      } finally { copies.mockRestore(); }
      expect(store.document.elements).toBe(elements); expect(store.document.files).toBe(files);
      expect(store.document.elements).toEqual(baseline.elements); expect(store.document.retained).toEqual(baseline.retained);
      expect(semanticDocumentHash(store.document)).toBe(contentHash); expect(store.dirty).toBe(false);
      expect(store.revision).toBe(revision); expect(store.ui.selectedIds).toEqual(ids);
      expect(store.document.appState.isBindingEnabled).toBe(true);
    }
    expect(await store.execute("undo")).toMatchObject({ changed: false });
    expect(await store.execute("redo")).toMatchObject({ changed: true });
    expect(store.document.elements.find(element => element.id === "redo")?.isDeleted).toBe(false);
  } finally { store.dispose(); }
});

test("idle failure restores binding and UI state; text and linear hover retain a full rollback graph", async () => {
  const store = fixture();
  try {
    await store.execute("select", { ids: ["node"] }, owner);
    const before = structuredClone(store.document), ui = structuredClone(store.ui), revision = store.revision;
    const validate = spyOn(protocol, "assertElementMetadata").mockImplementationOnce(() => { throw new Error("Hover validation failed"); });
    try {
      await assert.rejects(store.execute("ui.pointer", { phase: "move", x: 70, y: 80, ctrl: true }, owner), /Hover validation failed/);
    } finally { validate.mockRestore(); }
    expect(store.document).toEqual(before); expect(store.ui).toEqual(ui); expect(store.revision).toBe(revision);
    for (const { tool, ids } of [{ tool: "text", ids: [] }, { tool: "selection", ids: ["arrow"] }]) {
      await store.execute("set_tool", { tool }, owner);
      await store.execute("select", { ids }, owner);
      Reflect.set(store.document.elements[0]!, "index", null);
      const document = structuredClone(store.document), ui = structuredClone(store.ui), revision = store.revision;
      const replace = Scene.prototype.replaceAllElements;
      let repaired = false;
      const failure = spyOn(Scene.prototype, "replaceAllElements").mockImplementation(function (this: Scene, ...args) {
        replace.apply(this, args);
        repaired = store.document.elements[0]!.index !== null;
        throw new Error("Source hover failed after index repair");
      });
      try {
        await assert.rejects(store.execute("ui.pointer", { phase: "move", x: 90, y: 60 }, owner), /Source hover failed after index repair/);
      } finally { failure.mockRestore(); }
      expect(repaired).toBe(true);
      expect(store.document).toEqual(document); expect(store.ui).toEqual(ui); expect(store.revision).toBe(revision);
      expect(store.dirty).toBe(false);
    }
  } finally { store.dispose(); }
});

test("navigation uses one content hash and corrects conservative gesture dirty state without releasing its owner", async () => {
  for (const [method, params] of [
    ["ui.scroll", { deltaX: 10, deltaY: 15 }],
    ["set_viewport", { scrollX: 22, scrollY: 33, zoom: 2, theme: "dark" }],
  ] as const) {
    const store = fixture();
    try {
      const baselineHash = semanticDocumentHash(store.document);
      await store.execute("select", { ids: ["node"] }, owner);
      await store.execute("ui.pointer", { phase: "down", x: 30, y: 40 }, owner);
      await store.execute("ui.pointer", { phase: "move", x: 70, y: 80 }, owner);
      await store.execute("ui.pointer", { phase: "move", x: 30, y: 40 }, owner);
      expect(semanticDocumentHash(store.document)).toBe(baselineHash); expect(store.dirty).toBe(true);
      const hashes = spyOn(SemanticDocumentHash.prototype, "hash");
      try {
        await store.execute(method, params, foreign);
        expect(hashes).toHaveBeenCalledTimes(1);
      } finally { hashes.mockRestore(); }
      expect(store.dirty).toBe(false); expect(store.hasPendingGesture).toBe(true);
      await assert.rejects(store.execute("ui.pointer", { phase: "up", x: 30, y: 40 }, foreign), { code: "BUSY" });
      await store.execute("ui.pointer", { phase: "move", x: 90, y: 100 }, owner);
      await store.execute(method, params, foreign);
      expect(store.dirty).toBe(true);
      await store.execute("cancel_gesture", {}, owner);
      expect(semanticDocumentHash(store.document)).toBe(baselineHash); expect(store.dirty).toBe(false);
      await store.execute("set_viewport", { gridSize: 40 }, foreign);
      expect(store.dirty).toBe(true); expect(semanticDocumentHash(store.document)).not.toBe(baselineHash);
      expect(await store.execute("undo")).toMatchObject({ changed: false });
    } finally { store.dispose(); }
  }
});
