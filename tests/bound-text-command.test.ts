import { expect, test } from "bun:test";
import { DocumentStore } from "../engine/document";
import { semanticDocumentHash } from "../engine/history";

test("add_text rejects unsupported and occupied containers atomically, preserving redo", async () => {
  const store = new DocumentStore();
  try {
    await store.execute("create_elements", { elements: [
      { id: "occupied", type: "rectangle", x: 0, y: 0, width: 180, height: 100, label: { text: "Keep this label" } },
      { id: "frame", type: "frame", x: 400, y: 0, width: 100, height: 100 },
      { id: "magicframe", type: "magicframe", x: 600, y: 0, width: 100, height: 100 },
      { id: "line", type: "line", x: 800, y: 0, points: [[0, 0], [100, 100]] },
      { id: "text", type: "text", x: 1000, y: 0, text: "Standalone" },
      { id: "freedraw", type: "freedraw", x: 1200, y: 0, points: [[0, 0], [100, 100]] },
    ] });
    await store.execute("update_elements", { updates: [{ id: "text", fields: { x: 1100 } }] });
    await store.execute("undo");
    const before = { document: structuredClone(store.document), ui: structuredClone(store.ui), revision: store.revision, dirty: store.dirty };
    for (const containerId of ["frame", "magicframe", "line", "text", "freedraw", "occupied", "missing"]) {
      const message = containerId === "occupied" ? "already has a label" : containerId === "missing" ? "Unknown element" : "cannot contain bound text";
      await expect(store.execute("add_text", { containerId, text: "Must not appear" })).rejects.toThrow(message);
      expect({ document: store.document, ui: store.ui, revision: store.revision, dirty: store.dirty }).toEqual(before);
    }
    await expect(store.execute("add_text", { text: "Must not bypass binding", style: { containerId: "occupied" } })).rejects.toThrow("Use the containerId parameter");
    expect({ document: store.document, ui: store.ui, revision: store.revision, dirty: store.dirty }).toEqual(before);
    await expect(store.execute("batch", { commands: [
      { method: "update_elements", params: { updates: [{ id: "text", fields: { x: 1300 } }] } },
      { method: "add_text", params: { containerId: "occupied", text: "Must not replace" } },
    ] })).rejects.toThrow("already has a label");
    expect({ document: store.document, ui: store.ui, revision: store.revision, dirty: store.dirty }).toEqual(before);
    await store.execute("redo");
    expect(store.document.elements.find(element => element.id === "text")!.x).toBe(1100);
  } finally { store.dispose(); }
});

test("a framed label retains membership and can be replaced after its deletion", async () => {
  const store = new DocumentStore();
  try {
    await store.execute("create_elements", { elements: [
      { id: "frame", type: "frame", x: 0, y: 0, width: 300, height: 300 },
      { id: "target", type: "rectangle", x: 40, y: 40, width: 180, height: 100, frameId: "frame", customData: { keep: true } },
    ] });
    const first = await store.execute("add_text", { containerId: "target", text: "First" }) as { ids: string[] };
    expect(store.document.elements.find(element => element.id === first.ids[0])).toMatchObject({ containerId: "target", frameId: "frame" });
    await store.execute("delete_elements", { ids: first.ids });
    const before = semanticDocumentHash(store.document);
    const second = await store.execute("add_text", { containerId: "target", text: "Replacement" }) as { ids: string[] };
    expect(store.document.elements.find(element => element.id === second.ids[0])).toMatchObject({ containerId: "target", frameId: "frame" });
    expect(store.document.elements.find(element => element.id === "target")).toMatchObject({
      frameId: "frame", customData: { keep: true }, boundElements: [{ type: "text", id: second.ids[0] }],
    });
    await store.execute("undo"); expect(semanticDocumentHash(store.document)).toBe(before);
  } finally { store.dispose(); }
});

test("bound text follows source rotation, sticky ink, stacking, selection and one-step history", async () => {
  for (const type of ["rectangle", "diamond", "ellipse", "stickynote", "arrow"] as const) {
    const store = new DocumentStore();
    try {
      await store.execute("create_elements", { elements: [
        { id: "target", type, x: 20, y: 30, width: 180, height: 120, angle: 0.4, strokeColor: "#333333",
          ...(type === "arrow" ? { points: [[0, 0], [180, 120]] } : {}), locked: type === "rectangle" },
        { id: "overlay", type: "ellipse", x: 500, y: 0, width: 100, height: 100 },
      ] });
      const before = semanticDocumentHash(store.document), overlay = structuredClone(store.document.elements.find(element => element.id === "overlay"));
      const result = await store.execute("add_text", { containerId: "target", text: "Label", style: { strokeColor: "#d62828", autoResize: false } }) as { ids: string[] };
      const container = store.document.elements.find(element => element.id === "target")!;
      const text = store.document.elements.find(element => element.id === result.ids[0]);
      expect(text).toMatchObject({ type: "text", containerId: "target", textAlign: "center", verticalAlign: "middle", autoResize: true,
        angle: type === "arrow" ? 0 : container.angle, labelPosition: type === "arrow" ? 0.5 : null });
      expect(container.boundElements).toContainEqual({ id: text!.id, type: "text" });
      expect(store.document.elements.indexOf(text!)).toBe(store.document.elements.indexOf(container) + 1);
      expect(store.document.elements.find(element => element.id === "overlay")).toEqual(overlay);
      expect(store.ui.selectedIds).toEqual(["target"]);
      if (type === "stickynote") expect(container.strokeColor).toBe("#d62828");
      const after = semanticDocumentHash(store.document);
      await store.execute("undo"); expect(semanticDocumentHash(store.document)).toBe(before);
      await store.execute("redo"); expect(semanticDocumentHash(store.document)).toBe(after);
    } finally { store.dispose(); }
  }
});
