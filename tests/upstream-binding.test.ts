import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { semanticDocumentHash } from "../engine/history";
import { getBoundTextElement, isArrowElement, LinearElementEditor } from "../engine/upstream";

test("native skeleton arrows preserve the requested label point after source binding placement", async () => {
  const store = new DocumentStore();
  try {
    await store.execute("create_elements", { elements: [
      { type: "rectangle", id: "A", x: 0, y: 0, width: 100, height: 100 },
      { type: "rectangle", id: "B", x: 400, y: 0, width: 100, height: 100 },
      { type: "arrow", id: "arrow", x: 80, y: 50, points: [[0, 0], [250, 0]],
        start: { id: "A" }, end: { id: "B" }, label: { text: "X", labelPosition: .25 } },
    ] });
    const arrow = store.document.elements.find(isArrowElement)!;
    const map = new Map(store.document.elements.map(element => [element.id, element]));
    const label = getBoundTextElement(arrow, map)!;
    const derived = LinearElementEditor.getBoundTextElementPosition(arrow, label, map);
    // The caller requested x = 80 + .25 * 250 before binding places the endpoints.
    expect(label.x + label.width / 2).toBeCloseTo(142.5, 5);
    expect(label.x).toBeCloseTo(derived.x, 5);
    expect(label.y).toBeCloseTo(derived.y, 5);
    await store.execute("undo");
    expect(await store.execute("get_scene")).toMatchObject({ elements: [] });
  } finally { store.dispose(); }
});

test("source removal of the leaked point-move option preserves unrelated element extensions", () => {
  const drawing = parseDocument({ type: "excalidraw", elements: [{
    id: "line", type: "line", x: 0, y: 0, width: 100, height: 0,
    points: [[0, 0], [100, 0]], moveMidPointsWithElement: true,
    vendor: { retained: ["extension"] },
  }] });
  expect(drawing.elements[0]).not.toHaveProperty("moveMidPointsWithElement");
  expect(drawing.elements[0]).toHaveProperty("vendor", { retained: ["extension"] });
});

test("native bound-arrow save and reorder undo restore the exact saved hash and clean state", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-binding-history-"));
  const store = new DocumentStore();
  try {
    await store.execute("create_elements", { elements: [
      { id: "left", type: "rectangle", x: 0, y: 0, width: 120, height: 80, label: { text: "Bound label" } },
      { id: "right", type: "rectangle", x: 300, y: 0, width: 120, height: 80 },
      { id: "arrow", type: "arrow", x: 120, y: 40, start: { id: "left" }, end: { id: "right" }, label: { text: "Connector" } },
    ] });
    await store.execute("update_elements", { updates: [{ id: "left", fields: { x: 80, y: 50 } }] });
    await store.execute("save", { path: join(directory, "drawing.excalidraw") });
    const saved = semanticDocumentHash(store.document);
    await store.execute("reorder", { ids: ["right"], position: "front" });
    expect(store.dirty).toBe(true);
    await store.execute("undo");
    expect(semanticDocumentHash(store.document)).toBe(saved);
    expect(store.dirty).toBe(false);
  } finally { store.dispose(); await rm(directory, { recursive: true, force: true }); }
});
