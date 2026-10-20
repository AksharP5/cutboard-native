import { describe, expect, test } from "bun:test";
import { getLassoSelectedElementIds } from "@excalidraw/excalidraw/lasso/utils";
import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { getElementLineSegments, getElementsWithinSelection, newElement, pointFrom, type AppState } from "../engine/upstream";

type Point = [number, number];
const rectangle = (id: string, x: number, y: number, width: number, height: number) => ({ id, type: "rectangle", x, y, width, height });
const storeFor = (elements: unknown[], mode: AppState["boxSelectionMode"] = "contain") => new DocumentStore(parseDocument({
  type: "excalidraw", version: 2, source: "selection-test", elements, appState: { boxSelectionMode: mode }, files: {},
}));

function sourceLasso(store: DocumentStore, path: readonly Point[], mode: AppState["boxSelectionMode"]) {
  const elements = store.document.elements.filter(element => !element.isDeleted);
  const map = new Map(elements.map(element => [element.id, element]));
  return getLassoSelectedElementIds({
    lassoPath: path.map(([x, y]) => pointFrom(x, y)), elements, elementsMap: map,
    elementsSegments: new Map(elements.map(element => [element.id, getElementLineSegments(element, map)])),
    intersectedElements: new Set(), enclosedElements: new Set(), simplifyDistance: 5 / store.ui.zoom, mode,
  }).selectedElementIds.sort();
}

async function pointerPath(store: DocumentStore, path: readonly Point[], modifiers: { alt?: boolean; ctrl?: boolean } = {}) {
  for (let index = 0; index < path.length; index++) {
    const [x, y] = path[index]!;
    await store.execute("ui.pointer", { phase: index ? "move" : "down", x, y, ...modifiers });
  }
  const [x, y] = path.at(-1)!;
  await store.execute("ui.pointer", { phase: "up", x, y, ...modifiers });
}

