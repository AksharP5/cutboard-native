import { expect, test } from "bun:test";
import ts from "typescript";
import { updateActiveTool } from "@excalidraw/excalidraw/appState";
import type App from "@excalidraw/excalidraw/components/App";
import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { semanticDocumentHash } from "../engine/history";
import { getDefaultAppState, type AppState } from "../engine/upstream";

const native = { clientId: "native" }, agent = { clientId: "agent" };
const key = (store: DocumentStore, key: string, modifiers = {}) => store.execute("ui.key", { key, ...modifiers }, native);
const live = (store: DocumentStore) => store.document.elements.filter(element => !element.isDeleted);
type SourceHost = {
  props: object;
  editorInterface: { formFactor: "desktop" };
  state: AppState;
  setState(update: (state: AppState) => Pick<AppState, "activeTool">): void;
};

const sourceOracle = (async () => {
  const text = await Bun.file(new URL("../upstream/excalidraw/packages/excalidraw/components/App.tsx", import.meta.url)).text();
  const file = ts.createSourceFile("App.tsx", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let initializer: string | undefined;
  const inspect = (node: ts.Node) => {
    if (ts.isPropertyDeclaration(node) && node.name.getText(file) === "toggleLock" && node.initializer) initializer = node.initializer.getText(file);
    ts.forEachChild(node, inspect);
  };
  inspect(file);
  if (!initializer) throw new Error("Pinned App.toggleLock is no longer an instance-field callback");
  const compiled = new Bun.Transpiler({ loader: "tsx" }).transformSync(`class SourceHost { toggleLock = ${initializer}; }`);
  return new Function("trackEvent", "updateActiveTool", "host", `${compiled}; return Object.assign(new SourceHost(), host);`) as
    (track: () => void, update: typeof updateActiveTool, host: SourceHost) => SourceHost & Pick<App, "toggleLock">;
})();

test("explicit locking matches the actual source callback, preserves active-tool fields and is idempotent", async () => {
  for (const preferred of ["selection", "lasso"] as const) {
    const state = { ...getDefaultAppState(), width: 1280, height: 800, offsetLeft: 0, offsetTop: 0,
      preferredSelectionTool: { type: preferred, initialized: true } } as AppState;
    state.activeTool = updateActiveTool(state, { type: "rectangle", lastActiveTool: updateActiveTool(state, { type: "hand" }) });
    const source = (await sourceOracle)(() => {}, updateActiveTool, { props: {}, editorInterface: { formFactor: "desktop" }, state,
      setState(update) { this.state = { ...this.state, ...update(this.state) }; } });
    const store = new DocumentStore({ type: "excalidraw", version: 2, source: "tool-lock-test", elements: [], files: {}, appState: state });
    await store.execute("set_tool", { tool: "rectangle" }, native);
    const before = semanticDocumentHash(store.document);
    for (const locked of [true, false]) {
      source.toggleLock("ui");
      expect(await store.execute("set_tool_lock", { locked }, native)).toMatchObject({ locked });
      expect(store.document.appState.activeTool).toEqual(source.state.activeTool);
      expect([store.ui.tool, store.ui.toolLocked]).toEqual([source.state.activeTool.type, source.state.activeTool.locked]);
      const revision = store.revision;
      await store.execute("set_tool_lock", { locked }, native);
      expect(store.revision).toBe(revision);
    }
    expect(store.ui.tool).toBe(preferred);
    expect(semanticDocumentHash(store.document)).toBe(before);
    expect(store.dirty).toBe(false);
    expect(await store.execute("undo")).toMatchObject({ changed: false });
  }
});

test("R then Q keeps repeated drawing locked, carries the lock through keyboard tool changes and unlocks to selection", async () => {
  const store = new DocumentStore(), empty = semanticDocumentHash(store.document);
  await key(store, "r");
  await key(store, "q");
  expect([store.ui.tool, store.ui.toolLocked]).toEqual(["rectangle", true]);
  expect(semanticDocumentHash(store.document)).toBe(empty);
  expect(store.dirty).toBe(false);
  expect(await store.execute("undo")).toMatchObject({ changed: false });
  for (const x of [0, 200]) {
    await store.execute("ui.pointer", { phase: "down", x, y: 0 }, native);
    await store.execute("ui.pointer", { phase: "move", x: x + 100, y: 80 }, native);
    await store.execute("ui.pointer", { phase: "up", x: x + 100, y: 80 }, native);
    expect([store.ui.tool, store.ui.toolLocked, store.ui.selectedIds]).toEqual(["rectangle", true, []]);
  }
  const drawn = semanticDocumentHash(store.document);
  await key(store, "o");
  expect([store.ui.tool, store.ui.toolLocked]).toEqual(["ellipse", true]);
  await key(store, "q");
  expect([store.ui.tool, store.ui.toolLocked]).toEqual(["selection", false]);
  expect(semanticDocumentHash(store.document)).toBe(drawn);
  await store.execute("undo"); expect(live(store)).toHaveLength(1);
  await store.execute("undo"); expect(live(store)).toHaveLength(0);
  await key(store, "q"); await key(store, "q");
  expect((await store.snapshot()).canRedo).toBe(true);
  await store.execute("redo"); expect(live(store)).toHaveLength(1);
});

test("Q respects source key modifiers, release, view mode and in-progress drawing or selection gates", async () => {
  const store = new DocumentStore();
  await key(store, "r");
  for (const params of [{ ctrl: true }, { alt: true }, { shift: true }, { phase: "up" }]) {
    await key(store, "q", params);
    expect([store.ui.tool, store.ui.toolLocked]).toEqual(["rectangle", false]);
  }
  await key(store, "Q");
  expect(store.ui.toolLocked).toBe(false);
  await store.execute("set_interface", { viewMode: true }); await key(store, "q");
  expect(store.ui.toolLocked).toBe(false);
  await store.execute("set_interface", { viewMode: false });

  for (const mode of ["create", "marquee", "move"] as const) {
    const drawing = new DocumentStore(parseDocument({ type: "excalidraw", elements: [
      { id: "shape", type: "rectangle", x: 100, y: 100, width: 80, height: 60 },
    ] }));
    if (mode === "create") await drawing.execute("set_tool", { tool: "rectangle" }, native);
    else if (mode === "move") await drawing.execute("select", { ids: ["shape"] }, native);
    const [x, y] = mode === "move" ? [140, 130] : [500, 500];
    await drawing.execute("ui.pointer", { phase: "down", x, y }, native);
    await drawing.execute("ui.pointer", { phase: "move", x: x + 50, y: y + 50 }, native);
    const before = structuredClone(drawing.document), revision = drawing.revision;
    for (const owner of [native, agent]) {
      expect(await drawing.execute("ui.key", { key: "q" }, owner)).toMatchObject({ handled: false });
      expect(drawing.document).toEqual(before); expect(drawing.revision).toBe(revision);
    }
    expect(drawing.ui.toolLocked).toBe(false);
    await drawing.execute("cancel_gesture", {}, native);
    expect(live(drawing)).toHaveLength(1);
    expect(live(drawing)[0]).toMatchObject({ x: 100, y: 100 });
    expect(await drawing.execute("undo")).toMatchObject({ changed: false });
  }
});

test("explicit locking does not finalize a live gesture, and foreign clients cannot change an active text lease", async () => {
  const store = new DocumentStore();
  await key(store, "r");
  await store.execute("ui.pointer", { phase: "down", x: 0, y: 0 }, native);
  await store.execute("ui.pointer", { phase: "move", x: 100, y: 80 }, native);
  const draft = structuredClone(store.document), revision = store.revision;
  await store.execute("set_tool_lock", { locked: false }, native);
  expect(store.revision).toBe(revision); expect(store.document).toEqual(draft);
  await store.execute("set_tool_lock", { locked: true }, native);
  expect(store.document.elements).toEqual(draft.elements);
  expect((await store.snapshot()).canUndo).toBe(false);
  await store.execute("ui.pointer", { phase: "move", x: 140, y: 100 }, native);
  await store.execute("ui.pointer", { phase: "up", x: 140, y: 100 }, native);
  expect(live(store)[0]).toMatchObject({ width: 140, height: 100 });
  await store.execute("undo"); expect(live(store)).toEqual([]);

  const editing = new DocumentStore();
  const { sessionId } = await editing.execute("begin_text_edit", { x: 300, y: 200 }, native) as { sessionId: string };
  await editing.execute("update_text", { sessionId, text: "Owned draft" }, native);
  const before = { document: structuredClone(editing.document), ui: structuredClone(editing.ui), revision: editing.revision };
  await expect(editing.execute("set_tool_lock", { locked: true }, agent)).rejects.toMatchObject({ code: "BUSY" });
  await expect(editing.execute("ui.key", { key: "q" }, agent)).rejects.toMatchObject({ code: "BUSY" });
  expect({ document: editing.document, ui: editing.ui, revision: editing.revision }).toEqual(before);
  await editing.execute("set_tool_lock", { locked: true }, native);
  expect(editing.ui.textSessionId).toBe(sessionId);
  expect(live(editing)[0]).toMatchObject({ originalText: "Owned draft" });
  expect((await editing.snapshot()).canUndo).toBe(false);
  await key(editing, "q");
  expect(live(editing)[0]).toMatchObject({ originalText: "qOwned draft" });
  expect(editing.ui.toolLocked).toBe(true);
  await editing.execute("finish_text_edit", { sessionId, cancel: true }, native);
});
