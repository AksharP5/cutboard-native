import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { DocumentHistory } from "../engine/history";
import { assertElementMetadata } from "../engine/protocol";
import { getDefaultAppState, newElementWith, Store, StoreChange, StoreDelta, StoreSnapshot, type AppState } from "../engine/upstream";

const temporary: string[] = [];
afterEach(async () => { await Promise.all(temporary.splice(0).map(path => rm(path, { recursive: true, force: true }))); });
async function directory() { const path = await mkdtemp(join(tmpdir(), "cutboard-metadata-")); temporary.push(path); return path; }
const rectangle = { id: "a", type: "rectangle", index: "a0", x: 0, y: 0, width: 100, height: 80 };
const envelope = (elements: unknown[]) => ({ type: "excalidraw", version: 2, source: "metadata-test", elements });
const stateOf = (store: DocumentStore) => ({ document: structuredClone(store.document), ui: structuredClone(store.ui), revision: store.revision, dirty: store.dirty });

describe("element metadata boundaries", () => {
  test("source restoration keeps safe metadata and legacy defaults while ordinary and lower-version edits retain history", async () => {
    for (const version of [undefined, 0, 41, Number.MAX_SAFE_INTEGER]) {
      const restored = parseDocument(envelope([{ ...rectangle, version, versionNonce: -17, updated: -1 }]));
      expect(restored.elements[0]!.version).toBe(version || 1);
      expect(restored.elements[0]!.versionNonce).toBe(-17); expect(restored.elements[0]!.updated).toBe(-1);
    }
    const store = new DocumentStore(), folder = await directory(), path = join(folder, "lower.excalidraw");
    await store.execute("create_elements", { elements: [{ ...rectangle, version: 41, versionNonce: 0 }] });
    expect(store.document.elements[0]!.version).toBe(41);
    await store.execute("update_elements", { updates: [{ id: "a", fields: { x: 20 } }] });
    await store.execute("undo"); expect(store.document.elements[0]!.x).toBe(0);
    await store.execute("redo"); expect(store.document.elements[0]!.x).toBe(20);
    const previousVersion = store.document.elements[0]!.version;
    await writeFile(path, JSON.stringify(envelope([{ ...rectangle, x: 900, version: 1 }])));
    await store.execute("import_file", { path });
    expect(store.document.elements[0]!.version).toBeGreaterThan(previousVersion); expect(store.document.elements[0]!.x).toBe(900);
    await store.execute("undo"); expect(store.document.elements[0]!.x).toBe(20);
    await store.execute("redo"); expect(store.document.elements[0]!.x).toBe(900);
  });

  test("external nonfinite, fractional and unsafe metadata reject create and parse before changing the scene", async () => {
    const store = new DocumentStore(), initial = stateOf(store);
    for (const field of ["version", "versionNonce", "updated"] as const) {
      for (const value of [NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1, null]) {
        const element = { ...rectangle, [field]: value };
        expect(() => parseDocument(envelope([element]))).toThrow();
        await expect(store.execute("create_elements", { elements: [element] })).rejects.toThrow();
        expect(stateOf(store)).toEqual(initial);
      }
    }
    expect(() => parseDocument(envelope([{ ...rectangle, version: -1 }]))).toThrow();
    const corrupt = parseDocument(envelope([rectangle]));
    corrupt.elements[0] = { ...corrupt.elements[0]!, version: Number.MAX_SAFE_INTEGER + 1 };
    expect(() => new DocumentStore(corrupt)).toThrow("exhausted");
  });

  test("source restoration and aggregate scene versions cannot overflow silently", () => {
    expect(() => parseDocument(envelope([{ ...rectangle, index: undefined, version: Number.MAX_SAFE_INTEGER }]))).toThrow("exhausted");
    const a = parseDocument(envelope([{ ...rectangle, version: Number.MAX_SAFE_INTEGER }])).elements[0]!;
    const b = { ...a, id: "b", index: "a1" as typeof a.index, version: 1, isDeleted: true };
    expect(() => assertElementMetadata([a, b])).toThrow("aggregate");
    expect(() => parseDocument(envelope([a, b]))).toThrow("aggregate");
  });

  test("invalid file metadata preserves the live document, redo and original files", async () => {
    const folder = await directory(), path = join(folder, "owned.excalidraw"), incoming = join(folder, "invalid.excalidraw");
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [rectangle] }); await store.execute("save", { path });
    await store.execute("update_elements", { updates: [{ id: "a", fields: { x: 20 } }] }); await store.execute("undo");
    await writeFile(incoming, JSON.stringify(envelope([{ ...rectangle, version: Number.MAX_SAFE_INTEGER + 1 }])));
    const before = stateOf(store), ownedBytes = await readFile(path, "utf8"), inputBytes = await readFile(incoming, "utf8");
    await expect(store.execute("import_file", { path: incoming })).rejects.toThrow();
    expect(stateOf(store)).toEqual(before); expect(await readFile(path, "utf8")).toBe(ownedBytes); expect(await readFile(incoming, "utf8")).toBe(inputBytes);
    await store.execute("redo"); expect(store.document.elements[0]!.x).toBe(20);
  });

  test("exhausted updates, undo and replacement imports fail atomically without rebasing valid counters", async () => {
    const folder = await directory(), path = join(folder, "owned.excalidraw"), incoming = join(folder, "lower.excalidraw"), store = new DocumentStore();
    await store.execute("create_elements", { elements: [{ ...rectangle, version: Number.MAX_SAFE_INTEGER - 1 }] });
    await store.execute("update_elements", { updates: [{ id: "a", fields: { x: 1 } }] });
    expect(store.document.elements[0]!.version).toBe(Number.MAX_SAFE_INTEGER);
    await store.execute("save", { path });
    const libraryElements = parseDocument(envelope([{ ...rectangle, id: "library-element" }])).elements;
    await writeFile(incoming, JSON.stringify({ ...envelope([{ ...rectangle, x: 900, version: 1 }]), cutboardLibrary: [{ id: "incoming-library", created: 1, status: "unpublished", elements: libraryElements }] }));
    const before = stateOf(store), bytes = await readFile(path, "utf8");
    for (const [method, params] of [
      ["update_elements", { updates: [{ id: "a", fields: { x: 2 } }] }],
      ["undo", {}], ["undo", {}], ["import_file", { path: incoming }],
    ] as const) {
      await expect(store.execute(method, params)).rejects.toMatchObject({ code: "VERSION_EXHAUSTED" });
      expect(stateOf(store)).toEqual(before);
    }
    await writeFile(incoming, JSON.stringify(envelope([])));
    await expect(store.execute("import_file", { path: incoming })).rejects.toMatchObject({ code: "VERSION_EXHAUSTED" });
    expect(stateOf(store)).toEqual(before);
    expect(await readFile(path, "utf8")).toBe(bytes); expect((await store.snapshot()).canUndo).toBe(true); expect((await store.snapshot()).canRedo).toBe(false);
    expect((await store.execute("library_get") as { items: unknown[] }).items).toEqual([]);
  });

  test("aggregate overflow cancels pointer moves and restores the exact document on every retry", async () => {
    const store = new DocumentStore(), first = Math.floor(Number.MAX_SAFE_INTEGER / 2);
    await store.execute("create_elements", { elements: [{ ...rectangle, version: first }, { ...rectangle, id: "b", index: "a1", x: 300, version: Number.MAX_SAFE_INTEGER - first }] });
    const before = structuredClone(store.document);
    for (let attempt = 0; attempt < 2; attempt++) {
      await store.execute("ui.pointer", { phase: "down", x: 40, y: 40 });
      await expect(store.execute("ui.pointer", { phase: "move", x: 70, y: 70 })).rejects.toMatchObject({ code: "VERSION_EXHAUSTED" });
      expect(store.document).toEqual(before);
      expect(store.hasPendingGesture).toBe(false);
      expect(await store.snapshot()).toMatchObject({ canUndo: true, canRedo: false });
    }
    store.dispose();
  });

  test.each([10, 11])("aggregate overflow with %i remaining versions rolls back both list-duplicate captures and preserves history and extensions", async remaining => {
    const document = parseDocument({ ...envelope([]), extension: { retained: [1, 2] }, appState: { futureSetting: { retained: true } } });
    const store = new DocumentStore(document);
    try {
      await store.execute("add_text", { text: "1. First", x: 0, y: 0 });
      const textId = store.document.elements[0]!.id;
      await store.execute("create_elements", { elements: [{ ...rectangle, id: "padding", index: "a1", x: 1000, y: 1000, version: Number.MAX_SAFE_INTEGER - remaining }] });
      const before = structuredClone(store.document), dirty = store.dirty;
      for (let attempt = 0; attempt < 2; attempt++) {
        await store.execute("ui.pointer", { phase: "down", x: 30, y: 12, alt: true });
        await store.execute("ui.pointer", { phase: "move", x: 70, y: 52, alt: true });
        expect(store.document.elements.some(element => element.type === "text" && element.originalText === "2. First")).toBe(true);
        expect(store.hasPendingGesture).toBe(true);
        // Drop restores the original marker for the drag's capture, then advances it in its own undo step.
        await expect(store.execute("ui.pointer", { phase: "up", x: 80, y: 62, alt: true })).rejects.toMatchObject({ code: "VERSION_EXHAUSTED" });
        expect(store.document).toEqual(before); expect(store.dirty).toBe(dirty);
        expect(store.hasPendingGesture).toBe(false); expect(store.ui.textSessionId).toBeUndefined();
        expect(await store.snapshot()).toMatchObject({ canUndo: true, canRedo: false });
      }
      await store.execute("undo");
      expect(store.document.elements.filter(element => !element.isDeleted).map(element => element.id)).toEqual([textId]);
      await store.execute("redo");
      expect(store.document.elements.filter(element => !element.isDeleted).map(element => element.id)).toEqual([textId, "padding"]);
      expect(store.document.extension).toEqual(before.extension);
      expect(Reflect.get(store.document.appState, "futureSetting")).toEqual({ retained: true });
    } finally { store.dispose(); }
  });

  test("a failed second duplicate capture discards queued source actions and preserves redo and retry", async () => {
    const store = new DocumentStore();
    try {
      await store.execute("add_text", { text: "1. First", x: 0, y: 0 });
      const textId = store.document.elements[0]!.id;
      await store.execute("create_elements", { elements: [{ ...rectangle, id: "redo", index: "a1", x: 1000 }] });
      await store.execute("undo");
      await store.execute("select", { ids: [textId] });
      const before = structuredClone(store.document), dirty = store.dirty;
      await store.execute("ui.pointer", { phase: "down", x: 30, y: 12, alt: true });
      await store.execute("ui.pointer", { phase: "move", x: 70, y: 52, alt: true });
      let commits = 0, leaked = false;
      const commit = Store.prototype.commit;
      const failure = spyOn(Store.prototype, "commit").mockImplementation(function(this: Store, ...args: Parameters<Store["commit"]>) {
        if (++commits === 2) {
          const next = StoreSnapshot.create(this.snapshot.elements, { ...this.snapshot.appState, viewBackgroundColor: "#ff0000" });
          this.scheduleMicroAction({ action: "IMMEDIATELY", change: StoreChange.create(this.snapshot, next), delta: StoreDelta.calculate(this.snapshot, next) });
          this.onDurableIncrementEmitter.on(() => { leaked = true; });
          throw new Error("second capture failed with queued source actions");
        }
        return commit.apply(this, args);
      });
      try { await expect(store.execute("ui.pointer", { phase: "up", x: 80, y: 62, alt: true })).rejects.toThrow("second capture failed with queued source actions"); }
      finally { failure.mockRestore(); }
      expect(commits).toBe(2); expect(store.document).toEqual(before); expect(store.dirty).toBe(dirty);
      expect(store.hasPendingGesture).toBe(false); expect(store.ui.textSessionId).toBeUndefined();
      expect(await store.snapshot()).toMatchObject({ canUndo: true, canRedo: true });
      await store.execute("redo");
      expect(store.document.elements.filter(element => !element.isDeleted).map(element => element.id)).toEqual([textId, "redo"]);
      await store.execute("undo");
      for (const phase of ["down", "move", "up"]) await store.execute("ui.pointer", { phase, x: phase === "down" ? 30 : 70, y: phase === "down" ? 12 : 52, alt: true });
      expect(store.ui.textSessionId).toBeDefined();
      await store.execute("finish_text_edit", { sessionId: store.ui.textSessionId, cancel: true });
      await store.execute("undo");
      expect(store.document.elements.flatMap(element => !element.isDeleted && element.type === "text" ? [element.originalText] : [])).toEqual(["1. First", "1. First"]);
      await store.execute("undo");
      expect(store.document.elements.filter(element => !element.isDeleted).map(element => element.id)).toEqual([textId]);
      expect(leaked).toBe(false);
    } finally { store.dispose(); }
  });

  test("failed text updates retain the last valid draft and lease, and failed bound-text entry restores its container", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [{ ...rectangle, type: "text", text: "Before", version: Number.MAX_SAFE_INTEGER - 2 }] });
    const { sessionId } = await store.execute("begin_text_edit", { id: "a" }) as { sessionId: string };
    await store.execute("update_text", { sessionId, text: "After" });
    const before = stateOf(store);
    await expect(store.execute("update_text", { sessionId, text: "Overflow" })).rejects.toMatchObject({ code: "VERSION_EXHAUSTED" });
    expect(stateOf(store)).toEqual(before); expect(store.ui.textSessionId).toBe(sessionId);
    await store.execute("finish_text_edit", { sessionId }); expect(store.ui.textSessionId).toBeUndefined();
    expect(store.document.elements[0]).toMatchObject({ originalText: "After", version: Number.MAX_SAFE_INTEGER });

    const empty = new DocumentStore();
    await empty.execute("create_elements", { elements: [{ ...rectangle, type: "text", text: "Before", version: Number.MAX_SAFE_INTEGER - 2 }] });
    const edit = await empty.execute("begin_text_edit", { id: "a" }) as { sessionId: string };
    await empty.execute("update_text", { sessionId: edit.sessionId, text: "" });
    const draft = stateOf(empty);
    await expect(empty.execute("finish_text_edit", { sessionId: edit.sessionId })).rejects.toMatchObject({ code: "VERSION_EXHAUSTED" });
    expect(stateOf(empty)).toEqual(draft); expect(empty.ui.textSessionId).toBe(edit.sessionId);
    await empty.execute("finish_text_edit", { sessionId: edit.sessionId, cancel: true });
    expect(empty.document.elements[0]).toMatchObject({ originalText: "Before", version: Number.MAX_SAFE_INTEGER - 2 });

    const bound = new DocumentStore();
    await bound.execute("create_elements", { elements: [{ ...rectangle, version: Number.MAX_SAFE_INTEGER }] });
    const initial = stateOf(bound);
    await expect(bound.execute("begin_text_edit", { id: "a" })).rejects.toMatchObject({ code: "VERSION_EXHAUSTED" });
    expect(stateOf(bound)).toEqual(initial); expect(bound.ui.textSessionId).toBeUndefined();
  });

  test("exhausted link confirmation keeps its original element and pending selector", async () => {
    const store = new DocumentStore(), folder = await directory();
    await store.execute("create_elements", { elements: [{ ...rectangle, version: Number.MAX_SAFE_INTEGER }] });
    await store.execute("save", { path: join(folder, "linked.excalidraw") });
    await store.execute("run_action", { name: "linkToElement" }); await store.execute("set_link_url", { link: "https://example.com" });
    const before = stateOf(store);
    await expect(store.execute("confirm_element_link")).rejects.toMatchObject({ code: "VERSION_EXHAUSTED" });
    expect(stateOf(store)).toEqual(before); expect(store.ui.elementLink?.link).toBe("https://example.com");
  });

  test("an exhausted source flowchart commit removes its preview and restores the original scene", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [{ ...rectangle, version: Number.MAX_SAFE_INTEGER }] });
    const before = structuredClone(store.document);
    await store.execute("ui.key", { key: "ArrowRight", ctrl: true }); expect(store.ui.flowchartActive).toBe(true);
    await expect(store.execute("ui.key", { key: "Control", phase: "up" })).rejects.toMatchObject({ code: "VERSION_EXHAUSTED" });
    expect(store.document).toEqual(before); expect(!!store.ui.flowchartActive).toBe(false); expect(store.ui.flowchartPendingIds ?? []).toEqual([]);
  });

  test("an exhausted undo after an invisible selection entry leaves the whole history traversal untouched", () => {
    let drawing = parseDocument(envelope([{ ...rectangle, version: Number.MAX_SAFE_INTEGER - 1 }]));
    const history = new DocumentHistory(drawing), state: AppState = { ...getDefaultAppState(), width: 1280, height: 800, offsetLeft: 0, offsetTop: 0 };
    drawing = history.capture({ ...drawing, elements: [newElementWith(drawing.elements[0]!, { x: 1 })] }, { appState: state }).document;
    drawing = history.capture(drawing, { appState: { ...state, selectedElementIds: { a: true } } }).document;
    const size = history.size, before = structuredClone(drawing);
    expect(size.undo).toBe(2);
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(() => history.undo(drawing, state)).toThrow("exhausted");
      expect(history.size).toEqual(size); expect(drawing).toEqual(before);
    }
  });
});
