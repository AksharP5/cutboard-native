import { afterEach, expect, test } from "bun:test";
import { getShapeActionPredicates } from "@excalidraw/excalidraw/components/shapeActionPredicates";
import { getFormValue } from "@excalidraw/excalidraw/actions/actionProperties";
import { actionGroup, actionUngroup } from "@excalidraw/excalidraw/actions/actionGroup";
import { ROUNDNESS } from "@excalidraw/common";
import { NativeActionSession } from "../engine/actions";
import { DocumentStore } from "../engine/document";
import { commandSchemas, elementFieldsSchema } from "../engine/protocol";
import { Scene, convertToExcalidrawElements, createNativeCanvas, getDefaultAppState, getTargetElements, isNonDeletedElement, showSelectedShapeActions, type AppState } from "../engine/upstream";

const stores: DocumentStore[] = [];
afterEach(() => { for (const store of stores.splice(0)) store.dispose(); });
function document(value?: ConstructorParameters<typeof DocumentStore>[0]) { const store = new DocumentStore(value); stores.push(store); return store; }
async function snapshot(store: DocumentStore) {
  const result = await store.snapshot();
  if (!result.ui) throw new Error("Expected a complete document snapshot");
  return result;
}
type Snapshot = Awaited<ReturnType<typeof snapshot>>;
function sourceActions(value: Snapshot, override: Partial<AppState> = {}) {
  const defaults = getDefaultAppState(), elements = value.document.elements;
  const scene = new Scene(elements, { skipValidation: true }), map = scene.getNonDeletedElementsMap();
  const editingText = elements.find(element => element.id === value.ui.editingTextId);
  const style = elementFieldsSchema.parse(value.ui.style);
  const state: AppState = {
    ...defaults, ...value.document.appState,
    width: value.ui.width, height: value.ui.height, offsetLeft: 0, offsetTop: 0,
    activeTool: { ...defaults.activeTool, ...value.document.appState.activeTool, type: commandSchemas.set_tool.shape.tool.parse(value.ui.tool), customType: null, locked: value.ui.toolLocked },
    selectedElementIds: Object.fromEntries(value.ui.selectedIds.map(id => [id, true as const])),
    selectedGroupIds: value.ui.selectedGroupIds ?? defaults.selectedGroupIds,
    editingGroupId: value.ui.editingGroupId ?? null,
    editingTextElement: editingText?.type === "text" && isNonDeletedElement(editingText) ? editingText : null,
    currentItemBackgroundColor: style.backgroundColor ?? defaults.currentItemBackgroundColor,
    currentItemOpacity: style.opacity ?? defaults.currentItemOpacity,
    ...override,
  };
  const targets = getTargetElements(map, state), app = new NativeActionSession().forScene(scene, state);
  const opacity = getFormValue<number | null>(elements, app, element => element.opacity, true, hasSelection => hasSelection ? null : state.currentItemOpacity);
  const predicates = getShapeActionPredicates(state, targets, map, app);
  return { visible: showSelectedShapeActions(state, scene.getNonDeletedElements()),
    predicates, targets,
    grouping: {
      group: predicates.showExtraActions && actionGroup.predicate(elements, state, {} as Parameters<typeof actionGroup.predicate>[2], app),
      ungroup: predicates.showExtraActions && actionUngroup.predicate(elements, state),
    },
    opacity: { opacityValue: opacity ?? state.currentItemOpacity, opacityHasCommonValue: opacity !== null } };
}
async function matchesSource(store: DocumentStore) {
  const value = await snapshot(store), expected = sourceActions(value);
  expect(value.ui.shapeActions).toEqual({ visible: expected.visible, ...expected.predicates, ...expected.grouping, ...expected.opacity });
  return { value, targets: expected.targets };
}

test("empty document property panels follow actual source tool visibility and fill relevance", async () => {
  const store = document();
  for (const tool of ["selection", "lasso", "eraser", "hand", "laser", "rectangle", "ellipse", "text", "arrow", "freedraw"] as const) {
    await store.execute("set_tool", { tool });
    const { value } = await matchesSource(store);
    expect(value.ui.shapeActions.visible, tool).toBe(!["selection", "lasso", "eraser", "hand", "laser"].includes(tool));
  }
  await store.execute("set_tool", { tool: "rectangle" });
  expect((await matchesSource(store)).value.ui.shapeActions.fill).toBe(false);
  await store.execute("set_style", { style: { backgroundColor: "#ff0000" } });
  expect((await matchesSource(store)).value.ui.shapeActions.fill).toBe(true);
  expect((await snapshot(store)).document.elements).toHaveLength(0);
});

