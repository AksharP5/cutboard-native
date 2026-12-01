import { expect, test } from "bun:test";
import ts from "typescript";
import { parseHTML } from "linkedom";
import { CURSOR_TYPE, isToolIcon } from "@excalidraw/common";
import { isSelectionLikeTool, updateActiveTool } from "@excalidraw/excalidraw/appState";
import { findShapeByKey, TOGGLE_TOOLS } from "@excalidraw/excalidraw/components/Tools";
import type App from "@excalidraw/excalidraw/components/App";
import { DocumentStore } from "../engine/document";
import { semanticDocumentHash } from "../engine/history";
import { getDefaultAppState, isLinearElementType, makeNextSelectedElementIds, newElement, type AppState } from "../engine/upstream";

const native = { clientId: "native" }, foreign = { clientId: "foreign" };
const defaultState = (): AppState => ({ ...getDefaultAppState(), width: 1280, height: 800, offsetLeft: 0, offsetTop: 0 });
type SourceHost = {
  state: AppState; props: object; ownerDocument: Document;
  isToolSupported(): boolean; drawShape: { hasPendingGesture(): boolean }; pan: { isSpaceHeld(): boolean };
  cursor: { set(): void; applyForTool(): void }; store: { scheduleCapture(): void };
  setState(update: Partial<AppState> | ((state: AppState) => Partial<AppState>)): void;
};
const sourceCallbacks = (async () => {
  const text = await Bun.file(new URL("../upstream/excalidraw/packages/excalidraw/components/App.tsx", import.meta.url)).text();
  const file = ts.createSourceFile("App.tsx", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let initializer: string | undefined, shortcutGate: string | undefined;
  const inspect = (node: ts.Node) => {
    if (ts.isPropertyDeclaration(node) && node.name.getText(file) === "setActiveTool" && node.initializer) initializer = node.initializer.getText(file);
    if (ts.isIfStatement(node) && node.expression.getText(file).includes("!this.state.newElement") && node.thenStatement.getText(file).includes("const shape = findShapeByKey")) shortcutGate = node.expression.getText(file);
    ts.forEachChild(node, inspect);
  };
  inspect(file);
  if (!initializer || !shortcutGate) throw new Error("Pinned source tool activation or keyboard gate changed");
  const compiled = new Bun.Transpiler({ loader: "tsx" }).transformSync(`function bindSource(){ return ${initializer}; } function canSwitch(event){const shouldPreventToolSwitching=false;return (${shortcutGate});}`);
  return new Function("TOGGLE_TOOLS", "updateActiveTool", "CURSOR_TYPE", "isToolIcon", "isLinearElementType", "isSelectionLikeTool", "makeNextSelectedElementIds", `${compiled};return {activate:bindSource.call(this),canSwitch:(state,event)=>canSwitch.call({state},event)};`) as
    (this: SourceHost, ...dependencies: [typeof TOGGLE_TOOLS, typeof updateActiveTool, typeof CURSOR_TYPE, typeof isToolIcon, typeof isLinearElementType, typeof isSelectionLikeTool, typeof makeNextSelectedElementIds]) => {
      activate: App["setActiveTool"];
      canSwitch(state: AppState, event: { ctrlKey: boolean; altKey: boolean; metaKey: boolean }): boolean;
    };
})();

async function oracle(state = defaultState()) {
  const ownerDocument = parseHTML("<html><body><canvas></canvas></body></html>").document;
  Object.defineProperty(ownerDocument, "activeElement", { value: ownerDocument.querySelector("canvas") });
  const values: SourceHost = {
    state, props: {}, ownerDocument,
    isToolSupported: () => true, drawShape: { hasPendingGesture: () => false }, pan: { isSpaceHeld: () => false },
    cursor: { set() {}, applyForTool() {} }, store: { scheduleCapture() {} },
    setState(update) { this.state = { ...this.state, ...(typeof update === "function" ? update(this.state) : update) }; },
  };
  const host = new Proxy(values, { get(target, property, receiver) { if (!(property in target)) throw new Error(`Unimplemented source tool host: ${String(property)}`); return Reflect.get(target, property, receiver); } });
  const callbacks = (await sourceCallbacks).call(host, TOGGLE_TOOLS, updateActiveTool, CURSOR_TYPE, isToolIcon, isLinearElementType, isSelectionLikeTool, makeNextSelectedElementIds);
  return { host, ...callbacks };
}

test("H/E shortcuts match source return-to-last state, while R/P stay idempotent and preserve redo", async () => {
  for (const keys of [["r", "h", "h"], ["r", "e", "e"], ["r", "h", "e", "e", "h"], ["r", "r"], ["p", "p"]]) {
    const store = new DocumentStore(), source = await oracle();
    await store.execute("create_elements", { elements: [{ type: "rectangle", x: 0, y: 0, width: 100, height: 80 }] });
    await store.execute("undo");
    const before = semanticDocumentHash(store.document);
    for (const key of keys) {
      const tool = findShapeByKey(key, source.host as unknown as Parameters<typeof findShapeByKey>[1]);
      if (!tool) throw new Error(`Missing source tool shortcut ${key}`);
      source.activate({ type: tool }, { toggle: true });
      await store.execute("ui.key", { key }, native);
      expect(store.document.appState.activeTool).toEqual(source.host.state.activeTool);
      expect([store.ui.tool, store.ui.toolLocked]).toEqual([source.host.state.activeTool.type, source.host.state.activeTool.locked]);
    }
    expect(semanticDocumentHash(store.document)).toBe(before);
    expect(store.dirty).toBe(false);
    expect((await store.snapshot()).canUndo).toBe(false);
    expect((await store.snapshot()).canRedo).toBe(true);
    await store.execute("redo"); expect(store.document.elements.filter(element => !element.isDeleted)).toHaveLength(1);
  }
});

test("explicit Hand/Eraser activation is idempotent, records locked prior state and keeps source selection cleanup", async () => {
  for (const tool of ["hand", "eraser"] as const) {
    const store = new DocumentStore(), source = await oracle();
    source.activate({ type: "rectangle", locked: true }); await store.execute("set_tool", { tool: "rectangle", locked: true }, native);
    for (let repeat = 0; repeat < 2; repeat++) {
      source.activate({ type: tool }); await store.execute("set_tool", { tool }, native);
      expect(store.document.appState.activeTool).toEqual(source.host.state.activeTool);
      expect(store.ui.tool).toBe(tool);
    }
    source.activate({ type: tool }, { toggle: true }); await store.execute("ui.key", { key: tool === "hand" ? "h" : "e" }, native);
    expect(store.document.appState.activeTool).toEqual(source.host.state.activeTool);
    expect([store.ui.tool, store.ui.toolLocked]).toEqual(["rectangle", true]);
  }
  const element = newElement({ type: "rectangle", x: 0, y: 0, width: 100, height: 80 });
  const store = new DocumentStore({ type: "excalidraw", version: 2, source: "test", elements: [element], appState: {}, files: {} });
  await store.execute("select", { ids: [element.id] });
  await store.execute("set_tool", { tool: "selection" }); expect(store.ui.selectedIds).toEqual([element.id]);
  await store.execute("set_tool", { tool: "hand" }); expect(store.ui.selectedIds).toEqual([]); expect(store.ui.editingGroupId).toBeNull();
});

test("keyboard tool changes honor actual source in-progress gates, modifiers, release and view-mode allowance", async () => {
  const source = await oracle(), event = { ctrlKey: false, altKey: false, metaKey: false };
  for (const kind of ["create", "marquee", "move"] as const) {
    const element = newElement({ type: "rectangle", x: 100, y: 100, width: 100, height: 80, backgroundColor: "#ff0000" });
    const store = new DocumentStore({ type: "excalidraw", version: 2, source: "test", elements: [element], appState: {}, files: {} });
    if (kind === "create") await store.execute("set_tool", { tool: "rectangle" }, native);
    else if (kind === "move") await store.execute("select", { ids: [element.id] });
    const x = kind === "move" ? 150 : 400, y = kind === "move" ? 140 : 400;
    await store.execute("ui.pointer", { phase: "down", x, y }, native);
    await store.execute("ui.pointer", { phase: "move", x: x + 40, y: y + 30 }, native);
    const state = defaultState();
    if (kind === "create") state.newElement = { ...element, type: "rectangle" };
    if (kind === "move") state.selectedElementsAreBeingDragged = true;
    if (kind === "marquee") state.selectionElement = { ...newElement({ type: "selection", x, y, width: 40, height: 30 }), type: "selection" };
    expect(source.canSwitch(state, event)).toBe(false);
    const before = { document: structuredClone(store.document), ui: structuredClone(store.ui), revision: store.revision };
    for (const key of ["h", "e"]) expect(await store.execute("ui.key", { key }, native)).toMatchObject({ handled: false });
    expect({ document: store.document, ui: store.ui, revision: store.revision }).toEqual(before);
    await store.execute("cancel_gesture", {}, native);
  }
  const store = new DocumentStore();
  await store.execute("ui.key", { key: "r" }, native);
  for (const modifiers of [{ shift: true }, { alt: true }, { ctrl: true }, { phase: "up" }]) {
    await store.execute("ui.key", { key: "h", ...modifiers }, native); expect(store.ui.tool).toBe("rectangle");
  }
  await store.execute("set_interface", { viewMode: true });
  await store.execute("ui.key", { key: "e" }, native); expect(store.ui.tool).toBe("rectangle");
  await store.execute("ui.key", { key: "h" }, native); expect(store.ui.tool).toBe("hand");
  await store.execute("ui.key", { key: "h" }, native); expect(store.ui.tool).toBe("rectangle");
});

test("temporary-tool activations retain text ownership and finish the owner's draft through the existing transaction", async () => {
  const store = new DocumentStore();
  const session = await store.execute("begin_text_edit", { x: 200, y: 200 }, native) as { sessionId: string };
  await store.execute("update_text", { sessionId: session.sessionId, text: "Owned" }, native);
  const before = { document: structuredClone(store.document), ui: structuredClone(store.ui), revision: store.revision };
  await expect(store.execute("set_tool", { tool: "hand" }, foreign)).rejects.toMatchObject({ code: "BUSY" });
  await expect(store.execute("ui.key", { key: "h" }, foreign)).rejects.toMatchObject({ code: "BUSY" });
  expect({ document: store.document, ui: store.ui, revision: store.revision }).toEqual(before);
  await store.execute("set_tool", { tool: "hand" }, native);
  expect(store.ui.textSessionId).toBeUndefined(); expect(store.ui.tool).toBe("hand");
  expect(store.document.elements.find(element => element.type === "text")).toMatchObject({ originalText: "Owned" });
  await store.execute("ui.key", { key: "h" }, native); expect(store.ui.tool).toBe("selection");
  await store.execute("undo"); expect(store.document.elements.filter(element => !element.isDeleted)).toHaveLength(0);
});

test("unrecognized autoshape sketches allow source tool switching and finalize without a phantom undo", async () => {
  const source = await oracle();
  expect(source.canSwitch({ ...source.host.state, activeTool: updateActiveTool(source.host.state, { type: "autoshape" }), newElement: null },
    { ctrlKey: false, altKey: false, metaKey: false })).toBe(true);
  for (const input of ["h", "e"]) {
    const store = new DocumentStore(), hash = semanticDocumentHash(store.document);
    await store.execute("set_tool", { tool: "autoshape" }, native);
    for (const [phase, x, y] of [["down", 600, 100], ["move", 610, 105], ["move", 620, 100]] as const) {
      await store.execute("ui.pointer", { phase, x, y }, native);
    }
    expect(store.document.appState.newElement ?? null).toBeNull();
    expect(store.document.elements.filter(element => !element.isDeleted)).toHaveLength(0);
    await store.execute("ui.key", { key: input }, native);
    expect(store.ui.tool).toBe(input === "h" ? "hand" : "eraser");
    expect(store.document.elements.filter(element => !element.isDeleted)).toHaveLength(0);
    await store.execute("ui.pointer", { phase: "up", x: 620, y: 100 }, native);
    expect(semanticDocumentHash(store.document)).toBe(hash);
    expect(store.dirty).toBe(false);
    expect(await store.execute("undo")).toMatchObject({ changed: false });
  }
});
