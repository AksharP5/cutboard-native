import { expect, test } from "bun:test";
import { DocumentStore } from "../engine/document";
import { semanticDocumentHash } from "../engine/history";

const methods = ["group", "lock", "unlock", "ungroup"] as const;
async function fixture() {
  const store = new DocumentStore();
  await store.execute("create_elements", { elements: [
    { id: "left", type: "rectangle", x: 0, y: 0, width: 120, height: 80, groupIds: ["inner", "outer"], label: { text: "Bound label" } },
    { id: "right", type: "rectangle", x: 300, y: 0, width: 120, height: 80, groupIds: ["outer"] },
    { id: "arrow", type: "arrow", x: 120, y: 40, points: [[0, 0], [180, 0]], start: { id: "left" }, end: { id: "right" }, label: { text: "Connector" } },
    { id: "outside", type: "ellipse", x: 600, y: 0, width: 120, height: 80, customData: { retained: [1, 2] } },
  ] });
  return store;
}

test("bulk grouping and locking preserve bound labels, nested groups and one-step history", async () => {
  const store = await fixture();
  try {
    const label = store.document.elements.find(element => element.type === "text" && element.containerId === "left")!;
    const targetIds = new Set(["left", "right", label.id]);
    const originalGroups = new Map(store.document.elements.map(element => [element.id, [...element.groupIds]]));
    const unaffected = structuredClone(store.document.elements.filter(element => !targetIds.has(element.id)));
    const order = store.document.elements.map(element => element.id);
    const original = semanticDocumentHash(store.document);
    for (const method of methods) {
      const before = semanticDocumentHash(store.document), revision = store.revision;
      const reply = await store.execute(method, { ids: ["right", "left", "right"] });
      expect(store.revision).toBe(revision + 1);
      expect(store.document.elements.map(element => element.id)).toEqual(order);
      expect(store.document.elements.filter(element => !targetIds.has(element.id))).toEqual(unaffected);
      const groupId = store.document.elements.find(element => element.id === "left")!.groupIds.at(-1);
      if (groupId === undefined) throw new Error("The nested group was lost");
      if (method === "group") expect(reply).toMatchObject({ groupId });
      for (const element of store.document.elements.filter(element => targetIds.has(element.id))) {
        if (method === "group") expect(element.groupIds).toEqual([...originalGroups.get(element.id)!, groupId]);
        if (method === "ungroup") expect(element.groupIds).toEqual(originalGroups.get(element.id)!);
        if (method === "lock" || method === "unlock") expect(element.locked).toBe(method === "lock");
      }
      const after = semanticDocumentHash(store.document);
      await store.execute("undo"); expect(semanticDocumentHash(store.document)).toBe(before);
      await store.execute("redo"); expect(semanticDocumentHash(store.document)).toBe(after);
    }
    expect(semanticDocumentHash(store.document)).toBe(original);
  } finally { store.dispose(); }
});

test("bulk edit selection errors and failed batches preserve the complete document and history", async () => {
  const store = await fixture();
  try {
    await store.execute("delete_elements", { ids: ["outside"] });
    const original = structuredClone(store.document), revision = store.revision;
    for (const method of methods) {
      await store.execute(method, { ids: [] });
      expect(store.document).toEqual(original);
      expect(store.revision).toBe(revision);
      for (const id of ["missing", "outside"]) {
        await expect(store.execute(method, { ids: ["left", id] })).rejects.toThrow(`Unknown element: ${id}`);
        expect(store.document).toEqual(original);
        expect(store.revision).toBe(revision);
      }
      await expect(store.execute("batch", { commands: [
        { method, params: { ids: ["left", "right"] } },
        { method: "update_elements", params: { updates: [{ id: "missing", fields: { x: 50 } }] } },
      ] })).rejects.toThrow("Unknown element: missing");
      expect(store.document).toEqual(original);
      expect(store.revision).toBe(revision);
    }
    await store.execute("undo");
    expect(store.document.elements.find(element => element.id === "outside")!.isDeleted).toBe(false);
  } finally { store.dispose(); }
});
