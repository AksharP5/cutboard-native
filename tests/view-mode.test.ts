import { expect, test } from "bun:test";
import { TOOLS } from "@excalidraw/excalidraw/components/Tools";
import { resolveShortcut } from "../engine/actions";
import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { getDefaultAppState, isLinearElement, newTextElement, renderEnvironment, syncInvalidIndices, type AppState } from "../engine/upstream";

const native = { clientId: "native" }, agent = { clientId: "agent" };
const live = (store: DocumentStore) => store.document.elements.filter(element => !element.isDeleted);

test("view mode allows source hand/laser shortcuts and transient laser paths, without enabling drawing tools", async () => {
  const store = new DocumentStore();
  await store.execute("set_interface", { viewMode: true });
  const before = structuredClone(store.document);
  for (const tool of ["hand", "laser"] as const) {
    const letter = TOOLS[tool].letterKey, key = typeof letter === "string" ? letter : letter?.[0];
    if (!key) throw new Error("Source navigation tool has no shortcut");
    const state = { ...getDefaultAppState(), viewModeEnabled: true } as AppState;
    expect(await resolveShortcut({ elements: [], appState: state }, { key })).toEqual({ tool });
    await store.execute("ui.key", { key }, native); expect(store.ui.tool).toBe(tool);
    for (const key of ["r", "t", "9", "v"]) {
      await store.execute("ui.key", { key }, native); expect(store.ui.tool).toBe(tool);
    }
  }
  await store.execute("ui.pointer", { phase: "down", x: 20, y: 20 }, native);
  await store.execute("ui.pointer", { phase: "move", x: 60, y: 40 }, native);
  await store.execute("ui.pointer", { phase: "up", x: 100, y: 60 }, native);
  expect(store.ui.laserActive).toBe(true); expect(store.ui.laserOutlines!.length).toBeGreaterThan(0);
  expect(store.document.elements).toEqual(before.elements); expect(store.document.files).toEqual(before.files);
  expect(store.dirty).toBe(false); expect((await store.snapshot()).canUndo).toBe(false);
});

test("entering view mode commits the latest owned text once and releases the old lease", async () => {
  for (const command of ["set_interface", "run_action"]) {
    const store = new DocumentStore();
    const session = await store.execute("begin_text_edit", { x: 40, y: 50 }, native) as { sessionId: string };
    await store.execute("update_text", { sessionId: session.sessionId, text: "Preserved draft" }, native);
    await store.execute(command, command === "set_interface" ? { viewMode: true } : { name: "viewMode" }, agent);
    expect(store.ui.viewMode).toBe(true); expect(store.ui.textSessionId).toBeUndefined(); expect(store.ui.selectedIds).toEqual([]);
    expect(live(store)[0]).toMatchObject({ type: "text", originalText: "Preserved draft" });
    await expect(store.execute("update_text", { sessionId: session.sessionId, text: "Stale typing" }, native)).rejects.toMatchObject({ code: "TEXT_SESSION_CONFLICT" });
    await store.execute("create_elements", { elements: [{ type: "rectangle", x: 400, y: 0, width: 80, height: 60 }] }, agent);
    await store.execute("undo", {}, agent); expect(live(store)).toHaveLength(1);
    await store.execute("undo", {}, agent); expect(live(store)).toEqual([]);
    expect((await store.snapshot()).canUndo).toBe(false);
  }
});

test("entering view mode completes a pointer drag or source multipoint line and releases gesture ownership", async () => {
  for (const tool of ["rectangle", "line"]) {
    const store = new DocumentStore();
    await store.execute("set_tool", { tool }, native);
    await store.execute("ui.pointer", { phase: "down", x: 0, y: 0 }, native);
    if (tool === "line") await store.execute("ui.pointer", { phase: "up", x: 0, y: 0 }, native);
    await store.execute("ui.pointer", { phase: "move", x: 100, y: 80 }, native);
    if (tool === "line") {
      for (const phase of ["down", "up"]) await store.execute("ui.pointer", { phase, x: 100, y: 80 }, native);
      await store.execute("ui.pointer", { phase: "move", x: 200, y: 120 }, native);
    }
    await store.execute("set_interface", { viewMode: true }, agent);
    expect(store.ui.selectedIds).toEqual([]); expect(store.ui.multiElementId).toBeUndefined(); expect(store.ui.linearEditing).toBe(false);
    if (tool === "line") {
      const line = live(store)[0];
      if (!line || !isLinearElement(line)) throw new Error("Expected finalized line");
      expect(line.points.map(point => [...point])).toEqual([[0, 0], [100, 80]]);
    } else expect(live(store)[0]).toMatchObject({ width: 100, height: 80 });
    await expect(store.execute("ui.pointer", { phase: "up", x: 200, y: 120 }, agent)).resolves.toMatchObject({ pointerPhase: "up" });
    await store.execute("undo", {}, agent); expect(live(store)).toEqual([]); expect((await store.snapshot()).canUndo).toBe(false);
  }
});

test("entering view mode discards the actual source flowchart preview without adding content history", async () => {
  const store = new DocumentStore(parseDocument({ type: "excalidraw", elements: [{ id: "parent", type: "rectangle", x: 0, y: 0, width: 100, height: 80 }], appState: {}, files: {} }));
  await store.execute("select", { ids: ["parent"] }, native);
  const before = structuredClone(store.document.elements);
  await store.execute("ui.key", { key: "ArrowRight", ctrl: true }, native);
  expect(store.ui.flowchartActive).toBe(true); expect(store.ui.flowchartPendingIds).toHaveLength(2);
  await store.execute("set_interface", { viewMode: true }, agent);
  expect(store.ui.flowchartActive).toBe(false); expect(store.ui.flowchartPendingIds).toEqual([]); expect(store.ui.selectedIds).toEqual([]);
  expect(store.document.elements).toEqual(before); expect(store.dirty).toBe(false); expect((await store.snapshot()).canUndo).toBe(false);
});

test("a failed empty-text commit leaves the draft lease and previous mode intact", async () => {
  const text = newTextElement({ text: "", x: 0, y: 0, renderEnvironment: renderEnvironment() });
  syncInvalidIndices([text]);
  const store = new DocumentStore({ type: "excalidraw", version: 2, source: "view-mode-test", elements: [{ ...text, version: Number.MAX_SAFE_INTEGER }], appState: {}, files: {} });
  const session = await store.execute("begin_text_edit", { id: text.id }, native) as { sessionId: string };
  const before = { document: structuredClone(store.document), ui: structuredClone(store.ui), revision: store.revision };
  await expect(store.execute("set_interface", { viewMode: true }, agent)).rejects.toMatchObject({ code: "VERSION_EXHAUSTED" });
  expect({ document: store.document, ui: store.ui, revision: store.revision }).toEqual(before);
  await store.execute("finish_text_edit", { sessionId: session.sessionId, cancel: true }, native);
});
