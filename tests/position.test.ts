import { expect, test } from "bun:test";
import ts from "typescript";
import { clamp, pointFrom, pointRotateRads } from "@excalidraw/math";
import { getAtomicUnits, getElementsInAtomicUnit, isPropertyEditable, moveElement } from "@excalidraw/excalidraw/components/Stats/utils";
import { selectGroupsForSelectedElements } from "@excalidraw/excalidraw/components/App.selection";
import { History } from "@excalidraw/history";
import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { semanticDocumentHash } from "../engine/history";
import { InspectorPosition } from "../engine/position";
import { createNativeCanvas, getCommonBounds, getDefaultAppState, getUncroppedWidthAndHeight, isImageElement, isNonDeletedElement, isTextElement, renderEnvironment, Scene, Store } from "../engine/upstream";
import type { AppState, ElementsMap, ExcalidrawElement, NonDeletedExcalidrawElement } from "../engine/upstream";

type SourceChange = (input: {
  nextValue: number; property: "x" | "y"; scene: Scene; originalElements: readonly NonDeletedExcalidrawElement[];
  originalElementsMap: ElementsMap; originalAppState: AppState; app: { state: AppState; renderEnvironment: ReturnType<typeof renderEnvironment> };
}) => void;

// Run the pinned callbacks themselves, without the native position orchestration.
const callbacks = Promise.all(["Position", "MultiPosition"].map(async name => {
  const text = await Bun.file(new URL(`../upstream/excalidraw/packages/excalidraw/components/Stats/${name}.tsx`, import.meta.url)).text();
  const file = ts.createSourceFile(`${name}.tsx`, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const declarations = file.statements.filter(ts.isVariableStatement).flatMap(statement => [...statement.declarationList.declarations]);
  const body = ["moveGroupTo", "handlePositionChange"].flatMap(symbol => {
    const matches = declarations.filter(declaration => declaration.name.getText(file) === symbol);
    if (!matches.length && symbol === "moveGroupTo" && name === "Position") return [];
    if (matches.length !== 1) throw new Error(`Pinned ${name}.${symbol} changed`);
    return [`const ${matches[0]!.getText(file)};`];
  }).join("\n");
  const dependencies = { clamp, pointFrom, pointRotateRads, getUncroppedWidthAndHeight, isImageElement, getAtomicUnits, getElementsInAtomicUnit, getCommonBounds, isTextElement, isPropertyEditable, moveElement };
  const compiled = new Bun.Transpiler({ loader: "tsx" }).transformSync(`${body}\nreturn handlePositionChange;`);
  return new Function(...Object.keys(dependencies), compiled)(...Object.values(dependencies)) as SourceChange;
}));

const content = (elements: readonly ExcalidrawElement[]) => elements.map(({ version: _version, versionNonce: _nonce, updated: _updated, ...element }) => element);
function sourceState(store: DocumentStore, ids = store.ui.selectedIds): AppState {
  const state: AppState = { ...getDefaultAppState(), ...store.document.appState,
    width: store.ui.width, height: store.ui.height, offsetLeft: 0, offsetTop: 0,
    selectedElementIds: Object.fromEntries(ids.map(id => [id, true])),
    selectedGroupIds: store.ui.selectedGroupIds ?? {}, editingGroupId: store.ui.editingGroupId ?? null };
  return { ...state, ...selectGroupsForSelectedElements(state, store.document.elements.filter(isNonDeletedElement), state, null) };
}
async function sourcePosition(store: DocumentStore, property: "x" | "y", value: number, ids = store.ui.selectedIds, withHistory = false) {
  const scene = new Scene(structuredClone(store.document.elements)), originalMap = structuredClone(scene.getNonDeletedElementsMap());
  const state = sourceState(store, ids), originals = scene.getSelectedElements({ selectedElementIds: state.selectedElementIds, includeBoundTextElement: false }).map(element => originalMap.get(element.id)!);
  const callback = (await callbacks)[originals.length === 1 ? 0 : 1]!;
  const app = { scene, state, renderEnvironment: renderEnvironment() };
  const source = new Store(app as unknown as ConstructorParameters<typeof Store>[0]), history = new History(source);
  source.onDurableIncrementEmitter.on(increment => history.record(increment.delta));
  const commit = (action: "IMMEDIATELY" | "NEVER") => { source.scheduleAction(action); source.commit(scene.getElementsMapIncludingDeleted(), app.state); };
  if (withHistory) commit("NEVER");
  callback({ nextValue: value, property, scene, originalElements: originals, originalElementsMap: originalMap, originalAppState: state, app });
  const forward = structuredClone([...scene.getElementsIncludingDeleted()]);
  if (!withHistory) return { forward };
  commit("IMMEDIATELY");
  const apply = (result: ReturnType<History["undo"]>) => {
    if (!result) throw new Error("Expected source history entry");
    scene.replaceAllElements([...result[0].values()]); app.state = { ...app.state, ...result[1] }; commit("NEVER");
    return structuredClone([...scene.getElementsIncludingDeleted()]);
  };
  const undone = apply(history.undo(scene.getElementsMapIncludingDeleted(), app.state));
  const redone = apply(history.redo(scene.getElementsMapIncludingDeleted(), app.state));
  return { forward, undone, redone };
}

test("numeric frame coordinates move children, labels and external-bound arrows exactly like source, with one undo", async () => {
  for (const property of ["x", "y"] as const) {
    const store = new DocumentStore(parseDocument({ type: "excalidraw", futureScene: { retained: true }, elements: [
      { id: "inside", type: "rectangle", x: 60, y: 80, width: 80, height: 60, frameId: "frame" },
      { id: "frame", type: "frame", x: 20, y: 30, width: 260, height: 220 },
      { id: "external", type: "rectangle", x: 500, y: 100, width: 100, height: 80 },
      { id: "deleted", type: "rectangle", x: 60, y: 160, width: 40, height: 40, frameId: "frame", isDeleted: true },
    ] }));
    try {
      await store.execute("add_text", { containerId: "inside", text: "Inside" });
      const { arrowId } = await store.execute("connect", { fromId: "inside", toId: "external", label: "Across frame" }) as { arrowId: string };
      await store.execute("update_elements", { updates: store.document.elements.filter(element => element.id === arrowId || "containerId" in element && element.containerId === arrowId).map(element => ({ id: element.id, fields: { frameId: "frame" } })) });
      await store.execute("select", { ids: ["frame"] });
      const before = content(store.document.elements), source = await sourcePosition(store, property, 120, undefined, true), expected = content(source.forward);
      const baseline = new DocumentStore(structuredClone(store.document));
      try {
        await baseline.execute("update_elements", { updates: [{ id: "frame", fields: { [property]: 120 } }] });
        expect(content(baseline.document.elements)).not.toEqual(expected);
        expect(baseline.document.elements.find(element => element.id === "inside")?.[property]).toBe(property === "x" ? 60 : 80);
      } finally { baseline.dispose(); }
      await store.execute("set_position", { property, value: 120 });
      expect(content(store.document.elements)).toEqual(expected);
      expect(store.document.elements.find(element => element.id === "inside")?.[property]).toBe(property === "x" ? 160 : 170);
      expect(content(store.document.elements.filter(element => ["external", "deleted"].includes(element.id)))).toEqual(before.filter(element => ["external", "deleted"].includes(element.id)));
      await store.execute("undo"); expect(content(store.document.elements)).toEqual(content(source.undone!));
      await store.execute("redo"); expect(content(store.document.elements)).toEqual(content(source.redone!));
    } finally { store.dispose(); }
  }
});

test("numeric coordinates match source rotated corners, group bounds and independent mixed selection", async () => {
  for (const ids of [["rotated"], ["first", "second"], ["rotated", "loose"], ["first", "second", "rotated"]]) {
    for (const property of ["x", "y"] as const) {
      const store = new DocumentStore(parseDocument({ type: "excalidraw", elements: [
        { id: "first", type: "rectangle", x: 20, y: 30, width: 80, height: 60, groupIds: ["group"] },
        { id: "second", type: "rectangle", x: 160, y: 50, width: 80, height: 60, groupIds: ["group"] },
        { id: "rotated", type: "rectangle", x: 300, y: 100, width: 100, height: 60, angle: 0.6 },
        { id: "loose", type: "ellipse", x: 500, y: 160, width: 80, height: 60 },
      ] }));
      try {
        await store.execute("select", { ids });
        await store.execute("set_interface", { inspectorOpen: true });
        const before = content(store.document.elements), expected = content((await sourcePosition(store, property, 250)).forward);
        await store.execute("set_position", { ids, property, value: 250 });
        expect(content(store.document.elements)).toEqual(expected);
        const snapshot = await store.snapshot();
        if (!("ui" in snapshot) || !snapshot.ui) throw new Error("Expected a full snapshot");
        expect(snapshot.ui.inspectorPosition?.[property]).toBe(250);
        if (ids.includes("first")) expect(store.document.elements[1]!.x - store.document.elements[0]!.x).toBe(140);
        await store.execute("undo"); expect(content(store.document.elements)).toEqual(before);
        await store.execute("redo"); expect(content(store.document.elements)).toEqual(expected);
      } finally { store.dispose(); }
    }
  }
});

test("active image X/Y edits use source crop coordinates, clamping and flip rules without moving its box", async () => {
  const canvas = createNativeCanvas(8, 8);
  for (const scale of [[1, 1], [-1, -1]]) for (const property of ["x", "y"] as const) {
    const store = new DocumentStore(parseDocument({ type: "excalidraw", elements: [
      { id: "image", type: "image", x: 100, y: 150, width: 40, height: 40, fileId: "pixels", status: "saved", scale,
        crop: { x: 2, y: 2, width: 4, height: 4, naturalWidth: 8, naturalHeight: 8 } },
    ], files: { pixels: { id: "pixels", mimeType: "image/png", created: 1, dataURL: canvas.toDataURL("image/png") } } }));
    try {
      await store.execute("select", { ids: ["image"] });
      await store.execute("ui.key", { key: "Enter" });
      expect(store.document.appState.croppingElementId).toBe("image");
      const before = content(store.document.elements), expected = content((await sourcePosition(store, property, 100)).forward);
      await store.execute("set_position", { property, value: 100 });
      expect(content(store.document.elements)).toEqual(expected);
      expect(store.document.elements[0]).toMatchObject({ x: 100, y: 150, width: 40, height: 40 });
      await store.execute("undo"); expect(content(store.document.elements)).toEqual(before);
      await store.execute("redo"); expect(content(store.document.elements)).toEqual(expected);
    } finally { store.dispose(); }
  }
});

test("group coordinates include implicitly selected arrow labels in source bounds without moving labels twice", async () => {
  const store = new DocumentStore();
  try {
    await store.execute("create_elements", { elements: [
      { id: "arrow", type: "arrow", x: 200, y: 100, width: 100, height: 0, points: [[0, 0], [100, 0]] },
      { id: "rectangle", type: "rectangle", x: 500, y: 100, width: 100, height: 60 },
    ] });
    await store.execute("add_text", { containerId: "arrow", text: "A long arrow label extending beyond the arrow" });
    await store.execute("group", { ids: ["arrow", "rectangle"] });
    await store.execute("select", { ids: ["arrow", "rectangle"] });
    await store.execute("set_interface", { inspectorOpen: true });
    const source = await sourcePosition(store, "x", 250, undefined, true), before = await store.snapshot();
    if (!("ui" in before) || !before.ui) throw new Error("Expected a full snapshot");
    await store.execute("set_position", { ids: ["arrow", "rectangle"], property: "x", value: 250 });
    expect(content(store.document.elements)).toEqual(content(source.forward));
    const after = await store.snapshot();
    if (!("ui" in after) || !after.ui) throw new Error("Expected a full snapshot");
    expect(after.ui.inspectorPosition?.x).toBe(250);
    expect(after.ui.inspectorPosition?.y).toBe(before.ui.inspectorPosition?.y);
    await store.execute("undo"); expect(content(store.document.elements)).toEqual(content(source.undone!));
    await store.execute("redo"); expect(content(store.document.elements)).toEqual(content(source.redone!));
  } finally { store.dispose(); }
});

test("numeric targets validate atomically and failed batches preserve selection, revisions and redo", async () => {
  const store = new DocumentStore(parseDocument({ type: "excalidraw", elements: [
    { id: "first", type: "rectangle", x: 20, y: 30, width: 80, height: 60 },
    { id: "deleted", type: "rectangle", x: 160, y: 50, width: 80, height: 60, isDeleted: true },
  ] }));
  try {
    await store.execute("select", { ids: ["first"] });
    await store.execute("set_position", { property: "x", value: 100 });
    await store.execute("undo");
    const hash = semanticDocumentHash(store.document), revision = store.revision, selection = [...store.ui.selectedIds];
    for (const input of [
      { ids: ["first", "missing"], property: "x", value: 200 },
      { ids: ["first", "deleted"], property: "y", value: 200 },
      { ids: ["first"], property: "width", value: 200 },
      { ids: ["first"], property: "x", value: Infinity },
    ]) await expect(store.execute("set_position", input)).rejects.toThrow();
    await expect(store.execute("batch", { commands: [{ method: "set_position", params: { property: "x", value: 300 } }, { method: "set_position", params: { ids: ["missing"], property: "y", value: 300 } }] })).rejects.toThrow();
    expect(semanticDocumentHash(store.document)).toBe(hash); expect(store.revision).toBe(revision); expect(store.ui.selectedIds).toEqual(selection);
    await store.execute("set_position", { ids: [], property: "y", value: 300 }); expect(store.revision).toBe(revision);
    await store.execute("redo"); expect(store.document.elements.find(isNonDeletedElement)).toMatchObject({ x: 100, y: 30 });
  } finally { store.dispose(); }
});

test("the source's unavailable frame-and-child numeric selection rejects without partial movement", async () => {
  const store = new DocumentStore(parseDocument({ type: "excalidraw", elements: [
    { id: "child", type: "rectangle", x: 60, y: 80, width: 80, height: 60, frameId: "frame" },
    { id: "frame", type: "frame", x: 20, y: 30, width: 260, height: 220 },
  ] }));
  try {
    await store.execute("select", { ids: ["frame", "child"] });
    await store.execute("set_interface", { inspectorOpen: true });
    const before = semanticDocumentHash(store.document), revision = store.revision, snapshot = await store.snapshot();
    if (!("ui" in snapshot) || !snapshot.ui) throw new Error("Expected a full snapshot");
    expect(snapshot.ui.inspectorPosition).toBeNull();
    await expect(store.execute("set_position", { property: "x", value: 200 })).rejects.toThrow("frame and its children");
    await expect(store.execute("batch", { commands: [
      { method: "set_position", params: { ids: ["frame"], property: "x", value: 200 } },
      { method: "set_position", params: { ids: ["frame", "child"], property: "y", value: 200 } },
    ] })).rejects.toThrow("frame and its children");
    expect(semanticDocumentHash(store.document)).toBe(before); expect(store.revision).toBe(revision);
  } finally { store.dispose(); }
});

test("inspector memo reuses viewport reads and invalidates selection, group state and same-version replacements", () => {
  const elements = parseDocument({ type: "excalidraw", elements: [
    { id: "first", type: "rectangle", x: 20, y: 30, width: 80, height: 60, groupIds: ["group"] },
    { id: "second", type: "rectangle", x: 160, y: 50, width: 80, height: 60, groupIds: ["group"] },
  ] }).elements;
  const scene = new Scene(elements), memo = new InspectorPosition(), map = scene.getNonDeletedElementsMap();
  const state: AppState = { ...getDefaultAppState(), width: 1280, height: 800, offsetLeft: 0, offsetTop: 0, selectedGroupIds: { group: true } };
  const original = memo.read(elements, map, state);
  expect(original).toEqual({ x: 20, y: 30, width: 220, height: 80 });
  expect(memo.read([...elements], map, { ...state, scrollX: 400, selectedGroupIds: { group: true } })).toBe(original);
  expect(memo.read(elements, map, { ...state, selectedGroupIds: {} })).toEqual({ x: null, y: null, width: null, height: null });
  expect(memo.read(elements.slice(1), map, state)).toEqual({ x: 160, y: 50, width: 80, height: 60 });
  const replacement = elements.map(element => ({ ...element, x: element.x + 100 }));
  expect(memo.read(replacement, new Map(replacement.map(element => [element.id, element])), state)).toEqual({ x: 120, y: 30, width: 220, height: 80 });
});

test("inspector snapshots invalidate in-place geometry changes and history while reusing pan-only values", async () => {
  const store = new DocumentStore(parseDocument({ type: "excalidraw", elements: [
    { id: "rectangle", type: "rectangle", x: 20, y: 30, width: 80, height: 60 },
  ] }));
  const read = async () => {
    const snapshot = await store.snapshot();
    if (!("ui" in snapshot) || !snapshot.ui) throw new Error("Expected a full snapshot");
    return snapshot.ui.inspectorPosition;
  };
  try {
    await store.execute("select", { ids: ["rectangle"] });
    const original = await read();
    await store.execute("set_viewport", { scrollX: 100, scrollY: 40, zoom: 2 });
    expect(await read()).toBe(original);
    await store.execute("set_position", { property: "x", value: 150 });
    expect(await read()).toEqual({ x: 150, y: 30, width: 80, height: 60 });
    await store.execute("update_elements", { updates: [{ id: "rectangle", fields: { angle: Math.PI / 2 } }] });
    expect(await read()).toEqual({ x: 220, y: 20, width: 80, height: 60 });
    await store.execute("undo"); expect(await read()).toEqual({ x: 150, y: 30, width: 80, height: 60 });
    await store.execute("undo"); expect(await read()).toEqual(original);
    await store.execute("redo"); expect(await read()).toEqual({ x: 150, y: 30, width: 80, height: 60 });
  } finally { store.dispose(); }
});

test("inspector memo switches crop coordinates and observes in-place crop updates", () => {
  const { elements } = parseDocument({ type: "excalidraw", elements: [
    { id: "image", type: "image", x: 100, y: 150, width: 40, height: 40, fileId: "pixels", status: "saved", scale: [1, 1],
      crop: { x: 1, y: 2, width: 2, height: 2, naturalWidth: 4, naturalHeight: 4 } },
  ] });
  const image = elements[0];
  if (!image || !isImageElement(image) || !image.crop) throw new Error("Expected a cropped image");
  const scene = new Scene(elements), memo = new InspectorPosition(), map = scene.getNonDeletedElementsMap();
  const state: AppState = { ...getDefaultAppState(), width: 1280, height: 800, offsetLeft: 0, offsetTop: 0 };
  expect(memo.read(elements, map, state)).toEqual({ x: 100, y: 150, width: 40, height: 40 });
  const cropState = { ...state, croppingElementId: "image" };
  expect(memo.read(elements, map, cropState)).toEqual({ x: 20, y: 40, width: 40, height: 40 });
  scene.mutateElement(image, { crop: { ...image.crop, x: 2, y: 0 } });
  expect(memo.read(elements, map, cropState)).toEqual({ x: 40, y: 0, width: 40, height: 40 });
  expect(memo.read(elements, map, state)).toEqual({ x: 100, y: 150, width: 40, height: 40 });
});

test("shared inspector disclosure defers group positions and preserves document, dirty state and redo", async () => {
  const store = new DocumentStore(parseDocument({ type: "excalidraw", futureScene: { retained: true }, elements: [
    { id: "first", type: "rectangle", x: 20, y: 30, width: 80, height: 60, groupIds: ["group"] },
    { id: "second", type: "rectangle", x: 160, y: 50, width: 80, height: 60, groupIds: ["group"] },
  ] }));
  const native = { clientId: "native" }, cli = { clientId: "cli" };
  try {
    await store.execute("select", { ids: ["first", "second"] });
    await store.execute("set_position", { property: "x", value: 300 });
    await store.execute("undo");
    const document = structuredClone(store.document), before = await store.snapshot();
    if (!("ui" in before) || !before.ui) throw new Error("Expected a full snapshot");
    expect(before.ui.inspectorOpen).toBe(false);
    expect(before.ui.inspectorPosition).toBeNull();
    expect(before.canRedo).toBe(true);
    await store.execute("set_interface", { inspectorOpen: true }, native);
    expect(await store.execute("get_state", {}, cli)).toMatchObject({ ui: { inspectorOpen: true, inspectorPosition: { x: 20, y: 30 } }, dirty: before.dirty, canUndo: before.canUndo, canRedo: true });
    const revision = store.revision;
    await store.execute("set_interface", { inspectorOpen: true }, cli);
    expect(store.revision).toBe(revision);
    await store.execute("set_interface", { inspectorOpen: false }, cli);
    expect(await store.execute("get_state", {}, native)).toMatchObject({ ui: { inspectorOpen: false, inspectorPosition: null }, dirty: before.dirty, canUndo: before.canUndo, canRedo: true });
    expect(store.document).toEqual(document);
    await store.execute("redo");
    await store.execute("set_interface", { inspectorOpen: true }, native);
    expect(await store.execute("get_state", {}, cli)).toMatchObject({ ui: { inspectorOpen: true, inspectorPosition: { x: 300, y: 30 } } });
    for (const mode of [{ viewMode: true }, { viewMode: false, zenMode: true }]) {
      await store.execute("set_interface", mode);
      await store.execute("select", { ids: ["first", "second"] });
      expect(await store.execute("get_state")).toMatchObject({ ui: { inspectorOpen: true, inspectorPosition: null } });
    }
    await store.execute("set_interface", { zenMode: false });
    expect(await store.execute("get_state")).toMatchObject({ ui: { inspectorOpen: true, inspectorPosition: { x: 300, y: 30 } } });
  } finally { store.dispose(); }
});