test("selected shape controls match source predicates for transparent and filled shapes, images, frames, text and bindings", async () => {
  const store = document();
  await store.execute("create_elements", { elements: [
    { id: "transparent", type: "rectangle", x: 0, y: 0, width: 180, height: 100 },
    { id: "filled", type: "rectangle", x: 200, y: 0, width: 180, height: 100, backgroundColor: "#ff0000" },
    { id: "frame", type: "frame", x: 500, y: 150, width: 180, height: 100, children: [] },
    { id: "text", type: "text", x: 100, y: 150, text: "Text" },
    { id: "arrow", type: "arrow", x: 200, y: 150, width: 180, height: 0 },
    { id: "bound", type: "rectangle", x: 0, y: 300, width: 180, height: 100, label: { text: "Bound label" } },
  ] });
  await store.execute("paste_image", { data: createNativeCanvas(2, 2).toBuffer("image/png").toString("base64"), mimeType: "image/png", x: 0, y: 150 });
  const imageId = store.document.elements.find(element => element.type === "image")!.id;
  const before = structuredClone(store.document);
  for (const id of ["transparent", "filled", imageId, "frame", "text", "arrow", "bound"]) {
    await store.execute("select", { ids: [id] });
    const { value, targets } = await matchesSource(store), flags = value.ui.shapeActions;
    expect(flags.visible, id).toBe(true);
    if (id === "transparent" || id === "filled") expect(flags.fill).toBe(id === "filled");
    if (id === imageId) { expect(flags.strokeColor).toBe(false); expect(flags.backgroundColor).toBe(false); expect(flags.cropEditor).toBe(true); }
    if (id === "frame") { expect(flags.strokeColor).toBe(false); expect(flags.fill).toBe(false); expect(flags.opacity).toBe(true); }
    if (id === "text") { expect(flags.text).toBe(true); expect(flags.textAlign).toBe(true); expect(flags.verticalAlign).toBe(false); }
    if (id === "arrow") { expect(flags.arrowType).toBe(true); expect(flags.arrowheads).toBe(true); expect(flags.lineEditor).toBe(true); }
    if (id === "bound") { expect(targets).toHaveLength(2); expect(flags.verticalAlign).toBe(true); expect(flags.align).toBe(false); }
  }
  await store.execute("select", { ids: ["transparent", "text", "arrow"] });
  const mixed = (await matchesSource(store)).value.ui.shapeActions;
  expect(mixed.align).toBe(true); expect(mixed.distribute).toBe(true); expect(mixed.text).toBe(true); expect(mixed.arrowheads).toBe(true);
  expect(store.document.elements).toEqual(before.elements);
});

test("drawing and text-edit sessions use actual source targets without mutating canonical state on snapshot", async () => {
  const store = document();
  await store.execute("create_elements", { elements: [{ id: "bound", type: "rectangle", x: 0, y: 0, width: 180, height: 100, label: { text: "Label" } }] });
  const before = structuredClone(store.document);
  const session = await store.execute("begin_text_edit", { id: "bound" }) as { sessionId: string; elementId: string };
  const editing = await matchesSource(store);
  expect(editing.targets.map(element => element.id)).toEqual([session.elementId]);
  expect(editing.value.ui.shapeActions.text).toBe(true); expect(editing.value.ui.shapeActions.showExtraActions).toBe(false);
  await store.execute("finish_text_edit", { sessionId: session.sessionId, cancel: true });
  expect(store.document.elements).toEqual(before.elements);
  await store.execute("set_tool", { tool: "rectangle" });
  await store.execute("ui.pointer", { phase: "down", x: 250, y: 150 });
  await store.execute("ui.pointer", { phase: "move", x: 330, y: 210 });
  const during = structuredClone(store.document), drawing = await snapshot(store);
  const draft = drawing.document.elements.find(element => !before.elements.some(original => original.id === element.id) && isNonDeletedElement(element));
  if (!draft || !isNonDeletedElement(draft) || draft.type === "selection") throw new Error("Expected a live pointer-created draft");
  const expected = sourceActions(drawing, { newElement: draft });
  expect(drawing.ui.shapeActions).toEqual({ visible: expected.visible, ...expected.predicates, ...expected.grouping, ...expected.opacity });
  expect(expected.targets.map(element => element.id)).toEqual([draft.id]);
  expect(drawing.ui.shapeActions.showExtraActions).toBe(false);
  expect(store.document).toEqual(during);
  await store.execute("cancel_gesture");
});

