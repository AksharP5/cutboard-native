import { expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { parseHTML } from "linkedom";
import { ARROW_TYPE, CURSOR_TYPE, isToolIcon, oneOf } from "@excalidraw/common";
import { isSelectionLikeTool, updateActiveTool } from "@excalidraw/excalidraw/appState";
import { findShapeByKey, TOGGLE_TOOLS } from "@excalidraw/excalidraw/components/Tools";
import { AppBucketFill } from "@excalidraw/excalidraw/components/App.bucketFill";
import type { Action } from "@excalidraw/excalidraw/actions/types";
import type App from "@excalidraw/excalidraw/components/App";
import { DocumentStore } from "../engine/document";
import { DocumentHistory, semanticDocumentHash } from "../engine/history";
import { PreferencesStore } from "../engine/preferences";
import { CaptureUpdateAction, getDefaultAppState, isArrowElement, isLinearElementType, makeNextSelectedElementIds, type AppState, type CaptureUpdateActionType } from "../engine/upstream";

const native = { clientId: "native" };
const key = (store: DocumentStore, key: string, modifiers = {}) => store.execute("ui.key", { key, ...modifiers }, native);
const live = (store: DocumentStore) => store.document.elements.filter(element => !element.isDeleted);
const defaults = (store: DocumentStore) => ({ arrowType: store.ui.style.arrowType ?? store.document.appState.currentItemArrowType ?? getDefaultAppState().currentItemArrowType, backgroundColor: store.ui.style.backgroundColor });
type SourceHost = {
  state: AppState; props: object; ownerDocument: Document; editorInterface: { formFactor: "desktop" };
  isToolSupported(): boolean; drawShape: { hasPendingGesture(): boolean }; pan: { isSpaceHeld(): boolean };
  cursor: { set(): void; applyForTool(): void }; cursorHints: { onArrowTypeCycled(): void; onToolShortcut(): void }; store: { scheduleCapture(): void };
  setState(update: Partial<AppState> | ((state: AppState) => Partial<AppState>)): void;
  actionManager: { executeAction(action: Action<unknown>, source: string, data: unknown): void };
  bucketFill?: AppBucketFill;
};
const sourceFactory = (async () => {
  const text = await Bun.file(new URL("../upstream/excalidraw/packages/excalidraw/components/App.tsx", import.meta.url)).text();
  const file = ts.createSourceFile("App.tsx", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let activate: string | undefined, branch: string | undefined;
  const inspect = (node: ts.Node) => {
    if (ts.isPropertyDeclaration(node) && node.name.getText(file) === "setActiveTool") activate = node.initializer?.getText(file);
    if (ts.isIfStatement(node) && node.expression.getText(file).includes("!shouldPreventToolSwitching") && node.thenStatement.getText(file).includes("this.bucketFill.cycleBackgroundColor()")) branch = node.getText(file);
    ts.forEachChild(node, inspect);
  };
  inspect(file);
  if (!activate || !branch) throw new Error("Pinned source tool shortcut callback changed");
  const compiled = new Bun.Transpiler({ loader: "tsx" }).transformSync(`function bindSource(){return {setActiveTool:${activate},key:function(event){const shouldPreventToolSwitching=false;${branch}}};}`);
  return new Function("findShapeByKey", "ARROW_TYPE", "TOGGLE_TOOLS", "updateActiveTool", "CURSOR_TYPE", "isToolIcon", "isLinearElementType", "isSelectionLikeTool", "makeNextSelectedElementIds", "oneOf", "trackEvent", `${compiled};return bindSource.call(this);`) as
    (this: SourceHost, ...dependencies: [typeof findShapeByKey, typeof ARROW_TYPE, typeof TOGGLE_TOOLS, typeof updateActiveTool, typeof CURSOR_TYPE, typeof isToolIcon, typeof isLinearElementType, typeof isSelectionLikeTool, typeof makeNextSelectedElementIds, typeof oneOf, () => void]) => {
      setActiveTool: App["setActiveTool"]; key(event: KeyboardEvent): void;
    };
})();

async function oracle() {
  const captures: CaptureUpdateActionType[] = [];
  const ownerDocument = parseHTML("<html><body><canvas></canvas></body></html>").document;
  Object.defineProperty(ownerDocument, "activeElement", { value: ownerDocument.querySelector("canvas") });
  const values: SourceHost = {
    state: { ...getDefaultAppState(), width: 1280, height: 800, offsetLeft: 0, offsetTop: 0 }, props: {}, ownerDocument, editorInterface: { formFactor: "desktop" },
    isToolSupported: () => true, drawShape: { hasPendingGesture: () => false }, pan: { isSpaceHeld: () => false },
    cursor: { set() {}, applyForTool() {} }, cursorHints: { onArrowTypeCycled() {}, onToolShortcut() {} }, store: { scheduleCapture() {} },
    setState(update) { this.state = { ...this.state, ...(typeof update === "function" ? update(this.state) : update) }; },
    actionManager: { executeAction(action, _source, data) {
      const result = action.perform([], host.state, data, host as unknown as Parameters<Action["perform"]>[3]);
      if (result instanceof Promise || !result) throw new Error("Source bucket color action changed");
      captures.push(result.captureUpdate); if (result.appState) host.setState(result.appState);
    } },
  };
  const host = new Proxy(values, { get(target, property, receiver) { if (!(property in target)) throw new Error(`Unknown source shortcut host ${String(property)}`); return Reflect.get(target, property, receiver); } });
  const methods = (await sourceFactory).call(host, findShapeByKey, ARROW_TYPE, TOGGLE_TOOLS, updateActiveTool, CURSOR_TYPE, isToolIcon, isLinearElementType, isSelectionLikeTool, makeNextSelectedElementIds, oneOf, () => {});
  Object.assign(host, methods);
  host.bucketFill = new AppBucketFill(host as unknown as ConstructorParameters<typeof AppBucketFill>[0]);
  return { host, captures, key: (key: string) => methods.key.call(host, { key, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, stopPropagation() {} } as KeyboardEvent) };
}

test("A/5 and B repeat actual source keyboard defaults, EVENTUALLY capture and retain content redo", async () => {
  for (const keys of [["a", "a", "a", "a"], ["5", "5"], ["b", "b", "b", "b"], ["a", "b", "a", "a"], ["6", "6"]]) {
    const store = new DocumentStore(), source = await oracle();
    await store.execute("create_elements", { elements: [{ id: "prior", type: "rectangle", x: 0, y: 0, width: 100, height: 80 }] }); await store.execute("undo");
    const before = structuredClone(store.document.elements), hash = semanticDocumentHash(store.document), captures: (CaptureUpdateActionType | undefined)[] = [];
    const original = DocumentHistory.prototype.capture;
    const spy = spyOn(DocumentHistory.prototype, "capture").mockImplementation(function (this: DocumentHistory, document, options) { captures.push(options?.action); return original.call(this, document, options); });
    try {
      for (const input of keys) {
        source.key(input); await key(store, input);
        expect(store.ui.tool).toBe(source.host.state.activeTool.type);
        expect(store.ui.style.arrowType ?? store.document.appState.currentItemArrowType ?? getDefaultAppState().currentItemArrowType).toBe(source.host.state.currentItemArrowType);
        expect(store.ui.style.backgroundColor).toBe(source.host.state.currentItemBackgroundColor);
      }
      expect(captures).toEqual(source.captures);
      expect(captures.every(action => action === CaptureUpdateAction.EVENTUALLY)).toBe(true);
    } finally { spy.mockRestore(); }
    expect(store.document.elements).toEqual(before); expect(semanticDocumentHash(store.document)).toBe(hash); expect(store.dirty).toBe(false);
    expect((await store.snapshot()).canRedo).toBe(true); expect(await store.execute("undo")).toMatchObject({ changed: false });
    await store.execute("redo"); expect(live(store)).toHaveLength(1);
  }
});

test("cycles affect the next real arrow or bucket fill without restyling selected elements", async () => {
  for (const repeat of [2, 3, 4]) {
    const store = new DocumentStore(), source = await oracle();
    for (let count = 0; count < repeat; count++) { source.key("a"); await key(store, "a"); }
    for (const [phase, x, y] of [["down", 200, 200], ["move", 350, 260], ["up", 350, 260]] as const) await store.execute("ui.pointer", { phase, x, y }, native);
    const arrow = live(store)[0]; if (!arrow || !isArrowElement(arrow)) throw new Error("Pointer did not create an arrow");
    expect(arrow.elbowed).toBe(source.host.state.currentItemArrowType === ARROW_TYPE.elbow);
    expect(arrow.roundness).toEqual(source.host.state.currentItemArrowType === ARROW_TYPE.round ? { type: 2 } : null);
    await store.execute("set_tool", { tool: "arrow" }); await store.execute("select", { ids: [arrow.id] });
    const before = structuredClone(store.document.elements);
    await key(store, "a"); expect(store.document.elements).toEqual(before);
    await store.execute("undo"); expect(live(store)).toHaveLength(0);
  }
  const store = new DocumentStore(), source = await oracle();
  await store.execute("create_elements", { elements: [{ id: "outline", type: "rectangle", x: 200, y: 200, width: 100, height: 100, backgroundColor: "transparent" }] });
  const before = semanticDocumentHash(store.document);
  for (const input of ["b", "b"]) { source.key(input); await key(store, input); }
  await store.execute("select", { ids: ["outline"] });
  const outline = structuredClone(store.document.elements);
  source.key("b"); await key(store, "b"); expect(store.document.elements).toEqual(outline);
  await store.execute("ui.pointer", { phase: "down", x: 250, y: 250 }, native); await store.execute("ui.pointer", { phase: "up", x: 250, y: 250 }, native);
  expect(live(store).some(element => element.backgroundColor === source.host.bucketFill!.getBucketFillBackgroundColor(source.host.state.currentItemBackgroundColor))).toBe(true);
  await store.execute("undo"); expect(semanticDocumentHash(store.document)).toBe(before);
});

test("shortcut gates and explicit setters do not cycle, while an armed bucket click keeps the new default", async () => {
  for (const tool of ["arrow", "bucketfill"] as const) {
    const store = new DocumentStore(), input = tool === "arrow" ? "a" : "b";
    await store.execute("set_tool", { tool }); const style = defaults(store);
    for (const modifiers of [{ shift: true }, { ctrl: true }, { alt: true }, { phase: "up" }]) { await key(store, input, modifiers); expect(defaults(store)).toEqual(style); }
    await store.execute("set_tool", { tool }); expect(defaults(store)).toEqual(style);
    await store.execute("set_interface", { viewMode: true }); await key(store, input); expect(defaults(store)).toEqual(style);
  }
  const store = new DocumentStore(); await key(store, "a");
  await store.execute("ui.pointer", { phase: "down", x: 100, y: 100 }, native); await store.execute("ui.pointer", { phase: "move", x: 150, y: 130 }, native);
  const before = structuredClone(store.document), style = structuredClone(store.ui.style);
  await key(store, "a"); await key(store, "b"); expect(store.document).toEqual(before); expect(store.ui.style).toEqual(style);
  await store.execute("cancel_gesture", {}, native);
  const source = await oracle();
  for (const input of ["b", "b"]) { source.key(input); await key(store, input); }
  await store.execute("create_elements", { elements: [{ type: "rectangle", x: 200, y: 200, width: 100, height: 100, backgroundColor: "transparent" }] });
  const outline = semanticDocumentHash(store.document);
  await store.execute("ui.pointer", { phase: "down", x: 250, y: 250 }, native); source.key("b"); await key(store, "b");
  await store.execute("ui.pointer", { phase: "up", x: 250, y: 250 }, native);
  expect(live(store).some(element => element.backgroundColor === source.host.state.currentItemBackgroundColor)).toBe(true);
  await store.execute("undo"); expect(semanticDocumentHash(store.document)).toBe(outline);
  await store.execute("ui.pointer", { phase: "down", x: 250, y: 250 }, native); source.key("b"); await key(store, "b"); await store.execute("cancel_gesture", {}, native);
  expect(store.ui.style.backgroundColor).toBe(source.host.state.currentItemBackgroundColor); expect(store.document.appState.currentItemBackgroundColor).toBe(source.host.state.currentItemBackgroundColor);
  expect((await store.snapshot()).canRedo).toBe(true);
  const editing = new DocumentStore(), session = await editing.execute("begin_text_edit", { x: 100, y: 100 }, native) as { sessionId: string };
  const originalStyle = structuredClone(editing.ui.style); await key(editing, "a"); await key(editing, "b");
  expect(live(editing)[0]).toMatchObject({ originalText: "ab" }); expect(editing.ui.style).toEqual(originalStyle);
  await editing.execute("finish_text_edit", { sessionId: session.sessionId, cancel: true }, native);
});

test("only actual default cycles persist preferences, and another document loads them without drawing history", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-shortcut-defaults-"));
  try {
    const preferences = new PreferencesStore(join(directory, "preferences")), store = await DocumentStore.open(join(directory, "drawing.excalidraw"), { preferences });
    const updates = spyOn(preferences, "update");
    await key(store, "a"); expect(updates).not.toHaveBeenCalled();
    await key(store, "a"); expect(updates).toHaveBeenCalledTimes(1);
    await key(store, "b"); expect(updates).toHaveBeenCalledTimes(1);
    await key(store, "b"); expect(updates).toHaveBeenCalledTimes(2);
    const saved = await preferences.get();
    for (const input of ["ArrowLeft", "r", "r", "p", "h", "h"]) await key(store, input);
    expect(updates).toHaveBeenCalledTimes(2); expect((await preferences.get()).revision).toBe(saved.revision);
    const next = await DocumentStore.open(join(directory, "fresh.excalidraw"), { preferences });
    expect(next.ui.style.arrowType).toBe(saved.appState.currentItemArrowType); expect(next.ui.style.backgroundColor).toBe(saved.appState.currentItemBackgroundColor);
    expect(next.dirty).toBe(false); expect((await next.snapshot()).canUndo).toBe(false); expect((await next.snapshot()).canRedo).toBe(false);
    updates.mockRestore();
  } finally { await rm(directory, { recursive: true, force: true }); }
});
