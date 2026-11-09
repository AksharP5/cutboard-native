import { expect, test } from "bun:test";
import { DocumentStore } from "../engine/document";
import { semanticDocumentHash } from "../engine/history";

test("Alt arrows navigate the visually adjacent flowchart sibling without changing content or redo", async () => {
  const store = new DocumentStore();
  try {
    await store.execute("create_elements", { elements: [
      { id: "parent", type: "rectangle", x: 0, y: 0, width: 200, height: 100 },
    ] });
    for (let index = 0; index < 2; index++) await store.execute("ui.key", { key: "ArrowRight", ctrl: true });
    await store.execute("ui.key", { key: "Control", phase: "up" });
    const [upper, lower] = store.document.elements.filter(element => element.type === "rectangle" && element.id !== "parent").toSorted((a, b) => a.y - b.y);
    if (!upper || !lower) throw new Error("Expected two source-created siblings");
    await store.execute("create_elements", { elements: [
      { id: "redo", type: "rectangle", x: 1000, y: 0, width: 100, height: 80 },
    ] });
    const redone = semanticDocumentHash(store.document);
    await store.execute("undo");
    await store.execute("select", { ids: [upper.id] });
    const before = semanticDocumentHash(store.document), elements = structuredClone(store.document.elements), dirty = store.dirty;
    const history = await store.snapshot();
    expect(history.canRedo).toBe(true);
    await store.execute("ui.key", { key: "ArrowDown", alt: true });
    expect(store.ui.selectedIds).toEqual([lower.id]);
    await store.execute("ui.key", { key: "ArrowUp", alt: true });
    expect(store.ui.selectedIds).toEqual([upper.id]);
    await store.execute("ui.key", { key: "ArrowRight", alt: true });
    expect(store.ui.selectedIds).toEqual([upper.id]);
    await store.execute("ui.key", { key: "Alt", phase: "up" });
    expect(store.document.elements).toEqual(elements);
    expect(semanticDocumentHash(store.document)).toBe(before);
    expect(store.dirty).toBe(dirty);
    const navigated = await store.snapshot();
    expect([navigated.canUndo, navigated.canRedo]).toEqual([history.canUndo, history.canRedo]);
    await store.execute("redo");
    expect(semanticDocumentHash(store.document)).toBe(redone);
  } finally { store.dispose(); }
});

test("flowchart growth centers pending children on the parent and commits one undo step", async () => {
  for (const positions of [[0], [-100, 100], [-200, 0, 200]]) {
    const store = new DocumentStore();
    try {
      await store.execute("create_elements", { elements: [
        { id: "parent", type: "rectangle", x: 0, y: 0, width: 200, height: 100, roughness: 0, seed: 1 },
      ] });
      await store.execute("select", { ids: ["parent"] });
      const before = semanticDocumentHash(store.document);
      for (const _position of positions) await store.execute("ui.key", { key: "ArrowRight", ctrl: true });
      await store.execute("ui.key", { key: "Control", phase: "up" });
      const children = store.document.elements.filter(element => element.type === "rectangle" && element.id !== "parent" && !element.isDeleted);
      expect(children.map(({ x, y, width, height }) => ({ x, y, width, height }))).toEqual(
        positions.map(y => ({ x: 300, y, width: 200, height: 100 })),
      );
      const after = semanticDocumentHash(store.document);
      await store.execute("undo"); expect(semanticDocumentHash(store.document)).toBe(before);
      await store.execute("redo"); expect(semanticDocumentHash(store.document)).toBe(after);
    } finally { store.dispose(); }
  }
});

test("flowchart children keep source clearance from a connected sibling beside the next creation band", async () => {
  const store = new DocumentStore();
  try {
    await store.execute("create_elements", { elements: [
      { id: "parent", type: "rectangle", x: 0, y: 0, width: 200, height: 100 },
    ] });
    await store.execute("select", { ids: ["parent"] });
    for (let index = 0; index < 2; index++) await store.execute("ui.key", { key: "ArrowRight", ctrl: true });
    await store.execute("ui.key", { key: "Control", phase: "up" });
    await store.execute("select", { ids: ["parent"] });
    const before = semanticDocumentHash(store.document);
    for (let index = 0; index < 2; index++) await store.execute("ui.key", { key: "ArrowDown", ctrl: true });
    await store.execute("ui.key", { key: "Control", phase: "up" });
    expect(store.document.elements.filter(element => element.type === "rectangle" && element.y === 200).map(({ x, y }) => ({ x, y }))).toEqual([
      { x: -300, y: 200 }, { x: 0, y: 200 },
    ]);
    const after = semanticDocumentHash(store.document);
    await store.execute("undo"); expect(semanticDocumentHash(store.document)).toBe(before);
    await store.execute("redo"); expect(semanticDocumentHash(store.document)).toBe(after);
  } finally { store.dispose(); }
});
