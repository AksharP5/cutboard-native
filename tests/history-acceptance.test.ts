import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serializeAsJSON } from "@excalidraw/excalidraw/data/json";
import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { semanticDocumentHash } from "../engine/history";
import { cleanAppStateForExport } from "../engine/upstream";

const temporary: string[] = [];
afterEach(async () => { await Promise.all(temporary.splice(0).map(path => rm(path, { recursive: true, force: true }))); });

test("canonical scene settings agree across open, import, source actions, undo, redo and save", async () => {
  const folder = await mkdtemp(join(tmpdir(), "cutboard-history-acceptance-")); temporary.push(folder);
  const incoming = join(folder, "source.excalidraw"), owned = join(folder, "owned.excalidraw");
  const source = parseDocument({ type: "excalidraw", elements: [{ id: "imported", type: "rectangle", x: 300, y: 100, width: 100, height: 80, groupIds: ["team"] }], appState: {
    gridSize: 40, gridStep: 10, gridModeEnabled: true, viewBackgroundColor: "#112233", lockedMultiSelections: { team: true },
  } });
  await writeFile(incoming, serializeAsJSON(source.elements, source.appState, source.files, "local"));
  const expected = cleanAppStateForExport(source.appState), opened = await DocumentStore.open(incoming);
  expect(cleanAppStateForExport(opened.document.appState)).toEqual(expected); expect(opened.ui.gridSize).toBe(40);

  const store = new DocumentStore();
  await store.execute("create_elements", { elements: [{ id: "original", type: "ellipse", x: 0, y: 0, width: 100, height: 80 }] });
  await store.execute("save", { path: owned });
  await store.execute("set_viewport", { theme: "dark", zoom: 2, scrollX: 60, scrollY: 80 });
  const original = semanticDocumentHash(store.document);
  await store.execute("import_file", { path: incoming });
  expect(cleanAppStateForExport(store.document.appState)).toEqual(expected); expect(store.ui.gridSize).toBe(40);
  expect(store.ui).toMatchObject({ theme: "dark", zoom: 2, scrollX: 60, scrollY: 80 });
  const imported = semanticDocumentHash(store.document);
  await store.execute("run_action", { name: "zoomIn" });
  expect(cleanAppStateForExport(store.document.appState)).toEqual(expected);
  const zoom = store.ui.zoom;
  await store.execute("undo");
  expect(semanticDocumentHash(store.document)).toBe(original); expect(store.ui.gridSize).toBeNull(); expect(store.dirty).toBe(false);
  await store.execute("redo");
  expect(semanticDocumentHash(store.document)).toBe(imported); expect(store.ui.gridSize).toBe(40); expect(store.dirty).toBe(true);
  expect(store.ui.theme).toBe("dark"); expect(store.ui.zoom).toBe(zoom);
  await store.execute("save"); expect(store.dirty).toBe(false);
  const reopened = await DocumentStore.open(owned);
  expect(semanticDocumentHash(reopened.document)).toBe(imported); expect(reopened.ui.gridSize).toBe(40); expect(reopened.dirty).toBe(false);
  expect(JSON.parse(await readFile(owned, "utf8")).appState).toEqual(expected);
});

test("native grid viewport settings are immediately persistent and remain outside drawing undo", async () => {
  const folder = await mkdtemp(join(tmpdir(), "cutboard-history-grid-")); temporary.push(folder);
  const file = join(folder, "drawing.excalidraw"), store = new DocumentStore();
  await store.execute("set_viewport", { gridSize: 40 });
  expect(store.document.appState).toMatchObject({ gridSize: 40, gridModeEnabled: true, objectsSnapModeEnabled: false });
  expect(store.dirty).toBe(true);
  await store.execute("save", { path: file });
  await store.execute("create_elements", { elements: [{ id: "shape", type: "rectangle", x: 0, y: 0, width: 80, height: 60 }] });
  await store.execute("undo");
  expect(store.document.appState).toMatchObject({ gridSize: 40, gridModeEnabled: true }); expect(store.ui.gridSize).toBe(40); expect(store.dirty).toBe(false);
  const opened = await DocumentStore.open(file);
  expect(opened.ui.gridSize).toBe(40); expect(opened.dirty).toBe(false);
  await store.execute("set_viewport", { gridSize: null });
  expect(store.document.appState.gridModeEnabled).toBe(false); expect(store.dirty).toBe(true);
});