test("view and link selection hide panels while zen visibility retains the source presentation boundary", async () => {
  const store = document();
  await store.execute("create_elements", { elements: [{ id: "shape", type: "rectangle", x: 0, y: 0, width: 100, height: 80 }] });
  await store.execute("select", { ids: ["shape"] });
  await store.execute("set_interface", { viewMode: true });
  expect((await matchesSource(store)).value.ui.shapeActions.visible).toBe(false);
  await store.execute("set_interface", { viewMode: false, zenMode: true });
  await store.execute("select", { ids: ["shape"] });
  expect((await matchesSource(store)).value.ui.shapeActions.visible).toBe(true);
  await store.execute("set_interface", { zenMode: false });
  // Link selection requires a document path, but opening the panel performs no file I/O.
  store.filePath = "/tmp/cutboard-shape-actions-unwritten.excalidraw";
  await store.execute("run_action", { name: "linkToElement" });
  expect((await matchesSource(store)).value.ui.shapeActions.visible).toBe(false);
  await store.execute("cancel_element_link");
});

test("bucket fill exposes its source full-panel controls and snapshots preserve redo and style defaults", async () => {
  const store = document();
  await store.execute("create_elements", { elements: [{ id: "undoable", type: "rectangle", x: 0, y: 0, width: 100, height: 80 }] });
  await store.execute("undo");
  await store.execute("set_tool", { tool: "bucketfill" });
  const before = structuredClone(store.document), first = await snapshot(store);
  expect(first.ui.shapeActions.visible).toBe(sourceActions(first).visible);
  expect(first.ui.style.startArrowhead).toBe(getDefaultAppState().currentItemStartArrowhead);
  expect(first.ui.style.endArrowhead).toBe(getDefaultAppState().currentItemEndArrowhead);
  const { opacityValue: _opacityValue, opacityHasCommonValue: _opacityHasCommonValue, ...flags } = first.ui.shapeActions;
  expect(Object.entries(flags).filter(([, shown]) => shown).map(([key]) => key).sort())
    .toEqual(["backgroundColor", "fill", "opacity", "visible"]);
  const second = await snapshot(store);
  expect(second.document).toEqual(before); expect(second.canUndo).toBe(first.canUndo); expect(second.canRedo).toBe(true); expect(second.dirty).toBe(false);
  await store.execute("set_tool", { tool: "freedraw" });
  expect((await matchesSource(store)).value.ui.style.strokeVariability).toBe(getDefaultAppState().currentItemStrokeVariability);
  await store.execute("run_action", { name: "changeFreedrawMode", data: "variable" });
  const internalStyle = structuredClone(store.ui.style), value = (await matchesSource(store)).value;
  expect(value.ui.style.strokeVariability).toBe("variable"); expect(store.ui.style).toEqual(internalStyle);
  expect(Object.hasOwn(store.ui.style, "strokeVariability")).toBe(false);
  await store.execute("run_action", { name: "changeRoundness", data: "round" });
  expect((await matchesSource(store)).value.ui.style.roundness).toBe("round");
});

test("initial roundness controls and new shapes use the effective source default without changing snapshot state", async () => {
  const store = document(), before = structuredClone(store.document), style = structuredClone(store.ui.style);
  const initial = await snapshot(store), setting = getDefaultAppState().currentItemRoundness;
  expect(initial.ui.style.roundness).toBe(setting);
  expect(store.ui.style).toEqual(style); expect(store.document).toEqual(before);
  expect(initial.dirty).toBe(false); expect(initial.canUndo).toBe(false);
  await store.execute("set_tool", { tool: "rectangle" });
  for (const [phase, x, y] of [["down", 200, 200], ["move", 320, 280], ["up", 320, 280]] as const) await store.execute("ui.pointer", { phase, x, y });
  expect(store.document.elements[0]?.roundness).toEqual(setting === "round" ? { type: ROUNDNESS.ADAPTIVE_RADIUS } : null);
  await store.execute("create_elements", { elements: [{ id: "line", type: "line", x: 450, y: 200, points: [[0, 0], [80, 50], [160, 0]] }] });
  expect(store.document.elements.find(element => element.id === "line")?.roundness).toEqual(setting === "round" ? { type: ROUNDNESS.PROPORTIONAL_RADIUS } : null);
});

