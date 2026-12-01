import { expect, test } from "bun:test";
import ts from "typescript";
import { clamp, pointFrom, round } from "@excalidraw/math";
import { MIN_WIDTH_OR_HEIGHT } from "@excalidraw/common";
import { getAtomicUnits, getElementsInAtomicUnit, getStepSizedValue, isPropertyEditable, SMALLEST_DELTA } from "@excalidraw/excalidraw/components/Stats/utils";
import { selectGroupsForSelectedElements } from "@excalidraw/excalidraw/components/App.selection";
import { History } from "@excalidraw/history";
import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { semanticDocumentHash } from "../engine/history";
import { StateSubscription } from "../engine/subscription";
import {
  CaptureUpdateAction, createNativeCanvas, deepCopyElement, getBoundTextElement, getCommonBounds,
  getDefaultAppState, getElementsInResizingFrame, getNonDeletedElements, getStickyNoteResizeIntent,
  getUncroppedWidthAndHeight, handleBindTextResize, isFrameLikeElement, isImageElement, isNonDeletedElement,
  isStickyNoteBoundText, isStickyNoteElement, isTextElement, MINIMAL_CROP_SIZE, renderEnvironment,
  replaceAllElementsInFrame, rescalePointsInElement, resizeSingleElement, Scene, Store,
  updateBoundElements, updateStickyNoteLayout,
} from "../engine/upstream";
import type { AppState, ExcalidrawElement, NonDeletedExcalidrawElement } from "../engine/upstream";
import type { DragInputCallbackType } from "@excalidraw/excalidraw/components/Stats/DragInput";

type Property = "width" | "height";
type SourceChange = DragInputCallbackType<Property>;
type SourceValue = (input: {
  property: Property; element: NonDeletedExcalidrawElement; elements: readonly NonDeletedExcalidrawElement[];
  elementsMap: ReturnType<Scene["getNonDeletedElementsMap"]>; atomicUnits: ReturnType<typeof getAtomicUnits>;
  appState: AppState; scene: Scene;
}) => number | "Mixed";
type InputEntry = (value: string, elements: readonly NonDeletedExcalidrawElement[], state: AppState) => void;

const dependencies = {
  clamp, pointFrom, round, MIN_WIDTH_OR_HEIGHT, MINIMAL_CROP_SIZE, getNonDeletedElements,
  getUncroppedWidthAndHeight, resizeSingleElement, isImageElement, isFrameLikeElement,
  getElementsInResizingFrame, replaceAllElementsInFrame, getAtomicUnits, getElementsInAtomicUnit,
  getStepSizedValue, isPropertyEditable, getCommonBounds, isTextElement, rescalePointsInElement,
  getStickyNoteResizeIntent, isStickyNoteBoundText, isStickyNoteElement, updateStickyNoteLayout,
  getBoundTextElement, handleBindTextResize, updateBoundElements,
  useMemo: <T>(calculate: () => T) => calculate(),
};

