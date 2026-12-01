import { expect, test } from "bun:test";
import { layoutClipboardText } from "../engine/clipboard";
import { DocumentStore } from "../engine/document";
import { getDefaultAppState, type AppState, type ExcalidrawElement } from "../engine/upstream";

const live = (store: DocumentStore) => store.document.elements.filter(element => !element.isDeleted);
const textContent = (elements: readonly ExcalidrawElement[]) => elements.map(element => {
  if (element.type !== "text") throw new Error("Expected pasted text");
  return { x: element.x, y: element.y, width: element.width, height: element.height, text: element.text, originalText: element.originalText, autoResize: element.autoResize, fontSize: element.fontSize, fontFamily: element.fontFamily, strokeColor: element.strokeColor, frameId: element.frameId };
});

test("regular and plain multiline paste each preserve the original lines in one text element", async () => {
  const text = "First\nSecond\n\nThird\n\n\nFourth";
  for (const plain of [false, true]) {
    const store = new DocumentStore();
    await store.execute("set_viewport", { width: 800, height: 600, zoom: 2, scrollX: -75, scrollY: -30 });
    const result = await store.execute("paste", { text, plain, x: 220, y: 180 }) as { ids: string[] };
    const expected = layoutClipboardText({ text, plain, point: { x: 220, y: 180 }, appState: { ...getDefaultAppState(), width: 800, height: 600, offsetLeft: 0, offsetTop: 0, zoom: { value: 2 as AppState["zoom"]["value"] }, scrollX: -75, scrollY: -30 }, elements: [], viewport: { getSideInsets: () => ({ left: 0, right: 0 }), getSideUIRect: () => null }, frameAt: () => null });
    expect(live(store)).toHaveLength(1);
    expect(live(store)[0]).toMatchObject({ originalText: text });
    expect(textContent(live(store))).toEqual(textContent(expected.elements));
    expect(result.ids).toEqual(live(store).map(element => element.id));
    expect(store.ui.selectedIds).toEqual(result.ids);
    expect(store.ui.tool).toBe("selection");
    await store.execute("undo"); expect(live(store)).toEqual([]); expect(store.dirty).toBe(false);
    expect(await store.execute("undo")).toMatchObject({ changed: false });
    await store.execute("redo"); expect(textContent(live(store))).toEqual(textContent(expected.elements));
  }
});

test("pasted text in an atomic batch uses the preceding style and is selected independently", async () => {
  const store = new DocumentStore();
  await store.execute("batch", { commands: [
    { method: "create_elements", params: { elements: [{ id: "existing", type: "rectangle", x: 0, y: 0, width: 80, height: 60 }] } },
    { method: "set_style", params: { ids: [], style: { fontSize: 36, fontFamily: 2, strokeColor: "#ff0000" } } },
    { method: "paste", params: { text: "First\nSecond", x: 350, y: 250 } },
  ] });
  const texts = live(store).filter(element => element.type === "text");
  expect(texts).toHaveLength(1);
  expect(texts[0]).toMatchObject({ originalText: "First\nSecond", fontSize: 36, fontFamily: 2, strokeColor: "#ff0000" });
  expect(store.ui.selectedIds).toEqual(texts.map(element => element.id));
  await store.execute("undo"); expect(live(store)).toEqual([]); expect(store.dirty).toBe(false);
});

test("long text is wrapped and moved into the scrolled viewport with final frame membership", async () => {
  const store = new DocumentStore();
  await store.execute("set_viewport", { width: 360, height: 240, zoom: 2, scrollX: -10, scrollY: -20 });
  await store.execute("create_elements", { elements: [{ id: "frame", type: "frame", x: 0, y: 0, width: 300, height: 300, children: [] }] });
  await store.execute("paste", { text: "one two three four five six seven eight nine ten eleven twelve thirteen fourteen", x: 1000, y: 800 });
  const text = live(store).find(element => element.type === "text");
  if (text?.type !== "text") throw new Error("Missing pasted text");
  expect(text.autoResize).toBe(false); expect(text.text).toContain("\n"); expect(text.frameId).toBe("frame");
  expect((text.x + store.ui.scrollX) * store.ui.zoom).toBeGreaterThanOrEqual(19.99);
  expect((text.y + store.ui.scrollY) * store.ui.zoom).toBeGreaterThanOrEqual(19.99);
  expect((text.x + text.width + store.ui.scrollX) * store.ui.zoom).toBeLessThanOrEqual(340.01);
  const frame = live(store).find(element => element.id === "frame")!;
  expect(store.document.elements.indexOf(text)).toBeLessThan(store.document.elements.indexOf(frame));
  await store.execute("undo"); expect(live(store).map(element => element.id)).toEqual(["frame"]);
});