test("loaded roundness settings and explicit sharp or null overrides preserve existing drawing geometry", async () => {
  for (const setting of ["round", "sharp"] as const) {
    const elements = convertToExcalidrawElements([{ id: "existing", type: "rectangle", x: 0, y: 0, width: 80, height: 60, roundness: null }], { regenerateIds: false });
    const store = document({ type: "excalidraw", version: 2, source: "roundness-regression", elements, files: {}, appState: { currentItemRoundness: setting } });
    const existing = structuredClone(store.document.elements[0]);
    expect((await snapshot(store)).ui.style.roundness).toBe(setting);
    await store.execute("create_elements", { elements: [
      { id: "default", type: "rectangle", x: 200, y: 0, width: 80, height: 60 },
      { id: "explicit", type: "rectangle", x: 300, y: 0, width: 80, height: 60, roundness: null },
    ] });
    expect(store.document.elements.find(element => element.id === "default")?.roundness).toEqual(setting === "round" ? { type: ROUNDNESS.ADAPTIVE_RADIUS } : null);
    expect(store.document.elements.find(element => element.id === "explicit")?.roundness).toBeNull();
    for (const [index, override] of [null, "sharp", { type: ROUNDNESS.ADAPTIVE_RADIUS, value: 12 }].entries()) {
      await store.execute("set_style", { ids: [], style: { roundness: override } });
      expect((await snapshot(store)).ui.style.roundness).toBe(override && typeof override === "object" ? "round" : "sharp");
      await store.execute("create_elements", { elements: [{ id: `override-${index}`, type: "rectangle", x: 400 + index * 100, y: 0, width: 80, height: 60 }] });
      expect(store.document.elements.find(element => element.id === `override-${index}`)?.roundness).toEqual(override && typeof override === "object" ? override : null);
    }
    expect(store.document.elements.find(element => element.id === "existing")).toEqual(existing);
  }
});

test("opacity metadata follows source default, common, mixed, zero and bound-container selection values", async () => {
  const store = document();
  await store.execute("set_style", { ids: [], style: { opacity: 37 } });
  await store.execute("create_elements", { elements: [
    { id: "a", type: "rectangle", x: 0, y: 0, width: 80, height: 60, opacity: 20 },
    { id: "b", type: "rectangle", x: 100, y: 0, width: 80, height: 60, opacity: 80 },
    { id: "same", type: "rectangle", x: 200, y: 0, width: 80, height: 60, opacity: 20 },
    { id: "zero", type: "rectangle", x: 300, y: 0, width: 80, height: 60, opacity: 0 },
    { id: "bound", type: "rectangle", x: 400, y: 0, width: 160, height: 80, opacity: 40, label: { text: "Label", opacity: 70 } },
  ] });
  await store.execute("create_elements", { elements: [{ id: "redo", type: "rectangle", x: 600, y: 0, width: 80, height: 60 }] });
  await store.execute("undo");
  for (const [ids, value, common] of [
    [[], 37, true], [["a"], 20, true], [["a", "same"], 20, true],
    [["a", "b"], 37, false], [["zero"], 0, true], [["bound"], 40, true],
  ] as const) {
    await store.execute("select", { ids: [...ids] });
    const before = structuredClone(store.document), internalUi = structuredClone(store.ui);
    const result = (await matchesSource(store)).value;
    expect(result.ui.shapeActions).toMatchObject({ opacityValue: value, opacityHasCommonValue: common });
    expect(store.document).toEqual(before); expect(store.ui).toEqual(internalUi); expect(result.canRedo).toBe(true);
  }
});

test("opacity metadata uses the actual source text-edit context without changing the draft or history", async () => {
  for (const opacity of [72, 0]) {
    const store = document();
    await store.execute("set_style", { ids: [], style: { opacity: 43 } });
    await store.execute("create_elements", { elements: [{ id: "bound", type: "rectangle", x: 0, y: 0, width: 180, height: 100, opacity: 25, label: { text: "Edit opacity", opacity } }] });
    const canonical = structuredClone(store.document);
    const session = await store.execute("begin_text_edit", { id: "bound" }) as { sessionId: string };
    const draft = structuredClone(store.document), internalUi = structuredClone(store.ui);
    const value = (await matchesSource(store)).value;
    expect(value.ui.shapeActions).toMatchObject({ opacityValue: opacity || 25, opacityHasCommonValue: true });
    expect(store.document).toEqual(draft); expect(store.ui).toEqual(internalUi);
    await store.execute("finish_text_edit", { sessionId: session.sessionId, cancel: true });
    expect(store.document.elements).toEqual(canonical.elements);
  }
});
