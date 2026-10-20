import { describe, expect, test } from "bun:test";
import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { getTextElementWithAccuratePosition, isArrowElement, isEndpointBoundText, isTextElement } from "../engine/upstream";

const storeFor = (elements: unknown[], appState = {}) => new DocumentStore(parseDocument({
  type: "excalidraw", version: 2, source: "hit-application-test", elements, appState, files: {},
}));
type TextSession = { sessionId: string; elementId: string };

describe("source hit routing through shared document commands", () => {
  test("a locked top figure blocks reaching through it unless an underlying hit is already selected", async () => {
    for (const selected of [false, true]) {
      const store = storeFor([
        { id: "behind", type: "rectangle", x: 0, y: 0, width: 200, height: 100, backgroundColor: "#ff0000", fillStyle: "solid" },
        { id: "locked", type: "rectangle", x: 20, y: 20, width: 100, height: 60, backgroundColor: "#0000ff", fillStyle: "solid", locked: true },
      ]);
      if (selected) await store.execute("select", { ids: ["behind"] });
      await store.execute("ui.pointer", { phase: "down", x: 50, y: 50 });
      expect(store.ui.selectedIds).toEqual(selected ? ["behind"] : []);
      await store.execute("ui.pointer", { phase: "move", x: 70, y: 70 });
      await store.execute("ui.pointer", { phase: "up", x: 70, y: 70 });
      expect(store.document.elements.find(element => element.id === "behind")).toMatchObject({ x: selected ? 20 : 0, y: selected ? 20 : 0 });
      expect(store.document.elements.find(element => element.id === "locked")).toMatchObject({ x: 20, y: 20, locked: true });
      expect(store.dirty).toBe(selected);
      if (selected) {
        await store.execute("undo");
        expect(store.document.elements.find(element => element.id === "behind")).toMatchObject({ x: 0, y: 0 });
      }
    }
  });

  test("dragging through an unfilled overlay moves the filled figure beneath it and shares one undo", async () => {
    const store = storeFor([
      { id: "figure", type: "rectangle", x: 40, y: 40, width: 80, height: 80, backgroundColor: "#ff0000", fillStyle: "solid" },
      { id: "outline", type: "rectangle", x: 0, y: 0, width: 200, height: 200 },
    ]);
    await store.execute("ui.pointer", { phase: "down", x: 80, y: 80 });
    expect(store.ui.selectedIds).toEqual(["figure"]);
    await store.execute("ui.pointer", { phase: "move", x: 100, y: 100 });
    await store.execute("ui.pointer", { phase: "up", x: 100, y: 100 });
    expect(store.document.elements.find(element => element.id === "figure")).toMatchObject({ x: 60, y: 60 });
    expect(store.document.elements.find(element => element.id === "outline")).toMatchObject({ x: 0, y: 0 });
    await store.execute("undo");
    expect(store.document.elements.find(element => element.id === "figure")).toMatchObject({ x: 40, y: 40 });
    expect(await store.execute("get_context_menu", { x: 180, y: 180 })).toMatchObject({ type: "canvas" });
  });

  test("the clipped-out part of a frame child cannot select, open an element menu, or erase it", async () => {
    const store = storeFor([
      { id: "frame", type: "frame", x: 100, y: 100, width: 100, height: 100 },
      { id: "child", type: "rectangle", x: 50, y: 120, width: 100, height: 40, frameId: "frame", backgroundColor: "#ff0000", fillStyle: "solid" },
    ]);
    const before = structuredClone(store.document.elements);
    for (const phase of ["down", "up"]) await store.execute("ui.pointer", { phase, x: 75, y: 140 });
    expect(store.ui.selectedIds).toEqual([]);
    expect(await store.execute("get_context_menu", { x: 75, y: 140 })).toMatchObject({ type: "canvas" });
    await store.execute("set_tool", { tool: "eraser" });
    for (const phase of ["down", "up"]) await store.execute("ui.pointer", { phase, x: 75, y: 140 });
    expect(store.document.elements).toEqual(before);
    expect(store.dirty).toBe(false);
  });

  test("T-tool text entry uses centered-container and Ctrl rules without following stale selection", async () => {
    for (const fixture of [
      { x: 100, y: 50, ctrl: false, containerId: "target" },
      { x: 20, y: 20, ctrl: false, containerId: null },
      { x: 100, y: 50, ctrl: true, containerId: null },
    ]) {
      const store = storeFor([
        { id: "target", type: "rectangle", x: 0, y: 0, width: 200, height: 100 },
        { id: "stale", type: "rectangle", x: 400, y: 0, width: 200, height: 100 },
      ]);
      await store.execute("select", { ids: ["stale"] });
      await store.execute("set_tool", { tool: "text" });
      await store.execute("ui.pointer", { phase: "down", x: fixture.x, y: fixture.y, ctrl: fixture.ctrl });
      const session = await store.execute("ui.pointer", { phase: "up", x: fixture.x, y: fixture.y, ctrl: fixture.ctrl }) as TextSession;
      expect(session.sessionId).toBeString();
      await store.execute("update_text", { sessionId: session.sessionId, text: "Typed once" });
      await store.execute("finish_text_edit", { sessionId: session.sessionId });
      const text = store.document.elements.find(isTextElement)!;
      expect(text.containerId).toBe(fixture.containerId);
      expect(store.document.elements.find(element => element.id === "stale")!.boundElements ?? []).toEqual([]);
      await store.execute("undo");
      expect(store.document.elements.filter(element => !element.isDeleted).map(element => element.id)).toEqual(["target", "stale"]);
    }
  });

  test("double-clicking an arrow label edits its actual glyph bounds instead of opening the linear editor", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [{ id: "arrow", type: "arrow", x: 0, y: 100, width: 300, height: 0, points: [[0, 0], [300, 0]], label: { text: "Before", fontSize: 30 } }] });
    const text = store.document.elements.find(isTextElement)!;
    const positioned = getTextElementWithAccuratePosition(text, new Map(store.document.elements.map(element => [element.id, element])));
    const session = await store.execute("ui.pointer", { phase: "down", x: positioned.x + positioned.width / 2, y: positioned.y + 2, clickCount: 2 }) as TextSession;
    expect(session.elementId).toBe(text.id);
    expect(store.ui.linearEditing).not.toBe(true);
    await store.execute("update_text", { sessionId: session.sessionId, text: "After" });
    await store.execute("finish_text_edit", { sessionId: session.sessionId });
    await store.execute("undo");
    expect(store.document.elements.filter(element => !element.isDeleted)).toHaveLength(2);
    expect(store.document.elements.find(isTextElement)?.originalText).toBe("Before");
  });

  test("endpoint typing follows the binding preference and Ctrl toggle and undoes the text plus binding together", async () => {
    for (const fixture of [
      { bindingPreference: "enabled", ctrl: false, bound: true },
      { bindingPreference: "enabled", ctrl: true, bound: false },
      { bindingPreference: "disabled", ctrl: false, bound: false },
      { bindingPreference: "disabled", ctrl: true, bound: true },
    ]) {
      const store = storeFor([{ id: "arrow", type: "arrow", x: 0, y: 100, width: 300, height: 0, points: [[0, 0], [300, 0]] }], { bindingPreference: fixture.bindingPreference });
      await store.execute("set_tool", { tool: "text" });
      await store.execute("ui.pointer", { phase: "down", x: 300, y: 100, ctrl: fixture.ctrl });
      const session = await store.execute("ui.pointer", { phase: "up", x: 300, y: 100, ctrl: fixture.ctrl }) as TextSession;
      await store.execute("update_text", { sessionId: session.sessionId, text: "Endpoint label" });
      await store.execute("finish_text_edit", { sessionId: session.sessionId });
      const arrow = store.document.elements.find(isArrowElement)!, text = store.document.elements.find(isTextElement)!;
      expect(text.id).toBe(session.elementId);
      expect(text.containerId).toBeNull();
      expect(arrow.endBinding?.elementId ?? null).toBe(fixture.bound ? text.id : null);
      expect(isEndpointBoundText(text, new Map(store.document.elements.map(element => [element.id, element])))).toBe(fixture.bound);
      expect([...arrow.points[0]!]).toEqual([0, 0]);
      // Upstream's endpoint tests allow its normalized midpoint's 1e-4 nudge.
      expect(arrow.points[1]![0]).toBeCloseTo(300, 1);
      expect(arrow.points[1]![1]).toBeCloseTo(0, 1);
      expect([arrow.x, arrow.y]).toEqual([0, 100]);
      await store.execute("undo");
      expect(store.document.elements.filter(element => !element.isDeleted).map(element => element.id)).toEqual(["arrow"]);
      expect(store.document.elements.find(isArrowElement)!.endBinding).toBeNull();
      await store.execute("redo");
      expect(store.document.elements.find(isArrowElement)!.endBinding?.elementId ?? null).toBe(fixture.bound ? text.id : null);
      expect(store.document.elements.filter(element => !element.isDeleted).find(isTextElement)?.originalText).toBe("Endpoint label");
    }
  });
});
