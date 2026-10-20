import { expect, test } from "bun:test";
import { DEFAULT_STICKY_NOTE_SIZE } from "@excalidraw/common";
import { DocumentStore } from "../engine/document";
import { Scene, dragNewElement, getDefaultAppState, getStickyNoteMinSize, isInvisiblySmallElement, newElement, renderEnvironment, type ExcalidrawElement } from "../engine/upstream";

const shapes = ["rectangle", "diamond", "ellipse", "frame", "magicframe"] as const;
type DrawingTool = typeof shapes[number] | "stickynote";
type Drag = { x: number; y: number; shift?: boolean; alt?: boolean };
const origin = { x: 100, y: 100 };
const geometry = (element: ExcalidrawElement) => ({ x: element.x, y: element.y, width: element.width, height: element.height });
const live = (store: DocumentStore) => store.document.elements.filter(element => !element.isDeleted);

function sourceGeometry(element: ExcalidrawElement, tool: DrawingTool, point: Drag) {
  const scene = new Scene([structuredClone(element)], { skipValidation: true });
  const draft = scene.getNonDeletedElement(element.id);
  if (!draft) throw new Error("Missing source draft");
  dragNewElement({
    newElement: draft, elementType: tool, originX: origin.x, originY: origin.y,
    x: point.x, y: point.y, width: Math.abs(point.x - origin.x), height: Math.abs(point.y - origin.y),
    shouldMaintainAspectRatio: tool === "stickynote" ? !point.shift : !!point.shift,
    shouldResizeFromCenter: !!point.alt, zoom: getDefaultAppState().zoom.value, scene, renderEnvironment: renderEnvironment(),
  });
  return geometry(draft);
}

async function start(tool: DrawingTool) {
  const store = new DocumentStore();
  await store.execute("set_tool", { tool });
  await store.execute("ui.pointer", { phase: "down", ...origin });
  return store;
}

test("shape previews and final geometry use source centered, constrained and negative drags", async () => {
  for (const tool of shapes) {
    for (const point of [
      { x: 160, y: 130 },
      { x: 160, y: 130, alt: true },
      { x: 40, y: 10, shift: true },
      { x: 40, y: 130, shift: true, alt: true },
    ]) {
      const store = await start(tool), expected = sourceGeometry(live(store)[0]!, tool, point);
      await store.execute("ui.pointer", { phase: "move", ...point });
      expect(geometry(live(store)[0]!)).toEqual(expected);
      await store.execute("ui.pointer", { phase: "up", ...point });
      expect(geometry(live(store)[0]!)).toEqual(expected);
    }
  }
});

test("sticky previews use source proportions and pointer-up preserves source anchoring and minimums", async () => {
  for (const point of [
    { x: 400, y: 300 },
    { x: -200, y: -100, shift: true },
    { x: 400, y: 300, alt: true },
    { x: 400, y: 300, alt: true, shift: true },
    { x: 80, y: 70, shift: true },
  ]) {
    const store = await start("stickynote"), preview = sourceGeometry(live(store)[0]!, "stickynote", point);
    await store.execute("ui.pointer", { phase: "move", ...point });
    expect(geometry(live(store)[0]!)).toEqual(preview);
    const defaults = getDefaultAppState(), min = getStickyNoteMinSize({ fontSize: defaults.currentItemFontSize, fontFamily: defaults.currentItemFontFamily });
    let width = Math.max(preview.width, min.width), height = Math.max(preview.height, min.height);
    if (!point.shift) width = height = Math.max(width, height);
    await store.execute("ui.pointer", { phase: "up", ...point });
    const note = live(store)[0]!;
    expect(geometry(note)).toEqual({ x: preview.x < origin.x ? origin.x - width : preview.x, y: preview.y < origin.y ? origin.y - height : preview.y, width, height });
    expect(note.type === "stickynote" && note.baseHeight).toBe(height);
  }
});

test("click-only invisible drafts leave no shape, dirty state or undo entry and retain the tool", async () => {
  expect(isInvisiblySmallElement(newElement({ type: "rectangle", ...origin }))).toBe(true);
  for (const tool of shapes) {
    for (const point of [origin, { x: origin.x + 50, y: origin.y }]) {
      const store = await start(tool);
      expect(geometry(live(store)[0]!)).toEqual({ ...origin, width: 0, height: 0 });
      await store.execute("ui.pointer", { phase: "up", ...point });
      expect(store.document.elements).toEqual([]); expect(store.dirty).toBe(false); expect(store.ui.tool).toBe(tool);
      expect(await store.execute("undo")).toMatchObject({ changed: false });
    }
  }
});

test("a sticky click keeps the source default note while canceled and completed drags preserve undo", async () => {
  const sticky = await start("stickynote");
  await sticky.execute("ui.pointer", { phase: "up", ...origin });
  expect(geometry(live(sticky)[0]!)).toEqual({ x: origin.x - DEFAULT_STICKY_NOTE_SIZE / 2, y: origin.y - DEFAULT_STICKY_NOTE_SIZE / 2, width: DEFAULT_STICKY_NOTE_SIZE, height: DEFAULT_STICKY_NOTE_SIZE });
  expect(sticky.dirty).toBe(true);

  const store = new DocumentStore();
  await store.execute("create_elements", { elements: [{ id: "existing", type: "ellipse", x: 500, y: 500, width: 80, height: 60 }] });
  const original = structuredClone(store.document.elements);
  await store.execute("set_tool", { tool: "rectangle" });
  await store.execute("ui.pointer", { phase: "down", ...origin });
  await store.execute("ui.pointer", { phase: "move", x: 160, y: 130, alt: true });
  await store.execute("cancel_gesture");
  expect(store.document.elements).toEqual(original); expect(store.ui.tool).toBe("rectangle");
  await store.execute("ui.pointer", { phase: "down", ...origin });
  await store.execute("ui.pointer", { phase: "up", x: 160, y: 130, alt: true });
  const completed = geometry(live(store).find(element => element.id !== "existing")!);
  expect(completed).toEqual({ x: 40, y: 70, width: 120, height: 60 });
  await store.execute("undo"); expect(live(store).map(element => element.id)).toEqual(["existing"]);
  await store.execute("redo"); expect(geometry(live(store).find(element => element.id !== "existing")!)).toEqual(completed);
  await store.execute("undo"); await store.execute("undo"); expect(live(store)).toEqual([]);
});
