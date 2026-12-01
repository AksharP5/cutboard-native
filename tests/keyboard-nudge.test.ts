import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { ELEMENT_SHIFT_TRANSLATE_AMOUNT, ELEMENT_TRANSLATE_AMOUNT, KEYS } from "@excalidraw/common";
import { DocumentStore } from "../engine/document";
import { History } from "@excalidraw/history";
import { getDefaultAppState, isBindingElement, isArrowElement, isSimpleArrow, isBoundToContainer, LinearElementEditor, bindOrUnbindBindingElements, calculateFixedPointForNonElbowArrowBinding, getFrameArrowIdsToReattach, isBoundToElementNotIn, moveFrameArrows, removeArrowsWithoutEndInFrame, newElement, Scene, Store, updateBoundElements, renderEnvironment, type AppState, type ExcalidrawElement } from "../engine/upstream";

// Execute the pinned keyboard branch itself, independently of native orchestration.
type SourceHost = { scene: Scene; state: AppState; renderEnvironment: ReturnType<typeof renderEnvironment>; getEffectiveGridSize(): number | null; setState(update: Partial<AppState>): void };
type SourceKey = (this: SourceHost, event: { key: string; shiftKey: boolean; preventDefault(): void }) => void;
const sourceKeys = (async () => {
  const text = await Bun.file(new URL("../upstream/excalidraw/packages/excalidraw/components/App.tsx", import.meta.url)).text();
  const file = ts.createSourceFile("App.tsx", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let body: string | undefined, release: string | undefined;
  function visit(node: ts.Node) {
    if (ts.isIfStatement(node) && node.expression.getText(file) === "isArrowKey(event.key)" && node.thenStatement.getText(file).includes("const step =")) body = node.thenStatement.getText(file);
    if (ts.isIfStatement(node) && node.expression.getText(file) === "isArrowKey(event.key)" && node.thenStatement.getText(file).includes("calculateFixedPointForNonElbowArrowBinding")) release = node.thenStatement.getText(file);
    ts.forEachChild(node, visit);
  }
  visit(file);
  if (!body || !release) throw new Error("Pinned source keyboard nudge/release changed");
  const compiled = new Bun.Transpiler({ loader: "tsx" }).transformSync(`return {down:function(event: KeyboardEvent) ${body}, up:function(event: KeyboardEvent) ${release}}`);
  return new Function("KEYS", "ELEMENT_TRANSLATE_AMOUNT", "ELEMENT_SHIFT_TRANSLATE_AMOUNT", "isBindingElement", "updateBoundElements", "isArrowElement", "isSimpleArrow", "bindOrUnbindBindingElements", "calculateFixedPointForNonElbowArrowBinding", "getFrameArrowIdsToReattach", "isBoundToElementNotIn", "moveFrameArrows", "removeArrowsWithoutEndInFrame", compiled)(KEYS, ELEMENT_TRANSLATE_AMOUNT, ELEMENT_SHIFT_TRANSLATE_AMOUNT, isBindingElement, updateBoundElements, isArrowElement, isSimpleArrow, bindOrUnbindBindingElements, calculateFixedPointForNonElbowArrowBinding, getFrameArrowIdsToReattach, isBoundToElementNotIn, moveFrameArrows, removeArrowsWithoutEndInFrame) as { down: SourceKey; up: SourceKey };
})();

function oracle(store: DocumentStore) {
  const state: AppState = { ...getDefaultAppState(), ...store.document.appState, width: 1280, height: 800, offsetLeft: 0, offsetTop: 0,
    selectedElementIds: Object.fromEntries(store.ui.selectedIds.map(id => [id, true])), gridModeEnabled: store.ui.gridSize !== null, gridSize: store.ui.gridSize ?? 20 };
  const scene = new Scene(structuredClone(store.document.elements));
  const host: SourceHost = { state, scene, renderEnvironment: renderEnvironment(), getEffectiveGridSize: () => state.gridModeEnabled ? state.gridSize : null, setState(update) { this.state = { ...this.state, ...update }; } };
  const strict = new Proxy(host, { get(target, key, receiver) {
    if (!(key in target)) throw new Error(`Unexpected source keyboard host property: ${String(key)}`);
    return Reflect.get(target, key, receiver);
  } });
  return strict;
}
async function expected(store: DocumentStore, key: string, shift = false, phase: "down" | "up" = "down") {
  const host = oracle(store);
  (await sourceKeys)[phase].call(host, { key, shiftKey: shift, preventDefault() {} });
  return [...host.scene.getElementsIncludingDeleted()];
}
async function expectedHistory(store: DocumentStore, key: string) {
  const host = oracle(store), source = new Store(host as unknown as ConstructorParameters<typeof Store>[0]), history = new History(source);
  source.onDurableIncrementEmitter.on(increment => history.record(increment.delta));
  const commit = (action: "IMMEDIATELY" | "NEVER") => { source.scheduleAction(action); source.commit(host.scene.getElementsMapIncludingDeleted(), host.state); };
  commit("NEVER");
  const callbacks = await sourceKeys, event = { key, shiftKey: false, preventDefault() {} };
  callbacks.down.call(host, event); commit("IMMEDIATELY");
  callbacks.up.call(host, event); commit("NEVER");
  const released = [...host.scene.getElementsIncludingDeleted()];
  const apply = (result: ReturnType<History["undo"]>) => {
    if (!result) throw new Error("Expected source history entry");
    host.scene.replaceAllElements([...result[0].values()]); host.state = { ...host.state, ...result[1] }; commit("NEVER");
    return [...host.scene.getElementsIncludingDeleted()];
  };
  const undone = apply(history.undo(host.scene.getElementsMapIncludingDeleted(), host.state));
  const redone = apply(history.redo(host.scene.getElementsMapIncludingDeleted(), host.state));
  return { released, undone, redone };
}
const content = (elements: readonly ExcalidrawElement[]) => elements.map(({ version: _version, versionNonce: _nonce, updated: _updated, index: _index, ...element }) => element);
const rectangle = (id: string, x = 0) => ({ id, type: "rectangle", x, y: 100, width: 100, height: 80 });

test("keyboard nudges match source steps in every direction with grid and Shift, with one undo", async () => {
  for (const gridSize of [null, 20]) for (const shift of [false, true]) for (const key of [KEYS.ARROW_RIGHT, KEYS.ARROW_LEFT, KEYS.ARROW_DOWN, KEYS.ARROW_UP]) {
    const store = new DocumentStore();
    try {
      await store.execute("create_elements", { elements: [rectangle("selected"), rectangle("untouched", 400)] });
      await store.execute("select", { ids: ["selected"] });
      await store.execute("set_viewport", { gridSize });
      const before = content(store.document.elements), source = content(await expected(store, key, shift));
      await store.execute("ui.key", { key, shift });
      expect(content(store.document.elements)).toEqual(source);
      await store.execute("ui.key", { key, shift, phase: "up" });
      expect(content(store.document.elements)).toEqual(source);
      const element = store.document.elements[0]!, step = gridSize ? shift ? 1 : 20 : shift ? 5 : 1;
      expect([element.x, element.y]).toEqual([key === KEYS.ARROW_LEFT ? -step : key === KEYS.ARROW_RIGHT ? step : 0, 100 + (key === KEYS.ARROW_UP ? -step : key === KEYS.ARROW_DOWN ? step : 0)]);
      await store.execute("undo"); expect(content(store.document.elements)).toEqual(before);
      await store.execute("redo"); expect(content(store.document.elements)).toEqual(source);
    } finally { store.dispose(); }
  }
});

test("connected arrow, labels and frame children follow source simultaneous selection without double movement", async () => {
  for (const fixture of [
    ...[false, true].flatMap(elbowed => ["all", "arrow", "nodes", "one-node", "frame"].map(selection => ({ elbowed, selection, y: 100 }))),
    { elbowed: false, selection: "all", y: 0 },
  ]) {
    const { elbowed, selection, y } = fixture;
    const store = new DocumentStore();
    try {
      await store.execute("create_elements", { elements: [{ ...rectangle("left"), y }, { ...rectangle("right", 300), y }] });
      const { arrowId } = await store.execute("connect", { fromId: "left", toId: "right", elbowed, label: "Keep this label" }) as { arrowId: string };
      if (selection === "frame") {
        await store.execute("create_elements", { elements: [{ id: "frame", type: "frame", x: -100, y: 0, width: 600, height: 300, children: [] }] });
        await store.execute("update_elements", { updates: store.document.elements.filter(element => element.id !== "frame").map(element => ({ id: element.id, fields: { frameId: "frame" } })) });
      }
      const ids = selection === "all" ? ["left", "right", arrowId] : selection === "arrow" ? [arrowId] : selection === "nodes" ? ["left", "right"] : selection === "frame" ? ["frame"] : ["left"];
      await store.execute("select", { ids });
      const before = content(store.document.elements), source = content(await expected(store, KEYS.ARROW_RIGHT));
      const history = selection === "all" ? await expectedHistory(store, KEYS.ARROW_RIGHT) : null;
      await store.execute("ui.key", { key: KEYS.ARROW_RIGHT });
      expect(content(store.document.elements)).toEqual(source);
      if (selection === "all") {
        const original = before.find(element => element.id === arrowId)!, moved = store.document.elements.find(element => element.id === arrowId)!;
        expect(moved.x - original.x).toBe(1);
      }
      const released = content(await expected(store, KEYS.ARROW_RIGHT, false, "up"));
      await store.execute("ui.key", { key: KEYS.ARROW_RIGHT, phase: "up" });
      expect(content(store.document.elements)).toEqual(released);
      if (history) {
        expect(content(store.document.elements)).toEqual(content(history.released));
        await store.execute("undo"); expect(content(store.document.elements)).toEqual(content(history.undone));
        expect(content(store.document.elements)).toEqual(before);
        await store.execute("redo"); expect(content(store.document.elements)).toEqual(content(history.redone));
      }
    } finally { store.dispose(); }
  }
});

test("nudging a frame follows source external orbit binding and one-step undo and redo", async () => {
  const store = new DocumentStore();
  try {
    await store.execute("create_elements", { elements: [
      { id: "external", type: "rectangle", x: 600, y: 100, width: 100, height: 100 },
      { id: "frame", type: "frame", x: 0, y: 0, width: 300, height: 300, children: [] },
      { id: "arrow", type: "arrow", x: 100, y: 150, points: [[0, 0], [550, 0]], frameId: "frame", end: { id: "external" }, roughness: 0 },
    ] });
    await store.execute("select", { ids: ["frame"] });
    const before = structuredClone(store.document.elements);
    const arrow = before.find(isArrowElement)!;
    const start = LinearElementEditor.getPointAtIndexGlobalCoordinates(arrow, 0, new Map(before.map(element => [element.id, element])));
    const source = await expected(store, KEYS.ARROW_DOWN), history = await expectedHistory(store, KEYS.ARROW_DOWN);
    await store.execute("ui.key", { key: KEYS.ARROW_DOWN });
    expect(content(store.document.elements)).toEqual(content(source));
    await store.execute("ui.key", { key: KEYS.ARROW_DOWN, phase: "up" });
    expect(content(store.document.elements)).toEqual(content(history.released));
    const moved = store.document.elements.find(isArrowElement)!;
    expect([...LinearElementEditor.getPointAtIndexGlobalCoordinates(moved, 0, new Map(store.document.elements.map(element => [element.id, element])))]).toEqual([start[0], start[1] + 1]);
    expect(moved).toMatchObject({ frameId: "frame", endBinding: { elementId: "external" } });
    expect(content(store.document.elements.filter(element => element.id === "external"))).toEqual(content(before.filter(element => element.id === "external")));
    await store.execute("undo"); expect(content(store.document.elements)).toEqual(content(history.undone));
    await store.execute("redo"); expect(content(store.document.elements)).toEqual(content(history.redone));
  } finally { store.dispose(); }
});

test("nudge failures remain atomic and text/view/gesture ownership gates remain intact", async () => {
  const owner = { clientId: "owner" }, foreign = { clientId: "foreign" };
  const element = newElement({ type: "rectangle", x: 0, y: 100, width: 100, height: 80 });
  const store = new DocumentStore({ type: "excalidraw", version: 2, source: "test", elements: [{ ...element, index: "a0" as typeof element.index, version: Number.MAX_SAFE_INTEGER }], appState: {}, files: {} });
  try {
    await store.execute("select", { ids: [element.id] });
    const before = { document: structuredClone(store.document), ui: structuredClone(store.ui), revision: store.revision, dirty: store.dirty };
    await assert.rejects(store.execute("ui.key", { key: KEYS.ARROW_RIGHT }), { code: "VERSION_EXHAUSTED" });
    expect({ document: store.document, ui: store.ui, revision: store.revision, dirty: store.dirty }).toEqual({ document: before.document, ui: before.ui, revision: before.revision, dirty: before.dirty });
    const state = await store.snapshot();
    if ("unchanged" in state) throw new Error("Expected full snapshot");
    expect([state.canUndo, state.canRedo]).toEqual([false, false]);
  } finally { store.dispose(); }
  const draft = new DocumentStore();
  try {
    await draft.execute("create_elements", { elements: [rectangle("kept")] });
    const session = await draft.execute("begin_text_edit", { x: 200, y: 300 }, owner) as { sessionId: string };
    await draft.execute("update_text", { sessionId: session.sessionId, text: "Keep draft" }, owner);
    const before = structuredClone(draft.document);
    for (const phase of ["down", "up"]) await assert.rejects(draft.execute("ui.key", { key: KEYS.ARROW_RIGHT, phase }, foreign), { code: "BUSY" });
    expect(draft.document).toEqual(before);
    await draft.execute("finish_text_edit", { sessionId: session.sessionId, cancel: true }, owner);
    await draft.execute("set_interface", { viewMode: true });
    await draft.execute("select", { ids: ["kept"] });
    const viewed = structuredClone(draft.document);
    for (const phase of ["down", "up"]) { await draft.execute("ui.key", { key: KEYS.ARROW_RIGHT, phase }); expect(draft.document).toEqual(viewed); }
    await draft.execute("set_interface", { viewMode: false });
    await draft.execute("set_tool", { tool: "rectangle" });
    await draft.execute("ui.pointer", { phase: "down", x: 500, y: 400 }, owner);
    await draft.execute("ui.pointer", { phase: "move", x: 600, y: 500 }, owner);
    await draft.execute("ui.key", { key: KEYS.ARROW_RIGHT }, foreign);
    expect(draft.hasPendingGesture).toBe(false);
    const finished = structuredClone(draft.document);
    await draft.execute("ui.pointer", { phase: "move", x: 650, y: 550 }, owner);
    expect(draft.document).toEqual(finished);
  } finally { draft.dispose(); }
});

test("release-only binding repair keeps existing redo and metadata failure preserves the full transaction", async () => {
  const seed = new DocumentStore();
  await seed.execute("create_elements", { elements: [rectangle("left"), rectangle("right", 300)] });
  const { arrowId } = await seed.execute("connect", { fromId: "left", toId: "right", label: "Retain" }) as { arrowId: string };
  const document = structuredClone(seed.document); seed.dispose();
  const store = new DocumentStore(document);
  try {
    await store.execute("select", { ids: ["left", "right", arrowId] });
    await store.execute("create_elements", { elements: [rectangle("redo", 700)] }); await store.execute("undo");
    await store.execute("select", { ids: ["left", "right", arrowId] });
    const before = await store.snapshot();
    expect([before.canUndo, before.canRedo]).toEqual([false, true]);
    const released = await expected(store, KEYS.ARROW_RIGHT, false, "up");
    await store.execute("ui.key", { key: KEYS.ARROW_RIGHT, phase: "up" });
    expect(content(store.document.elements)).toEqual(content(released));
    const after = await store.snapshot();
    expect([after.canUndo, after.canRedo]).toEqual([false, true]);
    await store.execute("redo");
    const arrow = store.document.elements.find(element => element.id === arrowId), source = released.find(element => element.id === arrowId);
    if (arrow?.type !== "arrow" || source?.type !== "arrow") throw new Error("Missing bound arrow");
    expect([arrow.startBinding, arrow.endBinding]).toEqual([source.startBinding, source.endBinding]);
    expect(store.document.elements.find(element => element.id === "redo")?.isDeleted).toBe(false);
  } finally { store.dispose(); }
  const target = new Scene(document.elements).getNonDeletedElement("left");
  if (target?.type !== "rectangle") throw new Error("Missing source binding hint target");
  const hinted = new DocumentStore({ ...document, appState: { ...document.appState, suggestedBinding: { element: target } } });
  try {
    const revision = hinted.revision;
    await hinted.execute("ui.key", { key: KEYS.ARROW_RIGHT, phase: "up" });
    expect(hinted.document.appState.suggestedBinding).toBeNull(); expect(hinted.revision).toBeGreaterThan(revision);
    const state = await hinted.snapshot(); expect([state.dirty, state.canUndo, state.canRedo]).toEqual([false, false, false]);
  } finally { hinted.dispose(); }
  const otherVersions = document.elements.filter(element => element.id !== arrowId).reduce((sum, element) => sum + element.version, 0);
  const exhausted = new DocumentStore({ ...document, elements: document.elements.map(element => element.id === arrowId ? { ...element, version: Number.MAX_SAFE_INTEGER - otherVersions } : element) });
  try {
    await exhausted.execute("select", { ids: ["left", "right", arrowId] });
    const before = { document: structuredClone(exhausted.document), ui: structuredClone(exhausted.ui), revision: exhausted.revision, dirty: exhausted.dirty };
    await assert.rejects(exhausted.execute("ui.key", { key: KEYS.ARROW_RIGHT, phase: "up" }), { code: "VERSION_EXHAUSTED" });
    expect({ document: exhausted.document, ui: exhausted.ui, revision: exhausted.revision, dirty: exhausted.dirty }).toEqual(before);
    const state = await exhausted.snapshot(); expect([state.canUndo, state.canRedo]).toEqual([false, false]);
  } finally { exhausted.dispose(); }
});

test("arrow release during an owned pointer draft preserves one drag Undo and cancelled-drag redo", async () => {
  const owner = { clientId: "pointer" }, seed = new DocumentStore();
  await seed.execute("create_elements", { elements: [rectangle("left"), rectangle("right", 300)] });
  const { arrowId } = await seed.execute("connect", { fromId: "left", toId: "right", label: "Drag together" }) as { arrowId: string };
  const document = structuredClone(seed.document); seed.dispose();
  for (const cancel of [false, true]) {
    const store = new DocumentStore(structuredClone(document));
    const displayedContent = () => {
      const elements = new Map(store.document.elements.map(element => [element.id, element]));
      return content(store.document.elements.map(element => {
        const container = isBoundToContainer(element) ? elements.get(element.containerId) : null;
        return container && isArrowElement(container) && isBoundToContainer(element)
          ? { ...element, ...LinearElementEditor.getBoundTextElementPosition(container, element, elements) } : element;
      }));
    };
    try {
      await store.execute("select", { ids: ["left", "right", arrowId] });
      await store.execute("run_action", { name: "changeStrokeColor", data: { color: "#ff0000" } }); await store.execute("undo");
      const before = content(store.document.elements);
      expect((await store.snapshot()).canRedo).toBe(true);
      await store.execute("ui.pointer", { phase: "down", x: 40, y: 130 }, owner);
      await store.execute("ui.pointer", { phase: "move", x: 70, y: 160 }, owner);
      await store.execute("ui.key", { key: KEYS.ARROW_RIGHT, phase: "up" }, owner);
      expect(store.hasPendingGesture).toBe(true);
      if (cancel) {
        await store.execute("cancel_gesture", {}, owner);
        expect(content(store.document.elements)).toEqual(before);
        expect((await store.snapshot()).canRedo).toBe(true);
        await store.execute("redo"); expect(store.document.elements.find(element => element.id === "left")?.strokeColor).toBe("#ff0000");
      } else {
        await store.execute("ui.pointer", { phase: "up", x: 70, y: 160 }, owner);
        const moved = displayedContent();
        expect(store.document.elements.filter(element => element.type === "rectangle").map(element => [element.x, element.y])).toEqual([[30, 130], [330, 130]]);
        await store.execute("undo"); expect(content(store.document.elements)).toEqual(before);
        const state = await store.snapshot(); expect([state.canUndo, state.canRedo]).toEqual([false, true]);
        await store.execute("redo"); expect(displayedContent()).toEqual(moved);
      }
    } finally { store.dispose(); }
  }
});

test("arrow release during a bound multipoint draft stays in its finalization or cancel boundary", async () => {
  const owner = { clientId: "multipoint" };
  for (const cancel of [false, true]) {
    const store = new DocumentStore();
    try {
      await store.execute("create_elements", { elements: [{ ...rectangle("node"), boundElements: [] }] });
      const before = content(store.document.elements);
      await store.execute("set_tool", { tool: "arrow" });
      await store.execute("ui.pointer", { phase: "down", x: 100, y: 140 }, owner);
      await store.execute("ui.pointer", { phase: "up", x: 100, y: 140 }, owner);
      expect(store.ui.multiElementId).toBeDefined();
      await store.execute("ui.pointer", { phase: "move", x: 240, y: 140 }, owner);
      const arrow = store.document.elements.find(isArrowElement);
      expect(arrow?.startBinding?.elementId).toBe("node");
      await store.execute("ui.key", { key: KEYS.ARROW_RIGHT, phase: "up" }, owner);
      expect(store.hasPendingGesture).toBe(true);
      if (!cancel) {
        await store.execute("ui.pointer", { phase: "down", x: 240, y: 140 }, owner);
        await store.execute("ui.pointer", { phase: "up", x: 240, y: 140 }, owner);
      }
      await store.execute(cancel ? "cancel_gesture" : "finalize", {}, owner);
      if (cancel) expect(content(store.document.elements)).toEqual(before);
      else {
        await store.execute("undo"); expect(content(store.document.elements.filter(element => !element.isDeleted))).toEqual(before);
        await store.execute("redo"); expect(store.document.elements.find(element => element.type === "arrow" && !element.isDeleted)).toBeDefined();
      }
    } finally { store.dispose(); }
  }
});
