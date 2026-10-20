import { expect, test } from "bun:test";
import { DocumentStore } from "../engine/document";
import { getCommonBounds, newTextElement, renderEnvironment } from "../engine/upstream";

const table = "Month\tRevenue\tCosts\nJan\t12\t8\nFeb\t18\t9\nMar\t24\t10";
const live = (store: DocumentStore) => store.document.elements.filter(element => !element.isDeleted);

test("spreadsheet paste opens source choices without changing content or undo; previews and close are read-only", async () => {
  const store = new DocumentStore();
  const before = structuredClone(store.document);
  const result = await store.execute("paste", { text: table, x: 100, y: 100 }) as { dialogId: string };
  expect(store.document).toEqual(before); expect(store.dirty).toBe(false); expect((await store.snapshot()).canUndo).toBe(false);
  expect(store.ui.chartDialog?.chartTypes.map(choice => choice.type)).toEqual(["bar", "line", "radar"]);
  const ui = structuredClone(store.ui), revision = store.revision;
  for (const type of ["bar", "line", "radar", "plaintext"]) {
    const preview = await store.execute("chart_preview", { type, dialogId: result.dialogId }) as { svg: string; colorSeed: number };
    expect(preview.svg).toContain("<svg"); expect(preview.colorSeed).toBe(ui.chartDialog!.colorSeed);
    expect(store.document).toEqual(before); expect(store.ui).toEqual(ui); expect(store.revision).toBe(revision);
  }
  await store.execute("chart_close", { dialogId: result.dialogId });
  expect(store.ui.chartDialog).toBeUndefined(); expect(store.document).toEqual(before); expect(store.dirty).toBe(false);
  expect((await store.snapshot()).canUndo).toBe(false);
});

test("each source chart and plain text insert at the viewport center as one undoable edit", async () => {
  for (const type of ["bar", "line", "radar", "plaintext"]) {
    const store = new DocumentStore();
    await store.execute("set_viewport", { width: 1000, height: 700, zoom: 2, scrollX: -100, scrollY: 40 });
    await store.execute("paste", { text: table, x: 900, y: 900 });
    const result = await store.execute("chart_insert", { type, colorSeed: 0.25, dialogId: store.ui.chartDialog!.id }) as { ids: string[] };
    const elements = live(store), bounds = getCommonBounds(elements);
    expect(elements.length).toBeGreaterThan(0); expect(result.ids.length).toBeGreaterThan(0);
    expect((bounds[0] + bounds[2]) / 2).toBeCloseTo(350, 6); expect((bounds[1] + bounds[3]) / 2).toBeCloseTo(135, 6);
    expect(store.ui.chartDialog).toBeUndefined(); expect(store.ui.selectedIds).toEqual(result.ids);
    if (type === "plaintext") expect(elements[0]).toMatchObject({ type: "text", originalText: newTextElement({ text: table, x: 0, y: 0, renderEnvironment: renderEnvironment() }).originalText });
    await store.execute("undo"); expect(live(store)).toEqual([]); expect(store.dirty).toBe(false);
    expect((await store.snapshot()).canUndo).toBe(false);
    await store.execute("redo"); expect(live(store)).toHaveLength(elements.length);
  }
});

test("stale dialog responses reject without replacing the new table, and a failed chart batch preserves redo", async () => {
  const store = new DocumentStore();
  await store.execute("create_elements", { elements: [{ id: "existing", type: "rectangle", x: 0, y: 0, width: 80, height: 60 }] });
  await store.execute("undo");
  await store.execute("paste", { text: table }); const stale = store.ui.chartDialog!.id;
  await store.execute("paste", { text: "A\t3\nB\t7" }); const current = store.ui.chartDialog!.id;
  const before = { document: structuredClone(store.document), ui: structuredClone(store.ui), revision: store.revision };
  for (const method of ["chart_preview", "chart_insert", "chart_close"]) {
    await expect(store.execute(method, { type: "bar", dialogId: stale })).rejects.toMatchObject({ code: "CHART_DIALOG_CONFLICT" });
    expect({ document: store.document, ui: store.ui, revision: store.revision }).toEqual(before);
  }
  await expect(store.execute("batch", { commands: [
    { method: "chart_insert", params: { type: "bar", dialogId: current } },
    { method: "update_elements", params: { updates: [{ id: "missing", fields: { x: 20 } }] } },
  ] })).rejects.toMatchObject({ code: "NOT_FOUND" });
  expect({ document: store.document, ui: store.ui, revision: store.revision }).toEqual(before);
  expect((await store.snapshot()).canRedo).toBe(true);
  await store.execute("redo"); expect(live(store).map(element => element.id)).toEqual(["existing"]);
});

test("plain paste bypasses the chart dialog and invalid numeric data never creates nonfinite elements", async () => {
  const store = new DocumentStore();
  await store.execute("paste", { text: table, plain: true });
  expect(store.ui.chartDialog).toBeUndefined(); expect(live(store)).toHaveLength(1);
  await store.execute("paste", { text: "A\t.\nB\t2" });
  expect(store.ui.chartDialog).toBeUndefined();
  expect(live(store).every(element => [element.x, element.y, element.width, element.height].every(Number.isFinite))).toBe(true);
});
