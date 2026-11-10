import { expect, spyOn, test } from "bun:test";
import { rejects } from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { semanticDocumentHash } from "../engine/history";
import * as protocol from "../engine/protocol";
import { convertToExcalidrawElements } from "../engine/upstream";

const owner = { clientId: "human" }, foreign = { clientId: "agent" };
function fixture() {
  return new DocumentStore(parseDocument({ type: "excalidraw", version: 2, source: "viewport-commands-test",
    retained: { nested: [1, "extension"] },
    elements: [
      ...convertToExcalidrawElements([{ id: "node", type: "rectangle", x: 20, y: 30, width: 200, height: 100, label: { text: "Bound label" }, customData: { retained: true } }], { regenerateIds: false }),
      { id: "stroke", type: "freedraw", x: 400, y: 300, width: 800, height: 40,
        points: Array.from({ length: 1419 }, (_, index) => [index, Math.sin(index / 12) * 40]), simulatePressure: true },
    ], appState: { nativeExtension: { retained: [1, 2] } },
    files: { unused: { id: "unused", mimeType: "image/png", created: 1,
      dataURL: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jFoAAAAAASUVORK5CYII=" } },
  }));
}
function freeze(value: unknown) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return;
  for (const child of Object.values(value)) freeze(child);
  Object.freeze(value);
}

test("viewport commands retain scene objects, redo, checkpoints and render invalidation without copying scene content", async () => {
  const store = fixture();
  try {
    await store.execute("create_elements", { elements: [{ id: "redo", type: "ellipse", x: 900, y: 900, width: 30, height: 30 }] });
    await store.execute("undo");
    const initial = await store.snapshot(undefined, false), document = store.document;
    const baseline = structuredClone(document), hash = semanticDocumentHash(document), checkpoint = Reflect.get(store, "checkpointNeeded");
    for (const value of [document.elements, document.files, document.retained]) freeze(value);
    const copies = spyOn(globalThis, "structuredClone");
    try {
      await store.execute("ui.scroll", { deltaX: 15, deltaY: -10 });
      await store.execute("set_viewport", { scrollX: 120.5, scrollY: -34.5, width: 900, height: 700, scale: 1.5 });
      expect(copies.mock.calls.some(([value]) => value === document || value === document.elements || value === document.files)).toBe(false);
    } finally { copies.mockRestore(); }
    expect(store.document).toBe(document); expect(store.document).toEqual(baseline);
    expect(semanticDocumentHash(store.document)).toBe(hash); expect(store.dirty).toBe(false);
    expect(Reflect.get(store, "checkpointNeeded")).toBe(checkpoint);
    const panned = await store.snapshot(undefined, false);
    expect(panned.layers).toBe(initial.layers); expect(panned.canUndo).toBe(false); expect(panned.canRedo).toBe(true);
    const revision = store.revision;
    await store.execute("ui.scroll", { deltaX: 0, deltaY: 0 }); expect(store.revision).toBe(revision);
    await store.execute("set_viewport", { zoom: 1.5, theme: "dark" });
    expect((await store.snapshot(undefined, false)).layers).not.toBe(panned.layers);
    expect(store.document.elements).toEqual(baseline.elements);
    await store.execute("redo"); expect(store.document.elements.find(element => element.id === "redo")?.isDeleted).toBe(false);
  } finally { store.dispose(); }
});

test("navigation preserves owned pointer and text transactions, cancellation and independent undo", async () => {
  const store = fixture();
  try {
    const baseline = structuredClone(store.document.elements);
    await store.execute("set_tool", { tool: "freedraw" }, owner);
    await store.execute("ui.pointer", { phase: "down", x: 100, y: 500 }, owner);
    await store.execute("ui.pointer_moves", { moves: [{ x: 120, y: 510, pressure: .2 }, { x: 140, y: 520, pressure: .8 }] }, owner);
    const draft = structuredClone(store.document);
    await store.execute("ui.scroll", { deltaX: 10, deltaY: 15 }, foreign);
    await store.execute("set_viewport", { scrollX: 22, scrollY: 33, zoom: 2 }, foreign);
    expect(store.document).toEqual(draft); expect(store.hasPendingGesture).toBe(true);
    await rejects(store.execute("ui.pointer", { phase: "up", x: 140, y: 520 }, foreign), { code: "BUSY" });
    await store.execute("cancel_gesture", {}, owner);
    expect(store.document.elements).toEqual(baseline); expect(store.dirty).toBe(false);
    expect(store.ui).toMatchObject({ scrollX: 22, scrollY: 33, zoom: 2 });
    const text = store.document.elements.find(element => element.type === "text")!;
    await store.execute("begin_text_edit", { id: text.id }, owner);
    const session = store.ui.textSessionId;
    await store.execute("update_text", { text: "First draft", sessionId: session }, owner);
    await store.execute("ui.scroll", { deltaX: 5, deltaY: 10 }, foreign);
    await store.execute("set_viewport", { width: 800, height: 600 }, foreign);
    expect(store.ui.textSessionId).toBe(session);
    await rejects(store.execute("finish_text_edit", { sessionId: session }, foreign), { code: "BUSY" });
    await store.execute("update_text", { text: "Completed draft", sessionId: session }, owner);
    await store.execute("finish_text_edit", { sessionId: session }, owner);
    await store.execute("undo");
    expect(semanticDocumentHash(store.document)).toBe(semanticDocumentHash({ ...store.document, elements: baseline }));
    expect(await store.execute("undo")).toMatchObject({ changed: false });
  } finally { store.dispose(); }
});

test("viewport failures restore UI and saved settings, while semantic failures still roll back the full bound graph", async () => {
  const store = fixture();
  try {
    const document = structuredClone(store.document), ui = structuredClone(store.ui), revision = store.revision;
    const validate = spyOn(protocol, "assertElementMetadata").mockImplementationOnce(() => { throw new Error("Controlled validation failure after viewport writes"); });
    try {
      await rejects(store.execute("set_viewport", { zoom: 2, scrollX: 90, theme: "dark", gridSize: 40 }), /Controlled validation failure/);
    } finally { validate.mockRestore(); }
    expect(store.document).toEqual(document); expect(store.ui).toEqual(ui); expect(store.revision).toBe(revision); expect(store.dirty).toBe(false);
    await rejects(store.execute("ui.scroll", { deltaX: Infinity, deltaY: 0 }), { code: "INVALID_PARAMS" });
    await rejects(store.execute("set_viewport", { scrollX: 20, expectedRevision: revision + 1 }), { code: "REVISION_CONFLICT" });
    expect(store.document).toEqual(document); expect(store.ui).toEqual(ui);
    await store.execute("set_viewport", { gridSize: 40 }); expect(store.dirty).toBe(true);
    const gridded = structuredClone(store.document);
    await rejects(store.execute("batch", { commands: [
      { method: "update_elements", params: { updates: [{ id: "node", fields: { x: 700, width: 300 } }] } },
      { method: "update_elements", params: { updates: [{ id: "missing", fields: { x: 10 } }] } },
    ] }), { code: "NOT_FOUND" });
    expect(store.document).toEqual(gridded); expect(store.dirty).toBe(true);
    await store.execute("create_elements", { elements: [{ id: "edit", type: "ellipse", x: 900, y: 900, width: 30, height: 30 }] });
    await store.execute("undo");
    expect(store.ui.gridSize).toBe(40); expect(store.document.appState.gridSize).toBe(40);
    expect(store.document.elements.filter(element => !element.isDeleted)).toEqual(gridded.elements);
  } finally { store.dispose(); }
});

test("panning keeps the committed recovery checkpoint while a long stroke is active", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-viewport-")), stateHome = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = directory;
  const path = join(directory, "drawing.excalidraw"), initial = fixture();
  let store: DocumentStore | undefined;
  try {
    await writeFile(path, JSON.stringify(initial.document));
    store = await DocumentStore.open(path);
    await store.execute("update_elements", { updates: [{ id: "node", fields: { x: 60 } }] });
    await store.persistRecovery();
    const journal = protocol.recoveryJournalPath(path), committed = await readFile(journal, "utf8");
    await store.execute("set_tool", { tool: "freedraw" }, owner);
    await store.execute("ui.pointer", { phase: "down", x: 100, y: 500 }, owner);
    await store.execute("ui.pointer_moves", { moves: Array.from({ length: 64 }, (_, index) => ({ x: 100 + index, y: 500 + Math.sin(index) * 10 })) }, owner);
    await store.execute("ui.scroll", { deltaX: 12, deltaY: 24 }, foreign);
    await store.execute("set_viewport", { scrollX: 30, scrollY: 40, width: 800, height: 600 }, foreign);
    await store.persistRecovery();
    expect(await readFile(journal, "utf8")).toBe(committed);
    const reopened = await DocumentStore.open(path);
    try {
      expect(reopened.recovery?.recovered).toBe(true);
      expect(reopened.document.elements.map(element => element.id)).toEqual(initial.document.elements.map(element => element.id));
      expect(reopened.document.elements.find(element => element.id === "node")?.x).toBe(60);
    } finally { reopened.dispose(); }
    await store.execute("cancel_gesture", {}, owner);
    await store.execute("undo"); expect(store.dirty).toBe(false);
  } finally {
    store?.dispose(); initial.dispose();
    if (stateHome === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = stateHome;
    await rm(directory, { recursive: true, force: true });
  }
});

test("Shift+digit zoom shortcuts reach their source actions from Linux symbols and physical digits", async () => {
  const viewport = (store: DocumentStore) => [store.ui.zoom, store.ui.scrollX, store.ui.scrollY];
  const fixture = async () => {
    const store = new DocumentStore();
    await store.execute("set_viewport", { width: 1000, height: 800, zoom: 0.5, scrollX: 3000, scrollY: -2000 });
    await store.execute("create_elements", { elements: [
      { id: "a", type: "rectangle", x: 0, y: 0, width: 100, height: 80 },
      { id: "b", type: "rectangle", x: 900, y: 700, width: 100, height: 80 },
    ] });
    await store.execute("select", { ids: ["b"] });
    return store;
  };
  for (const [action, symbol, digit] of [["zoomToFit", "!", "1"], ["zoomToFitSelectionInViewport", "@", "2"], ["zoomToFitSelection", "#", "3"], ["resetZoom", ")", "0"]] as const) {
    const expected = await fixture();
    await expected.execute("run_action", { name: action });
    const before = await fixture();
    expect(viewport(expected)).not.toEqual(viewport(before));
    for (const key of [{ key: symbol }, { key: digit, shift: true }]) {
      const store = await fixture();
      await store.execute("canvas_input", { event: { type: "key", ...key } });
      expect([action, key, viewport(store)]).toEqual([action, key, viewport(expected)]);
    }
  }
  for (const key of ["", "!@"]) {
    const store = await fixture(), before = viewport(store);
    await store.execute("canvas_input", { event: { type: "key", key } });
    expect([key, viewport(store)]).toEqual([key, before]);
  }
});
