import { expect, test } from "bun:test";
import { rejects } from "node:assert/strict";
import { DocumentStore } from "../engine/document";
import type { ExcalidrawElement } from "../engine/upstream";

const content = (elements: readonly ExcalidrawElement[]) => elements.map(({ version, versionNonce, updated, index, ...element }) => element);

test("canvas style shortcuts use source actions without copying elements and paste is one undo", async () => {
  const seed = new DocumentStore();
  await seed.execute("create_elements", { elements: [
    { id: "source", type: "rectangle", x: 20, y: 30, width: 100, height: 80, strokeColor: "#e03131", backgroundColor: "#ffc9c9", strokeWidth: 4, strokeStyle: "dashed", roughness: 2, opacity: 70 },
    { id: "target", type: "rectangle", x: 300, y: 100, width: 100, height: 80, strokeColor: "#1971c2", backgroundColor: "transparent", strokeWidth: 1, strokeStyle: "solid", roughness: 0, opacity: 100 },
  ] });
  const document = structuredClone(seed.document);
  seed.dispose();
  const source = new DocumentStore(structuredClone(document)), keyboard = new DocumentStore(structuredClone(document));
  try {
    await source.execute("select", { ids: ["source"] });
    await source.execute("run_action", { name: "copyStyles" });
    await source.execute("select", { ids: ["target"] });
    await source.execute("run_action", { name: "pasteStyles" });
    const expected = content(source.document.elements);
    for (const shift of [false, true]) {
      await keyboard.execute("select", { ids: ["source"] });
      await keyboard.execute("canvas_input", { event: { type: "key", key: "c", ctrl: true, alt: true, shift } });
      expect(content(keyboard.document.elements)).toEqual(content(document.elements));
      await keyboard.execute("select", { ids: ["target"] });
      await keyboard.execute("canvas_input", { event: { type: "key", key: "v", ctrl: true, alt: true, shift } });
      expect(content(keyboard.document.elements)).toEqual(expected);
      expect(keyboard.ui.selectedIds).toEqual(["target"]);
      await keyboard.execute("undo");
      expect(content(keyboard.document.elements)).toEqual(content(document.elements));
      expect((await keyboard.snapshot()).canUndo).toBe(false);
    }
    await keyboard.execute("redo");
    expect(content(keyboard.document.elements)).toEqual(expected);
    await keyboard.execute("select", { ids: ["source"] });
    await keyboard.execute("ui.key", { key: "c", ctrl: true });
    await keyboard.execute("ui.key", { key: "v", ctrl: true });
    expect(keyboard.document.elements.filter(element => !element.isDeleted)).toHaveLength(3);
  } finally {
    source.dispose();
    keyboard.dispose();
  }
});

test("style shortcuts preserve owned freehand drafts, continued samples, cancellation and one-stroke undo", async () => {
  const owner = { clientId: "native" }, foreign = { clientId: "agent" };
  for (const key of ["c", "v"]) {
    for (const cancel of [false, true]) {
      const store = new DocumentStore();
      try {
        await store.execute("create_elements", { elements: [{ id: "source", type: "rectangle", x: 200, y: 200, width: 80, height: 60, strokeColor: "#e03131" }] });
        await store.execute("run_action", { name: "copyStyles" }, owner);
        const before = content(store.document.elements);
        await store.execute("set_tool", { tool: "freedraw" }, owner);
        await store.execute("canvas_input", { event: { type: "pointer", phase: "down", x: 10, y: 10 } }, owner);
        await store.execute("ui.pointer_moves", { moves: [{ x: 30, y: 40, pressure: .5 }] }, owner);
        await rejects(store.execute("run_action", { name: key === "c" ? "copyStyles" : "pasteStyles" }, foreign), { code: "BUSY" });
        for (const shift of [false, true]) {
          const draft = structuredClone(store.document), revision = store.revision;
          await rejects(store.execute("canvas_input", { event: { type: "key", key, ctrl: true, alt: true, shift } }, foreign), { code: "BUSY" });
          expect(store.document).toEqual(draft);
          expect(store.revision).toBe(revision);
          await store.execute("canvas_input", { event: { type: "key", key, ctrl: true, alt: true, shift } }, owner);
          expect(store.hasPendingGesture).toBe(true);
        }
        await store.execute("ui.pointer_moves", { moves: [{ x: 50, y: 60, pressure: .8 }] }, owner);
        const stroke = store.document.elements.find(element => element.type === "freedraw");
        expect(stroke?.points.map(([x, y]) => [x, y])).toEqual([[0, 0], [20, 30], [40, 50]]);
        if (cancel) {
          await store.execute("cancel_gesture", {}, owner);
          expect(content(store.document.elements)).toEqual(before);
          await store.execute("undo");
          expect(store.document.elements.filter(element => !element.isDeleted)).toHaveLength(0);
        } else {
          await store.execute("canvas_input", { event: { type: "pointer", phase: "up", x: 50, y: 60 } }, owner);
          expect(store.hasPendingGesture).toBe(false);
          await store.execute("undo");
          expect(content(store.document.elements.filter(element => !element.isDeleted))).toEqual(before);
          await store.execute("redo");
          const restored = store.document.elements.find(element => element.type === "freedraw" && element.id === stroke?.id);
          expect(restored?.type === "freedraw" ? restored.points : undefined).toEqual(stroke?.points);
        }
      } finally { store.dispose(); }
    }
  }
});