// Read pristine source independently of the generated callbacks used in production.
const sourceCallbacks = Promise.all(["Dimension", "MultiDimension"].map(async name => {
  const text = await Bun.file(new URL(`../upstream/excalidraw/packages/excalidraw/components/Stats/${name}.tsx`, import.meta.url)).text();
  const file = ts.createSourceFile(`${name}.tsx`, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const declarations = file.statements.filter(ts.isVariableStatement).flatMap(statement => [...statement.declarationList.declarations]);
  const declaration = (symbol: string) => {
    const matches = declarations.filter(node => node.name.getText(file) === symbol);
    if (matches.length !== 1) throw new Error(`Pinned ${name}.${symbol} changed`);
    return matches[0]!;
  };
  const symbols = name === "Dimension" ? ["STEP_SIZE", "_shouldKeepAspectRatio", "handleDimensionChange"]
    : ["STEP_SIZE", "getResizedUpdates", "resizeElementInGroup", "resizeGroup", "handleDimensionChange"];
  const body = symbols.map(symbol => `const ${declaration(symbol).getText(file)};`).join("\n");
  const compiled = new Bun.Transpiler({ loader: "tsx" }).transformSync(`${body}\nreturn handleDimensionChange;`);
  const change = new Function(...Object.keys(dependencies), compiled)(...Object.values(dependencies)) as SourceChange;
  const component = declaration(name === "Dimension" ? "DimensionDragInput" : name).initializer;
  if (!component || !ts.isArrowFunction(component) || !ts.isBlock(component.body)) throw new Error(`Pinned ${name} input changed`);
  const statements = component.body.statements.slice(0, component.body.statements.findIndex(ts.isReturnStatement));
  const valueBody = `return (${component.parameters.map(parameter => parameter.getText(file)).join(",")}) => {\n${statements.map(statement => statement.getText(file)).join("\n")}\nreturn value;\n};`;
  const value = new Function(...Object.keys(dependencies), new Bun.Transpiler({ loader: "tsx" }).transformSync(valueBody))(...Object.values(dependencies)) as SourceValue;
  return { change, value };
}));

const sourceInputEntry = (async () => {
  const text = await Bun.file(new URL("../upstream/excalidraw/packages/excalidraw/components/Stats/DragInput.tsx", import.meta.url)).text();
  const file = ts.createSourceFile("DragInput.tsx", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const matches: ts.VariableDeclaration[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText(file) === "handleInputValue") matches.push(node);
    ts.forEachChild(node, visit);
  };
  visit(file);
  if (matches.length !== 1) throw new Error("Pinned DragInput.handleInputValue changed");
  return new Bun.Transpiler({ loader: "tsx" }).transformSync(`const ${matches[0]!.getText(file)};\nreturn handleInputValue;`);
})();

const content = (elements: readonly ExcalidrawElement[]) => elements.map(({ versionNonce: _nonce, updated: _updated, ...element }) => element);
const box = (id: string, x: number, y: number, width = 100, height = 60) => ({ id, type: "rectangle", x, y, width, height, seed: 1, roughness: 0 });

function sourceState(store: DocumentStore, ids: readonly string[]): AppState {
  const state: AppState = { ...getDefaultAppState(), ...store.document.appState,
    width: store.ui.width, height: store.ui.height, offsetLeft: 0, offsetTop: 0,
    selectedElementIds: Object.fromEntries(ids.map(id => [id, true])),
    selectedGroupIds: store.ui.selectedGroupIds ?? {}, editingGroupId: store.ui.editingGroupId ?? null };
  return { ...state, ...selectGroupsForSelectedElements(state, store.document.elements.filter(isNonDeletedElement), state, null) };
}

async function sourceDimension(store: DocumentStore, property: Property, value: number, ids = store.ui.selectedIds) {
  const scene = new Scene(structuredClone(store.document.elements)), state = sourceState(store, ids);
  const elements = scene.getSelectedElements({ selectedElementIds: state.selectedElementIds, includeBoundTextElement: false });
  if (!elements[0]) throw new Error("Oracle needs a selected element");
  const callback = (await sourceCallbacks)[elements.length === 1 ? 0 : 1]!;
  let captured = false;
  const app = { scene, state, renderEnvironment: renderEnvironment(), syncActionResult: ({ captureUpdate }: { captureUpdate: "IMMEDIATELY" }) => {
    source.scheduleAction(captureUpdate); source.commit(scene.getElementsMapIncludingDeleted(), app.state); captured = true;
  } };
  const source = new Store(app as unknown as ConstructorParameters<typeof Store>[0]), history = new History(source);
  source.onDurableIncrementEmitter.on(increment => history.record(increment.delta));
  source.scheduleAction("NEVER"); source.commit(scene.getElementsMapIncludingDeleted(), app.state);
  const bindings = {
    value: callback.value({ property, element: elements[0], elements, elementsMap: scene.getNonDeletedElementsMap(), atomicUnits: getAtomicUnits(elements, state), appState: state, scene }),
    stateRef: { current: { updatePending: true, lastUpdatedValue: "" } },
    setInputValue: () => {}, shouldKeepAspectRatio: false, property, scene, app,
    dragInputCallback: callback.change,
    setAppState: (patch: Partial<AppState>) => { Object.assign(app.state, patch); },
    SMALLEST_DELTA, deepCopyElement, CaptureUpdateAction,
  };
  const enter = new Function(...Object.keys(bindings), await sourceInputEntry)(...Object.values(bindings)) as InputEntry;
  enter(String(value), elements, state);
  const forward = structuredClone([...scene.getElementsIncludingDeleted()]);
  const apply = (result: ReturnType<History["undo"]>) => {
    if (!result) throw new Error("Expected a source numeric undo entry");
    scene.replaceAllElements([...result[0].values()]); app.state = { ...app.state, ...result[1] };
    source.scheduleAction("NEVER"); source.commit(scene.getElementsMapIncludingDeleted(), app.state);
    return structuredClone([...scene.getElementsIncludingDeleted()]);
  };
  if (!captured) return { forward, captured, displayed: bindings.value };
  const undone = apply(history.undo(scene.getElementsMapIncludingDeleted(), app.state));
  const redone = apply(history.redo(scene.getElementsMapIncludingDeleted(), app.state));
  return { forward, captured, undone, redone, displayed: bindings.value };
}

async function snapshot(store: DocumentStore) {
  const state = await store.snapshot(undefined, false);
  if (!state.document) throw new Error("Expected full state");
  return state;
}

async function compareDimension(store: DocumentStore, property: Property, value: number, ids = store.ui.selectedIds) {
  await store.execute("set_interface", { inspectorOpen: true });
  const expected = await sourceDimension(store, property, value, ids);
  expect((await snapshot(store)).ui.inspectorPosition?.[property]).toBe(expected.displayed === "Mixed" ? null : expected.displayed);
  await store.execute("set_dimension", { ids, property, value });
  expect(content(store.document.elements)).toEqual(content(expected.forward));
  if (expected.captured) {
    await store.execute("undo"); expect(content(store.document.elements)).toEqual(content(expected.undone!));
    await store.execute("redo"); expect(content(store.document.elements)).toEqual(content(expected.redone!));
  }
  return expected;
}

test("numeric dimensions keep rotated source anchors and reflow bound labels in one undo", async () => {
  for (const property of ["width", "height"] as const) {
    const rotated = new DocumentStore(parseDocument({ type: "excalidraw", futureScene: { retained: true }, elements: [
      { ...box("rotated", 400, 250), angle: Math.PI / 2, customData: { retained: [1, 2] } },
    ] }));
    try {
      await rotated.execute("select", { ids: ["rotated"] });
      const expected = await sourceDimension(rotated, property, property === "width" ? 200 : 120);
      const baseline = new DocumentStore(structuredClone(rotated.document));
      try {
        await baseline.execute("update_elements", { updates: [{ id: "rotated", fields: { [property]: property === "width" ? 200 : 120 } }] });
        expect(content(baseline.document.elements)).not.toEqual(content(expected.forward));
      } finally { baseline.dispose(); }
      await compareDimension(rotated, property, property === "width" ? 200 : 120);
      expect(rotated.document.futureScene).toEqual({ retained: true });
      expect(rotated.document.elements[0]!.customData).toEqual({ retained: [1, 2] });
    } finally { rotated.dispose(); }
  }
  const labelled = new DocumentStore(parseDocument({ type: "excalidraw", elements: [box("labelled", 100, 100, 200, 100)] }));
  try {
    await labelled.execute("add_text", { containerId: "labelled", text: "A label that wraps when its container gets narrower" });
    await labelled.execute("select", { ids: ["labelled"] });
    await compareDimension(labelled, "width", 80);
    expect(labelled.document.elements.find(isTextElement)!.width).toBeLessThan(80);
    expect(labelled.document.elements.find(element => element.id === "labelled")!.height).toBeGreaterThan(100);
  } finally { labelled.dispose(); }
});

test("single images preserve source aspect while independent multi-image dimensions round separately", async () => {
  const dataURL = createNativeCanvas(8, 4).toDataURL("image/png");
  for (const ids of [["image"], ["image", "second"]]) {
    const store = new DocumentStore(parseDocument({ type: "excalidraw", elements: [
      { id: "image", type: "image", x: 100, y: 100, width: 100, height: 50, fileId: "pixels", status: "saved", scale: [1, 1] },
      { id: "second", type: "image", x: 400, y: 100, width: 80, height: 40, fileId: "pixels", status: "saved", scale: [1, 1] },
    ], files: { pixels: { id: "pixels", mimeType: "image/png", created: 1, dataURL } } }));
    try {
      await store.execute("select", { ids });
      await compareDimension(store, "width", 200.126);
      expect(store.document.elements[0]!.width).toBe(ids.length === 1 ? 200.13 : 200);
      expect(store.document.elements[0]!.height).toBe(ids.length === 1 ? 100.065 : 50);
      if (ids.length > 1) expect(store.document.elements[1]!).toMatchObject({ width: 200, height: 40 });
      expect(String(store.document.files.pixels!.dataURL)).toBe(dataURL);
    } finally { store.dispose(); }
  }
});

test("group dimension fields use source bounds and uniformly resize bound text and sticky notes", async () => {
  for (const sticky of [false, true]) {
    const store = new DocumentStore();
    try {
      await store.execute("create_elements", { elements: [
        { ...box("first", 20, 30, 80, 60), type: sticky ? "stickynote" : "rectangle", label: { text: "Group label", fontFamily: 2 } },
        box("second", 160, 50, 80, 60),
        { ...box("unselected", 600, 50), locked: true },
      ] });
      await store.execute("group", { ids: ["first", "second"] });
      await store.execute("select", { ids: ["first", "second"] });
      await store.execute("set_interface", { inspectorOpen: true });
      const before = await snapshot(store), untouched = content(store.document.elements.filter(element => element.id === "unselected"));
      const selected = store.document.elements.filter(element => ["first", "second"].includes(element.id));
      const bounds = getCommonBounds(selected), width = Math.round((bounds[2] - bounds[0]) * 100) / 100;
      expect(before.ui.inspectorPosition?.width).toBe(width);
      await compareDimension(store, "width", width * 1.5);
      expect(content(store.document.elements.filter(element => element.id === "unselected"))).toEqual(untouched);
      expect((await snapshot(store)).ui.inspectorPosition?.width).toBeCloseTo(width * 1.5, 1);
      expect(store.document.elements.find(isTextElement)!.fontSize).toBeGreaterThan(20);
    } finally { store.dispose(); }
  }
});

test("numeric frame resizing adopts and releases source children instead of leaving clipped membership", async () => {
  for (const width of [100, 300]) {
    const store = new DocumentStore(parseDocument({ type: "excalidraw", elements: [
      { ...box("child", 150, 50, 40, 40), frameId: "frame" }, box("outside", 250, 50, 40, 40),
      { id: "frame", type: "frame", x: 0, y: 0, width: 200, height: 200 },
    ] }));
    try {
      await store.execute("select", { ids: ["frame"] });
      await compareDimension(store, "width", width);
      expect(store.document.elements.find(element => element.id === (width === 100 ? "child" : "outside"))!.frameId).toBe(width === 100 ? null : "frame");
    } finally { store.dispose(); }
  }
});

test("active flipped crops apply source dimension limits and retain original image bytes", async () => {
  const dataURL = createNativeCanvas(8, 8).toDataURL("image/png");
  for (const scale of [[1, 1], [-1, -1]]) for (const property of ["width", "height"] as const) {
    const store = new DocumentStore(parseDocument({ type: "excalidraw", elements: [
      { id: "image", type: "image", x: 100, y: 150, width: 40, height: 40, fileId: "pixels", status: "saved", scale,
        crop: { x: 2, y: 2, width: 4, height: 4, naturalWidth: 8, naturalHeight: 8 } },
    ], files: { pixels: { id: "pixels", mimeType: "image/png", created: 1, dataURL } } }));
    try {
      await store.execute("select", { ids: ["image"] });
      await store.execute("ui.key", { key: "Enter" });
      expect(store.document.appState.croppingElementId).toBe("image");
      await compareDimension(store, property, 100);
      expect(store.document.elements[0]![property]).toBe(60);
      expect(String(store.document.files.pixels!.dataURL)).toBe(dataURL);
    } finally { store.dispose(); }
  }
});

test("dimension input rounding is idempotent and explicit targets stay observable to both subscribers", async () => {
  const store = new DocumentStore(parseDocument({ type: "excalidraw", elements: [
    box("target", 20, 30, 100.004), box("selected", 300, 50, 80),
  ] }));
  try {
    await store.execute("select", { ids: ["selected"] });
    const before = structuredClone(store.document), revision = store.revision;
    await store.execute("set_dimension", { ids: ["target"], property: "width", value: 100.004 });
    expect(store.document).toEqual(before); expect(store.revision).toBe(revision);
    const first = new StateSubscription(await snapshot(store)), second = new StateSubscription(await snapshot(store));
    const source = await sourceDimension(store, "width", 100.126, ["target"]);
    await store.execute("set_dimension", { ids: ["target"], property: "width", value: 100.126 });
    expect(content(store.document.elements)).toEqual(content(source.forward));
    expect(store.ui.selectedIds).toEqual(["selected"]);
    const updated = await snapshot(store), patch = first.encode(updated).patch;
    expect(patch).toEqual(second.encode(updated).patch);
    expect(patch.document.elements.upsert.map(element => element.id)).toEqual(["target"]);
    expect(patch.layers.upsert.map(layer => layer.id)).toEqual(["target"]);
  } finally { store.dispose(); }
});

test("invalid dimension edits and frame-child selections preserve atomic state, redo and metadata limits", async () => {
  const store = new DocumentStore(parseDocument({ type: "excalidraw", elements: [
    { ...box("child", 60, 80), frameId: "frame" },
    { id: "frame", type: "frame", x: 20, y: 30, width: 260, height: 220 },
    { ...box("deleted", 500, 50), isDeleted: true },
  ] }));
  try {
    await store.execute("select", { ids: ["child"] });
    await store.execute("set_dimension", { property: "width", value: 200 }); await store.execute("undo");
    const before = structuredClone(store.document), revision = store.revision, ui = structuredClone(store.ui);
    for (const input of [
      { ids: ["child", "missing"], property: "width", value: 300 },
      { ids: ["child", "deleted"], property: "height", value: 300 },
      { ids: ["child"], property: "x", value: 300 },
      { ids: ["child"], property: "width", value: Infinity },
      { ids: ["frame", "child"], property: "width", value: 300 },
    ]) await expect(store.execute("set_dimension", input)).rejects.toThrow();
    await expect(store.execute("batch", { commands: [
      { method: "set_dimension", params: { ids: ["frame"], property: "width", value: 300 } },
      { method: "set_dimension", params: { ids: ["missing"], property: "height", value: 300 } },
    ] })).rejects.toThrow();
    expect(store.document).toEqual(before); expect(store.revision).toBe(revision); expect(store.ui).toEqual(ui);
    await store.execute("set_dimension", { ids: [], property: "width", value: 300 }); expect(store.revision).toBe(revision);
    await store.execute("redo"); expect(store.document.elements.find(element => element.id === "child")!.width).toBe(200);
  } finally { store.dispose(); }
  const exhausted = new DocumentStore(parseDocument({ type: "excalidraw", elements: [
    { ...box("target", 20, 30), index: "a0", version: Number.MAX_SAFE_INTEGER },
  ] }));
  try {
    const before = structuredClone(exhausted.document), revision = exhausted.revision;
    await expect(exhausted.execute("set_dimension", { ids: ["target"], property: "width", value: 300 })).rejects.toMatchObject({ code: "VERSION_EXHAUSTED" });
    expect(exhausted.document).toEqual(before); expect(exhausted.revision).toBe(revision);
    expect(semanticDocumentHash(exhausted.document)).toBe(semanticDocumentHash(before));
  } finally { exhausted.dispose(); }
});

test("degenerate group dimensions reject non-finite source output atomically and leave valid edits usable", async () => {
  const store = new DocumentStore();
  try {
    await store.execute("create_elements", { elements: [
      { id: "first", type: "line", x: 0, y: 10, points: [[0, 0], [100, 0]], groupIds: ["flat"], roughness: 0 },
      { id: "second", type: "line", x: 150, y: 10, points: [[0, 0], [100, 0]], groupIds: ["flat"], roughness: 0 },
      box("healthy", 500, 100),
    ] });
    await store.execute("set_dimension", { ids: ["healthy"], property: "height", value: 80 });
    await store.execute("undo");
    await store.execute("select", { ids: ["first", "second"] });
    const before = structuredClone(await snapshot(store)), hash = semanticDocumentHash(store.document);
    await expect(store.execute("set_dimension", { property: "width", value: 300 })).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    const after = await snapshot(store);
    expect(after.document).toEqual(before.document); expect(after.ui).toEqual(before.ui);
    expect(after.revision).toBe(before.revision); expect(after.dirty).toBe(before.dirty);
    expect(after.canUndo).toBe(before.canUndo); expect(after.canRedo).toBe(true);
    expect(semanticDocumentHash(store.document)).toBe(hash);
    await store.execute("redo");
    expect(store.document.elements.find(element => element.id === "healthy")!.height).toBe(80);
    await store.execute("set_dimension", { ids: ["healthy"], property: "width", value: 120 });
    expect(store.document.elements.find(element => element.id === "healthy")!.width).toBe(120);
  } finally { store.dispose(); }
});
