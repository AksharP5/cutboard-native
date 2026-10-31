import { expect, test } from "bun:test";
import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { semanticDocumentHash } from "../engine/history";

for (const kind of ["se", "rotation"] as const) {
  test(`sparse ${kind} transforms retain bound labels, untouched elements and canceled redo`, async () => {
    const store = new DocumentStore(parseDocument({ type: "excalidraw", elements: [
      { id: "a", type: "rectangle", x: 100, y: 100, width: 100, height: 80 },
      { id: "locked", type: "rectangle", x: 250, y: 300, width: 100, height: 80, locked: true, customData: { retained: true } },
      { id: "deleted", type: "rectangle", x: 0, y: 0, width: 50, height: 50, isDeleted: true },
      { id: "b", type: "rectangle", x: 400, y: 100, width: 100, height: 80 },
    ] }));
    try {
      await store.execute("add_text", { containerId: "a", text: "Label" });
      await store.execute("select", { ids: ["b", "a"] });
      const before = semanticDocumentHash(store.document);
      const untouched = structuredClone(store.document.elements.filter(element => element.id === "locked" || element.id === "deleted"));
      const order = store.document.elements.map(element => element.id);
      const handle = (await store.snapshot()).ui?.handles.find(handle => handle.kind === kind);
      if (!handle) throw new Error(`Missing ${kind} handle`);
      const x = handle.x + handle.width / 2, y = handle.y + handle.height / 2;
      const destination = { x: x + 200, y: y + 40 };
      await store.execute("ui.pointer", { phase: "down", x, y });
      await store.execute("ui.pointer", { phase: "move", ...destination });
      await store.execute("ui.pointer", { phase: "up", ...destination });
      expect(store.document.elements.map(element => element.id)).toEqual(order);
      expect(store.document.elements.filter(element => element.id === "locked" || element.id === "deleted")).toEqual(untouched);
      const shapes = store.document.elements.filter(element => element.id === "a" || element.id === "b");
      if (kind === "se") {
        expect(shapes.map(element => [element.x, element.y, element.width, element.height])).toEqual([[100, 100, 150, 120], [550, 100, 150, 120]]);
      } else {
        expect(shapes[0]!.angle).toBeGreaterThan(0);
        expect(shapes[1]!.angle).toBe(shapes[0]!.angle);
        expect(shapes.map(element => [element.width, element.height])).toEqual([[100, 80], [100, 80]]);
      }
      expect(store.document.elements.find(element => element.type === "text" && element.containerId === "a")).toMatchObject({ angle: shapes[0]!.angle, originalText: "Label" });
      const transformed = semanticDocumentHash(store.document);
      expect(transformed).not.toBe(before);
      await store.execute("undo");
      expect(semanticDocumentHash(store.document)).toBe(before);
      await store.execute("ui.pointer", { phase: "down", x, y });
      await store.execute("ui.pointer", { phase: "move", ...destination });
      await store.execute("cancel_gesture");
      expect(semanticDocumentHash(store.document)).toBe(before);
      await store.execute("redo");
      expect(semanticDocumentHash(store.document)).toBe(transformed);
    } finally { store.dispose(); }
  });
}
