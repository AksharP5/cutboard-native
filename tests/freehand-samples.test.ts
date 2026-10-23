import { expect, spyOn, test } from "bun:test";
import assert from "node:assert/strict";
import { DocumentStore } from "../engine/document";
import { parseDocument, type SceneDocument } from "../engine/files";
import { commandManifest, type Params } from "../engine/protocol";
import { Scene, convertToExcalidrawElements, isNonDeletedElement, type ElementUpdate } from "../engine/upstream";

const owner = { clientId: "pen" };
function fixture() {
  return parseDocument({ type: "excalidraw", version: 2, retained: { extension: [1, 2] }, appState: {}, files: {},
    elements: convertToExcalidrawElements([
      { id: "left", type: "rectangle", x: 0, y: 0, width: 100, height: 80, strokeColor: "#e03131", strokeWidth: 4, label: { text: "Bound label" }, customData: { retained: true } },
      { id: "right", type: "rectangle", x: 400, y: 0, width: 100, height: 80 },
      { id: "arrow", type: "arrow", x: 100, y: 40, start: { id: "left" }, end: { id: "right" }, label: { text: "Connector" } },
      { id: "frame", type: "frame", x: -20, y: -20, width: 540, height: 140, children: ["left", "right", "arrow"] },
      { id: "deleted", type: "ellipse", x: 600, y: 0, width: 20, height: 20 },
    ], { regenerateIds: false }).map(element => element.id === "deleted" ? { ...element, isDeleted: true } : element),
  });
}
async function start(document?: SceneDocument) {
  const store = new DocumentStore(document);
  await store.execute("set_tool", { tool: "freedraw" }, owner);
  await store.execute("ui.pointer", { phase: "down", x: 300, y: 300, pressure: .2 }, owner);
  return store;
}
function shape(store: DocumentStore) {
  const element = store.document.elements.filter(isNonDeletedElement).find(element => element.type === "freedraw");
  assert(element?.type === "freedraw");
  return element;
}

test("ordered free draw chunks retain source point filtering and pressures, final geometry, cancellation and one stroke history", async () => {
  const document = fixture(), individual = await start(structuredClone(document)), batched = await start(structuredClone(document));
  try {
    const moves = Array.from({ length: 1419 }, (_, index) => ({
      x: 300 + index / 4, y: 300 + Math.sin(index / 12) * 50,
      pressure: (index % 9 + 1) / 10, timeStamp: index, shift: index > 700,
    }));
    const draft = shape(batched), versions = [shape(individual).version, draft.version];
    const originalOrder = batched.document.elements.map(element => element.id);
    const retained = structuredClone(batched.document), initialPoints = structuredClone(draft.points);
    const constructions = spyOn(Scene.prototype, "replaceAllElements");
    let individualScenes = 0, batchedScenes = 0;
    try {
      for (let index = 0; index < moves.length; index += 64) {
        const before = constructions.mock.calls.length;
        for (const move of moves.slice(index, index + 64)) await individual.execute("ui.pointer", { ...move, phase: "move" }, owner);
        individualScenes += constructions.mock.calls.length - before;
        const afterIndividual = constructions.mock.calls.length;
        await batched.execute("canvas_input", { event: { type: "pointer_moves", moves: moves.slice(index, index + 64) } }, owner);
        batchedScenes += constructions.mock.calls.length - afterIndividual;
        expect(shape(batched)).toBe(draft);
        expect(batched.document.elements.map(element => element.id)).toEqual(originalOrder);
        expect(batched.document.elements.filter(element => element.id !== draft.id)).toEqual(document.elements);
        expect(shape(batched).points).toEqual(shape(individual).points);
        expect(shape(batched).pressures).toEqual(shape(individual).pressures);
        expect(shape(batched).version - versions[1]!).toBe(shape(individual).version - versions[0]!);
        expect(batched.revision).toBe(individual.revision);
      }
      expect(individualScenes).toBe(1419);
      expect(batchedScenes).toBe(23);
    } finally { constructions.mockRestore(); }
    for (const store of [individual, batched]) await store.execute("ui.pointer", { phase: "up", ...moves.at(-1)! }, owner);
    const expected = shape(individual), actual = shape(batched);
    for (const key of ["points", "pressures", "simulatePressure", "x", "y", "width", "height", "strokeWidth", "version", "frameId"] as const) {
      expect(actual[key]).toEqual(expected[key]);
    }
    // The first move repeats the down position and the source discards it.
    expect(actual.points.length).toBe(moves.length + 1);
    const retainedDraft = retained.elements.at(-1);
    assert(retainedDraft?.type === "freedraw");
    expect(retainedDraft.points).toEqual(initialPoints);
    expect(batched.document.retained).toEqual(document.retained);
    await batched.execute("undo");
    expect(batched.document.elements.filter(element => !element.isDeleted).map(element => element.id)).toEqual(document.elements.filter(element => !element.isDeleted).map(element => element.id));
    expect(await batched.execute("undo")).toMatchObject({ changed: false });
    await batched.execute("redo");
    expect(shape(batched).points).toEqual(expected.points);
    await batched.execute("ui.pointer", { phase: "down", x: 20, y: 20 }, owner);
    await batched.execute("ui.pointer_moves", { moves: [{ x: 30, y: 30 }, { x: 40, y: 20 }] }, owner);
    await batched.execute("cancel_gesture", {}, owner);
    expect(batched.document.elements.filter(element => !element.isDeleted).map(element => element.id)).toEqual([...document.elements.filter(element => !element.isDeleted).map(element => element.id), actual.id]);
  } finally { individual.dispose(); batched.dispose(); }
});