describe("native selection matches pinned source geometry and tool transitions", () => {
  test("contain marquee uses rotated bounds and the visible frame-clipped portion", async () => {
    const fixtures = [
      {
        elements: [{ ...rectangle("rotated", 100, 100, 100, 20), angle: Math.PI / 2 }],
        start: [90, 90] as Point, end: [210, 130] as Point, selected: [],
      },
      {
        elements: [{ ...rectangle("frame", 100, 100, 100, 100), type: "frame", locked: true }, { ...rectangle("child", 80, 120, 80, 40), frameId: "frame" }],
        start: [90, 110] as Point, end: [170, 170] as Point, selected: ["child"],
      },
    ];
    for (const fixture of fixtures) {
      const store = storeFor(fixture.elements);
      const [x, y] = fixture.start, [endX, endY] = fixture.end;
      const selection = newElement({ type: "selection", x, y, width: endX - x, height: endY - y });
      const source = getElementsWithinSelection(store.document.elements, selection, new Map(store.document.elements.map(element => [element.id, element])), false, "contain").map(element => element.id).sort();
      expect(source).toEqual(fixture.selected);
      await pointerPath(store, [fixture.start, fixture.end]);
      expect([...store.ui.selectedIds].sort()).toEqual(source);
    }
  });

  test("lasso honors source contain and overlap modes for the same path", async () => {
    const path: Point[] = [[80, 80], [180, 80], [320, 320], [320, 400], [80, 400], [80, 80]];
    for (const mode of ["contain", "overlap"] as const) {
      const store = storeFor([rectangle("enclosed", 100, 100, 50, 50), rectangle("crossed", 300, 300, 50, 50)], mode);
      const source = sourceLasso(store, path, mode);
      expect(source).toEqual(mode === "contain" ? ["enclosed"] : ["crossed", "enclosed"]);
      await store.execute("set_tool", { tool: "lasso" });
      await pointerPath(store, path);
      expect([...store.ui.selectedIds].sort()).toEqual(source);
      expect(store.ui.tool).toBe("lasso");
    }
  });

  test("Ctrl+Alt on an existing shape starts temporary lasso without duplicating or moving it", async () => {
    const store = storeFor([{ ...rectangle("pressed", 100, 100, 50, 50), backgroundColor: "#ff0000", fillStyle: "solid" }, rectangle("enclosed", 220, 100, 20, 20)]);
    const before = structuredClone(store.document.elements);
    const path: Point[] = [[120, 120], [200, 50], [300, 50], [300, 180], [200, 180], [120, 120]];
    const source = sourceLasso(store, path, "contain");
    expect(source).toEqual(["enclosed"]);
    const down = await store.execute("ui.pointer", { phase: "down", x: 120, y: 120, ctrl: true, alt: true });
    expect(down).toMatchObject({ pointerMode: "samples" });
    expect(store.ui.tool).toBe("lasso");
    for (const [x, y] of path.slice(1)) await store.execute("ui.pointer", { phase: "move", x, y, ctrl: true, alt: true });
    await store.execute("ui.pointer", { phase: "up", x: 120, y: 120, ctrl: true, alt: true });
    expect(store.document.elements).toEqual(before);
    expect([...store.ui.selectedIds].sort()).toEqual(source);
    expect(store.ui.tool).toBe("selection");
  });

  test("a blank marquee becomes Alt lasso and preserves every subsequent path vertex", async () => {
    const store = storeFor([rectangle("enclosed", 100, 100, 40, 40)]);
    const before = structuredClone(store.document.elements);
    await store.execute("ui.pointer", { phase: "down", x: 0, y: 0 });
    await store.execute("ui.pointer", { phase: "move", x: 40, y: 0 });
    expect(store.ui.marquee).toEqual([0, 0, 40, 0]);
    await store.execute("ui.pointer", { phase: "move", x: 40, y: 40, alt: true });
    expect(store.ui.tool).toBe("lasso");
    expect(store.ui.marquee).toBeUndefined();
    const vertices: Point[] = [[200, 0], [200, 200], [0, 200], [0, 0]];
    for (const [x, y] of vertices) await store.execute("ui.pointer", { phase: "move", x, y, alt: true });
    const path: Point[] = [[0, 0], ...vertices];
    expect(store.ui.lassoPath).toEqual(path);
    const source = sourceLasso(store, path, "contain");
    expect(source).toEqual(["enclosed"]);
    await store.execute("ui.pointer", { phase: "move", x: 200, y: 200 });
    expect(store.ui.tool).toBe("selection");
    expect(store.ui.lassoPath).toBeUndefined();
    expect(store.ui.marquee).toEqual([0, 0, 200, 200]);
    await store.execute("ui.pointer", { phase: "up", x: 200, y: 200 });
    expect(store.document.elements).toEqual(before);
    expect([...store.ui.selectedIds].sort()).toEqual(source);
    expect(store.ui.tool).toBe("selection");
  });

  test("source marquee keeps a lone line editor and box-selects its points while editing", async () => {
    const store = storeFor([{ id: "line", type: "line", x: 100, y: 100, width: 100, height: 100, points: [[0, 0], [100, 0], [100, 100]] }]);
    await pointerPath(store, [[80, 80], [220, 220]]);
    expect(store.ui.selectedIds).toEqual(["line"]);
    expect(store.document.appState.selectedLinearElement).toMatchObject({ elementId: "line" });
    await store.execute("ui.pointer", { phase: "down", x: 150, y: 100, clickCount: 2 });
    expect(store.ui.linearEditing).toBe(true);
    await pointerPath(store, [[180, 80], [220, 120]]);
    expect(store.ui.selectedIds).toEqual(["line"]);
    expect(store.ui.linearEditing).toBe(true);
    expect(store.ui.selectedPointIndices).toEqual([1]);
  });

  test("explicit lasso drags and resizes its selected shape before starting another path", async () => {
    const store = storeFor([rectangle("selected", 100, 100, 80, 60)]);
    await store.execute("set_tool", { tool: "lasso" });
    await pointerPath(store, [[80, 80], [200, 80], [200, 180], [80, 180], [80, 80]]);
    expect(store.ui.selectedIds).toEqual(["selected"]);
    await store.execute("ui.pointer", { phase: "down", x: 140, y: 130 });
    expect(store.ui.lassoPath).toBeUndefined();
    await store.execute("ui.pointer", { phase: "move", x: 180, y: 160 });
    await store.execute("ui.pointer", { phase: "up", x: 180, y: 160 });
    expect(store.document.elements[0]).toMatchObject({ x: 140, y: 130, width: 80, height: 60 });
    const handle = (await store.snapshot()).ui!.handles.find(handle => handle.kind === "se")!;
    expect(handle).toBeDefined();
    const x = handle.x + handle.width / 2, y = handle.y + handle.height / 2;
    await store.execute("ui.pointer", { phase: "down", x, y });
    expect(store.ui.lassoPath).toBeUndefined();
    await store.execute("ui.pointer", { phase: "move", x: x + 30, y: y + 20 });
    await store.execute("ui.pointer", { phase: "up", x: x + 30, y: y + 20 });
    expect(store.document.elements[0]).toMatchObject({ x: 140, y: 130, width: 110, height: 80 });
    expect(store.ui.tool).toBe("lasso");
    await store.execute("undo");
    expect(store.document.elements[0]).toMatchObject({ x: 140, y: 130, width: 80, height: 60 });
    await store.execute("undo");
    expect(store.document.elements[0]).toMatchObject({ x: 100, y: 100, width: 80, height: 60 });
  });

  test("lasso preserves source group state and drags a multi-selection through its empty common bounds", async () => {
    const store = storeFor([{ ...rectangle("a", 100, 100, 40, 40), groupIds: ["group"] }, { ...rectangle("b", 220, 100, 40, 40), groupIds: ["group"] }]);
    await store.execute("set_tool", { tool: "lasso" });
    await pointerPath(store, [[80, 80], [280, 80], [280, 180], [80, 180], [80, 80]]);
    expect(store.ui.selectedIds).toEqual(["a", "b"]);
    expect(store.ui.selectedGroupIds).toEqual({ group: true });
    await pointerPath(store, [[180, 120], [200, 150]]);
    expect(store.document.elements.map(element => [element.x, element.y])).toEqual([[120, 130], [240, 130]]);
    expect(store.ui.selectedIds).toEqual(["a", "b"]);
    expect(store.ui.selectedGroupIds).toEqual({ group: true });
    expect(store.ui.tool).toBe("lasso");
    await store.execute("undo");
    expect(store.document.elements.map(element => [element.x, element.y])).toEqual([[100, 100], [220, 100]]);
    const before = structuredClone(store.document.elements);
    await pointerPath(store, [[180, 120], [200, 150]], { ctrl: true });
    expect(store.document.elements).toEqual(before);
  });
});
