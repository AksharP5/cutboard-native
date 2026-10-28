import { expect, test } from "bun:test";
import { DocumentStore } from "../engine/document";

async function fixture() {
  const store = new DocumentStore();
  await store.execute("create_elements", { elements: [
    { id: "left", type: "rectangle", x: 0, y: 0, width: 120, height: 80, label: { text: "Bound label" } },
    { id: "right", type: "ellipse", x: 200, y: 0, width: 120, height: 80 },
    { id: "deleted", type: "rectangle", x: 400, y: 0, width: 120, height: 80 },
  ] });
  await store.execute("delete_elements", { ids: ["deleted"] });
  return store;
}

test("selection preserves requested IDs and returns live elements and bound labels in scene order", async () => {
  const store = await fixture();
  try {
    const label = store.document.elements.find(element => element.type === "text")!;
    const ids = ["right", "left", "right"];
    expect(await store.execute("select", { ids })).toMatchObject({ ids });
    expect(await store.execute("get_selection")).toEqual({
      ids, elements: store.document.elements.filter(element => ["left", label.id, "right"].includes(element.id)),
    });
    await store.execute("select", { ids: [label.id] });
    expect(await store.execute("get_selection")).toEqual({ ids: [label.id], elements: [label] });
    await store.execute("select", { ids: [] });
    expect(await store.execute("get_selection")).toEqual({ ids: [], elements: [] });
  } finally { store.dispose(); }
});

test("selection reports the first requested missing or deleted ID without changing state", async () => {
  const store = await fixture();
  try {
    await store.execute("select", { ids: ["right"] });
    const document = structuredClone(store.document), ui = structuredClone(store.ui), revision = store.revision;
    for (const ids of [["left", "missing", "deleted", "missing"], ["right", "deleted", "missing"]]) {
      await expect(store.execute("select", { ids })).rejects.toThrow(`Unknown element: ${ids[1]}`);
      expect(store.document).toEqual(document);
      expect(store.ui).toEqual(ui);
      expect(store.revision).toBe(revision);
    }
    await store.execute("undo");
    expect(store.document.elements.find(element => element.id === "deleted")!.isDeleted).toBe(false);
  } finally { store.dispose(); }
});