test("freehand Scenes are lazy and chunk-local across ignored buttons, unselected paste styles and navigation", async () => {
  const document = fixture(), individual = new DocumentStore(structuredClone(document)), batched = new DocumentStore(structuredClone(document));
  const scenes: Scene[] = [];
  const compareChunk = async (moves: Params<"ui.pointer_moves">["moves"]) => {
    for (const move of moves) await individual.execute("ui.pointer", { ...move, phase: "move" }, owner);
    const replace = Scene.prototype.replaceAllElements, previousScenes = scenes.length;
    const constructions = spyOn(Scene.prototype, "replaceAllElements").mockImplementation(function (this: Scene, ...args) {
      scenes.push(this); return replace.apply(this, args);
    });
    try {
      await batched.execute("ui.pointer_moves", { moves }, owner);
      expect(constructions).toHaveBeenCalledTimes(moves.some(move => !move.button) ? 1 : 0);
    } finally { constructions.mockRestore(); }
    if (scenes.length > previousScenes) expect(scenes.at(-1)!.getNonDeletedElement(shape(batched).id)).toBe(shape(batched));
    expect(new Set(scenes).size).toBe(scenes.length);
    const actual = shape(batched), expected = shape(individual);
    for (const key of ["points", "pressures", "simulatePressure", "width", "height", "version", "strokeColor", "strokeWidth"] as const) expect(actual[key]).toEqual(expected[key]);
    expect(batched.revision).toBe(individual.revision);
  };
  try {
    for (const store of [individual, batched]) {
      await store.execute("select", { ids: ["left"] }, owner);
      await store.execute("run_action", { name: "copyStyles" }, owner);
      await store.execute("set_tool", { tool: "freedraw" }, owner);
      await store.execute("ui.pointer", { phase: "down", x: 300, y: 300, pressure: .2 }, owner);
    }
    const initialPoints = structuredClone(shape(batched).points);
    await compareChunk([{ x: 310, y: 320, button: 1 }, { x: 320, y: 330, button: 2, ctrl: true }]);
    expect(shape(batched).points).toEqual(initialPoints);
    for (const store of [individual, batched]) Reflect.set(store.document.elements[0]!, "index", null);
    await compareChunk([{ x: 310, y: 320, pressure: 0 }, { x: 330, y: 340, pressure: .8 }]);
    expect(batched.document.elements[0]!.index).toBe(individual.document.elements[0]!.index);
    expect(batched.document.elements[0]!.index).not.toBeNull();
    const oldDraft = shape(batched);
    for (const store of [individual, batched]) {
      await store.execute("run_action", { name: "pasteStyles" }, owner);
      await store.execute("ui.scroll", { deltaX: 10, deltaY: 15 }, { clientId: "navigation" });
      await store.execute("set_viewport", { gridSize: 20, zoom: 2 }, { clientId: "navigation" });
    }
    // Source freehand drafts are not selected, so Paste Styles has no target.
    expect(shape(batched)).toBe(oldDraft);
    expect(shape(batched).strokeColor).toBe("#1e1e1e");
    await compareChunk([
      { x: 290, y: 270, button: 2 }, { x: 280, y: 260, pressure: 0, ctrl: true, alt: true, shift: true },
      { x: 275, y: 255 }, { x: 260, y: 240, pressure: .4, shift: true },
    ]);
    await compareChunk([{ x: 240, y: 220, pressure: .9 }]);
    expect(scenes).toHaveLength(3);
    expect(await batched.releaseClient(owner.clientId)).toBe(true);
    expect(batched.hasPendingGesture).toBe(false);
    const completed = structuredClone(shape(batched));
    await batched.execute("undo");
    expect(batched.document.elements.filter(element => !element.isDeleted).map(element => element.id)).toEqual(document.elements.filter(element => !element.isDeleted).map(element => element.id));
    expect(await batched.execute("undo")).toMatchObject({ changed: false });
    await batched.execute("redo");
    expect(shape(batched).points).toEqual(completed.points);
    expect(shape(batched).pressures).toEqual(completed.pressures);
  } finally { individual.dispose(); batched.dispose(); }
});

test("a real upstream mutation failure rolls back prior chunks, the partial chunk and the whole owned gesture", async () => {
  const store = new DocumentStore(fixture());
  try {
    await store.execute("create_elements", { elements: [{ id: "redo", type: "rectangle", x: 700, y: 0, width: 20, height: 20 }] });
    await store.execute("undo");
    const before = structuredClone(store.document);
    await store.execute("set_tool", { tool: "freedraw" }, owner);
    await store.execute("ui.pointer", { phase: "down", x: 300, y: 300 }, owner);
    await store.execute("ui.pointer_moves", { moves: Array.from({ length: 5 }, (_, index) => ({ x: 310 + index, y: 320 + index })) }, owner);
    const mutate = Scene.prototype.mutateElement;
    let mutations = 0, failedPointCount = 0;
    const failure = spyOn(Scene.prototype, "mutateElement").mockImplementation(function <T extends Parameters<typeof mutate>[0]>(this: Scene, element: T, updates: ElementUpdate<T>, options?: Parameters<typeof mutate>[2]) {
      mutate.call(this, element, updates, options);
      if (++mutations === 17) {
        failedPointCount = element.type === "freedraw" ? element.points.length : 0;
        throw new Error("source mutation failed after changing the stroke");
      }
      return element;
    });
    try {
      await assert.rejects(store.execute("ui.pointer_moves", { moves: Array.from({ length: 64 }, (_, index) => ({ x: 340 + index, y: 350 + index })) }, owner), {
        code: "GESTURE_FAILED", message: "The gesture was canceled: source mutation failed after changing the stroke",
      });
    } finally { failure.mockRestore(); }
    expect(mutations).toBe(17);
    expect(failedPointCount).toBe(23);
    expect(store.document.elements).toEqual(before.elements);
    expect(store.document.retained).toEqual(before.retained);
    expect(store.hasPendingGesture).toBe(false);
    expect(store.dirty).toBe(false);
    expect(await store.execute("undo")).toMatchObject({ changed: false });
    expect(await store.execute("redo")).toMatchObject({ changed: true });
    expect(store.document.elements.find(element => element.id === "redo")?.isDeleted).toBe(false);
    await store.execute("set_tool", { tool: "freedraw" }, owner);
    await store.execute("ui.pointer", { phase: "down", x: 300, y: 300 }, owner);
    await store.execute("ui.pointer_moves", { moves: [{ x: 340, y: 350 }, { x: 360, y: 370 }] }, owner);
    expect(shape(store).points.map(([x, y]) => [x, y])).toEqual([[0, 0], [40, 50], [60, 70]]);
    await store.execute("cancel_gesture", {}, owner);
    expect(store.document.elements.some(element => element.type === "freedraw")).toBe(false);
  } finally { store.dispose(); }
});

test("chunks validate before mutation and reject foreign ownership, stale revisions and ended strokes", async () => {
  const store = await start();
  try {
    const before = structuredClone(store.document), revision = store.revision;
    await assert.rejects(store.execute("ui.pointer_moves", { moves: [{ x: 320, y: 300 }] }, { clientId: "other" }), { code: "BUSY" });
    await assert.rejects(store.execute("ui.pointer_moves", { moves: [{ x: 320, y: 300 }], expectedRevision: revision - 1 }, owner), { code: "REVISION_CONFLICT" });
    for (const moves of [[], [{ x: 320, y: 300 }, { x: 330, y: Infinity }], Array.from({ length: 65 }, () => ({ x: 320, y: 300 })), [{ phase: "up", x: 320, y: 300 }]]) {
      await assert.rejects(store.execute("ui.pointer_moves", { moves }, owner), { code: "INVALID_PARAMS" });
    }
    expect(store.document).toEqual(before);
    expect(store.revision).toBe(revision);
    await store.execute("ui.pointer", { phase: "up", x: 320, y: 300 }, owner);
    const ended = structuredClone(store.document);
    await assert.rejects(store.execute("ui.pointer_moves", { moves: [{ x: 330, y: 300 }] }, owner), { code: "BUSY" });
    expect(store.document).toEqual(ended);
    expect(commandManifest().find(command => command.name === "canvas_input")?.inputSchema.type).toBe("object");
  } finally { store.dispose(); }
});
