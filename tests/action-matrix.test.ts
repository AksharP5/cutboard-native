import { afterAll, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { DocumentStore } from "../engine/document.ts";
import { createNativeCanvas, getDefaultAppState, isTextElement } from "../engine/upstream.ts";
import { contextMenuActions } from "../engine/actions.ts";

const directory = await mkdtemp(join(tmpdir(), "cutboard-action-matrix-"));
afterAll(() => rm(directory, { recursive: true, force: true }));
const covered = new Set<string>();
const disabled = new Set<string>();
async function action(store: DocumentStore, name: string, data?: unknown) {
  covered.add(name);
  const manifest = z.object({ actions: z.array(z.object({ name: z.string(), enabled: z.boolean() })) }).parse(await store.execute("get_actions"));
  if (manifest.actions.find(entry => entry.name === name)?.enabled === false) disabled.add(name);
  try { return await store.execute("run_action", { name, data }); }
  catch (error) { throw new Error(`${name}: ${error instanceof Error ? error.message : String(error)}`); }
}
function item(store: DocumentStore, id = "a") {
  const element = store.document.elements.find(element => element.id === id && !element.isDeleted);
  if (!element) throw new Error(`Missing live element ${id}`);
  return element;
}
const live = (store: DocumentStore) => store.document.elements.filter(element => !element.isDeleted);
function content(store: DocumentStore) {
  return structuredClone(live(store).map(({ version: _version, versionNonce: _nonce, updated: _updated, index: _index, ...element }) => element));
}
const rectangle = (id: string, x = 0, y = 0) => ({ id, type: "rectangle", x, y, width: 100, height: 80 });
type Fixture = "shape" | "text" | "bound" | "arrow" | "line" | "freehand" | "image" | "three" | "frame";
async function fixture(type: Fixture = "shape") {
  const store = new DocumentStore();
  if (type === "image") {
    const image = createNativeCanvas(80, 40); image.getContext("2d").fillRect(0, 0, 80, 40);
    await store.execute("paste_image", { data: (await image.encode("png")).toString("base64"), mimeType: "image/png", x: 20, y: 40 });
    return store;
  }
  const elements = type === "text" ? [{ id: "a", type: "text", x: 0, y: 0, text: "Alpha beta gamma", width: 120, autoResize: false }]
    : type === "bound" ? [{ ...rectangle("a"), label: { text: "Bound label" } }]
    : type === "arrow" || type === "line" ? [{ id: "a", type, x: 0, y: 0, points: type === "line" ? [[0, 0], [120, 70], [200, 0], [220, 120]] : [[0, 0], [120, 70], [200, 0]], endArrowhead: type === "arrow" ? "arrow" : null }]
    : type === "freehand" ? [{ id: "a", type: "freedraw", x: 0, y: 0, points: [[0, 0], [30, 10], [60, 0]], pressures: [0.2, 0.8, 0.2], simulatePressure: false }]
    : type === "three" ? [rectangle("a"), rectangle("b", 300, 150), rectangle("c", 360, 200)]
    : type === "frame" ? [{ id: "frame", type: "frame", x: -30, y: -30, width: 500, height: 300, children: [] }, { ...rectangle("a"), frameId: "frame" }, { ...rectangle("b", 250, 100), frameId: "frame" }]
    : [rectangle("a"), rectangle("b", 220, 140)];
  await store.execute("create_elements", { elements });
  await store.execute("select", { ids: type === "three" ? ["a", "b", "c"] : type === "frame" ? ["frame"] : ["a"] });
  return store;
}

test("property actions change the intended element and preserve content undo", async () => {
  const cases: { name: string; fixture?: Fixture; data?: unknown; patch: Record<string, unknown> }[] = [
    { name: "changeStrokeColor", data: { color: "#be123c" }, patch: { strokeColor: "#be123c" } },
    { name: "changeBackgroundColor", data: { color: "#dbeafe" }, patch: { backgroundColor: "#dbeafe" } },
    { name: "changeFillStyle", data: "solid", patch: { fillStyle: "solid" } },
    { name: "changeStrokeWidth", data: "bold", patch: { strokeWidth: 4 } },
    { name: "changeSloppiness", data: 2, patch: { roughness: 2 } },
    { name: "changeStrokeStyle", data: "dashed", patch: { strokeStyle: "dashed" } },
    { name: "changeOpacity", data: 35, patch: { opacity: 35 } },
    { name: "changeRoundness", data: "round", patch: { roundness: { type: 3 } } },
    { name: "changeFontSize", fixture: "text", data: 32, patch: { fontSize: 32 } },
    { name: "changeFontFamily", fixture: "text", data: { currentItemFontFamily: 6, currentHoveredFontFamily: null }, patch: { fontFamily: 6 } },
    { name: "changeTextAlign", fixture: "text", data: "right", patch: { textAlign: "right" } },
    { name: "changeVerticalAlign", fixture: "bound", data: "top", patch: { verticalAlign: "top" } },
    { name: "changeArrowhead", fixture: "arrow", data: { position: "end", type: "diamond" }, patch: { endArrowhead: "diamond" } },
    { name: "changeArrowType", fixture: "arrow", data: "elbow", patch: { elbowed: true } },
    { name: "changeFreedrawMode", fixture: "freehand", data: "constant", patch: { strokeOptions: { variability: "constant" } } },
    { name: "changeElementType", data: { type: "diamond" }, patch: { type: "diamond" } },
    { name: "autoResize", fixture: "text", patch: { autoResize: true } },
  ];
  const failures: string[] = [];
  for (const entry of cases) {
    try {
      const store = await fixture(entry.fixture);
      if (entry.name === "changeRoundness") await store.execute("update_elements", { updates: [{ id: "a", fields: { roundness: null } }] });
      const before = content(store);
      await action(store, entry.name, entry.data);
      const target = entry.fixture === "bound" ? live(store).find(isTextElement) : item(store);
      expect(target).toMatchObject(entry.patch);
      expect(content(store)).not.toEqual(before);
      await store.execute("undo"); expect(content(store)).toEqual(before);
    } catch (error) { failures.push(`${entry.name}: ${error instanceof Error ? error.message : String(error)}`); }
  }
  const text = await fixture("text"); const original = item(text).height;
  await action(text, "increaseFontSize"); expect(item(text).height).toBeGreaterThan(original);
  await action(text, "decreaseFontSize"); expect(item(text).height).toBeCloseTo(original, 0);
  const bucket = await fixture(); const before = structuredClone(bucket.document.elements);
  await action(bucket, "changeBucketFillBackgroundColor", { currentItemBackgroundColor: "#aaffaa" });
  expect(bucket.ui.style.backgroundColor).toBe("#aaffaa"); expect(bucket.document.elements).toEqual(before);
  const arrow = await fixture("arrow"); const document = structuredClone(arrow.document);
  expect(await action(arrow, "changeArrowProperties")).toMatchObject({ applied: false });
  expect(arrow.document).toEqual(document); // Upstream's panel container is deliberately not an operation.
  expect(failures).toEqual([]);
});

test("ordering, geometry, groups, locks, and style clipboard act on source selection", async () => {
  const failures: string[] = [];
  const transforms = ["alignTop", "alignBottom", "alignLeft", "alignRight", "alignVerticallyCentered", "alignHorizontallyCentered", "distributeHorizontally", "distributeVertically", "flipHorizontal", "flipVertical"];
  for (const name of transforms) {
    try {
      const store = await fixture(name.startsWith("flip") ? "arrow" : "three"); const before = content(store);
      await action(store, name); expect(content(store)).not.toEqual(before);
      expect(live(store)).toHaveLength(before.length); await action(store, "undo"); expect(content(store)).toEqual(before);
      await action(store, "redo"); expect(content(store)).not.toEqual(before);
    } catch (error) { failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`); }
  }
  for (const [name, selected, expected] of [["sendBackward", "b", ["b", "a", "c"]], ["sendToBack", "c", ["c", "a", "b"]], ["bringForward", "a", ["b", "a", "c"]], ["bringToFront", "a", ["b", "c", "a"]]] as const) {
    const store = await fixture("three"); await store.execute("select", { ids: [selected] }); await action(store, name);
    expect(live(store).map(element => element.id)).toEqual([...expected]);
  }
  const store = await fixture(); await store.execute("select", { ids: ["a", "b"] });
  await action(store, "group"); const group = item(store).groupIds[0]; expect(group).toBeString(); expect(item(store, "b").groupIds).toContain(group!);
  await action(store, "ungroup"); expect(live(store).every(element => element.groupIds.length === 0)).toBe(true);
  await action(store, "toggleElementLock"); expect(live(store).every(element => element.locked)).toBe(true);
  await action(store, "unlockAllElements"); expect(live(store).every(element => !element.locked)).toBe(true);
  await store.execute("select", { ids: ["a"] }); await action(store, "changeStrokeColor", { color: "#ff0000" }); await action(store, "copyStyles");
  await store.execute("select", { ids: ["b"] }); await action(store, "pasteStyles"); expect(item(store, "b").strokeColor).toBe("#ff0000");
  const count = live(store).length; await action(store, "duplicateSelection"); expect(live(store)).toHaveLength(count + 1);
  await action(store, "deleteSelectedElements"); expect(live(store)).toHaveLength(count);
  await action(store, "selectAll"); expect(store.ui.selectedIds.sort()).toEqual(["a", "b"]);
  await action(store, "deselect"); expect(store.ui.selectedIds).toHaveLength(0);
  expect(failures).toEqual([]);
});

test("text wrapping, frames, and linear/crop editor state preserve document invariants", async () => {
  const store = await fixture("text");
  await store.execute("create_elements", { elements: [rectangle("box", 200)] }); await store.execute("select", { ids: ["a", "box"] });
  await action(store, "bindText"); expect(item(store, "a")).toMatchObject({ containerId: "box" }); expect(item(store, "box").boundElements).toContainEqual({ id: "a", type: "text" });
  await store.execute("select", { ids: ["box"] }); await action(store, "unbindText"); expect(item(store, "a")).toMatchObject({ containerId: null });
  await store.execute("select", { ids: ["a"] }); await action(store, "wrapTextInContainer");
  const wrapped = item(store, "a"); if (!isTextElement(wrapped)) throw new Error("Expected wrapped text"); expect(wrapped.containerId).toBeString();
  await store.execute("select", { ids: [wrapped.containerId!] }); const original = structuredClone(live(store));
  await action(store, "toggleWrap"); expect(live(store)).not.toEqual(original);
  await action(store, "toggleWrap"); expect(live(store).map(element => element.id).sort()).toEqual(original.map(element => element.id).sort());

  const frame = await fixture("frame"); await action(frame, "selectAllElementsInFrame"); expect(frame.ui.selectedIds.sort()).toEqual(["a", "b"]);
  await frame.execute("select", { ids: ["frame"] }); const before = content(frame);
  await action(frame, "removeAllElementsFromFrame"); expect(item(frame).frameId).toBeNull(); await action(frame, "undo"); expect(content(frame)).toEqual(before);
  await action(frame, "updateFrameRendering"); expect(frame.document.appState.frameRendering?.enabled).toBe(false);
  const wrapping = await fixture("three"); await action(wrapping, "wrapSelectionInFrame"); const wrappedFrame = live(wrapping).find(element => element.type === "frame"); expect(wrappedFrame).toBeDefined(); expect(item(wrapping).frameId).toBe(wrappedFrame!.id);
  await wrapping.execute("select", { ids: ["a", "b", "c"] }); await action(wrapping, "wrapSelectionInFrame"); expect(live(wrapping).some(element => element.type === "frame")).toBe(false);

  const line = await fixture("line"); await action(line, "toggleLinearEditor"); expect(line.document.appState.selectedLinearElement?.isEditing).toBe(true);
  await action(line, "finalize"); expect(line.document.appState.selectedLinearElement?.isEditing).toBe(false);
  await action(line, "togglePolygon"); expect(item(line)).toMatchObject({ polygon: true });
  const image = await fixture("image"); await action(image, "cropEditor"); expect(image.document.appState.croppingElementId).toBe(live(image)[0]!.id);
});

test("navigation and native interface actions change their actual host state", async () => {
  const toggles = [
    ["gridMode", "gridModeEnabled"], ["zenMode", "zenModeEnabled"], ["objectsSnapMode", "objectsSnapModeEnabled"],
    ["arrowBinding", "isBindingEnabled"], ["midpointSnapping", "isMidpointSnappingEnabled"], ["showHints", "showHints"], ["viewMode", "viewModeEnabled"],
  ] as const;
  const defaults = getDefaultAppState();
  for (const [name, property] of toggles) {
    const store = await fixture(); const before = structuredClone(store.document.elements);
    await action(store, name); expect(store.document.appState[property]).toBe(!defaults[property]); expect(store.document.elements).toEqual(before);
    await action(store, name); expect(store.document.appState[property]).toBe(defaults[property]);
  }
  for (const [name, property] of [["toggleFullScreen", "fullscreen"], ["commandPalette", "commandPaletteOpen"], ["elementStats", "statsOpen"], ["stats", "statsOpen"], ["toggleShortcuts", "shortcutsOpen"], ["searchMenu", "searchOpen"], ["hyperlink", "hyperlinkOpen"], ["toggleShapeSwitch", "shapeSwitchOpen"]] as const) {
    const store = await fixture(); const before = structuredClone(store.document.elements);
    await action(store, name); expect(store.ui[property]).toBe(true); expect(store.document.elements).toEqual(before);
  }
  const link = await fixture(); await link.execute("save", { path: join(directory, "linked.excalidraw") }); await action(link, "linkToElement"); expect(link.document.appState.openDialog).toMatchObject({ name: "elementLinkSelector", sourceElementId: "a" });
  const theme = await fixture(); await action(theme, "toggleTheme"); expect(theme.ui.theme).toBe("dark"); await action(theme, "toggleTheme"); expect(theme.ui.theme).toBe("light");
  for (const name of ["zoomIn", "zoomOut", "resetZoom", "zoomToFit", "zoomToFitSelection", "zoomToFitSelectionInViewport"]) {
    const store = await fixture("three"); await store.execute("set_viewport", { zoom: name === "zoomOut" ? 1.5 : 2, scrollX: 333, scrollY: 222, width: 1000, height: 700 });
    const before = [store.ui.zoom, store.ui.scrollX, store.ui.scrollY];
    await action(store, name); const after = [store.ui.zoom, store.ui.scrollX, store.ui.scrollY]; expect(after).not.toEqual(before); expect(after.every(Number.isFinite)).toBe(true);
  }
  for (const [name, data, property] of [["changeProjectName", "Matrix drawing", "name"], ["changeExportBackground", false, "exportBackground"], ["changeExportEmbedScene", true, "exportEmbedScene"], ["changeExportScale", 2, "exportScale"], ["exportWithDarkMode", true, "exportWithDarkMode"]] as const) {
    const store = await fixture(); await action(store, name, data); expect(store.document.appState[property]).toBe(data);
  }
  const background = await fixture(); await action(background, "changeViewBackgroundColor", { viewBackgroundColor: "#f0f9ff" }); expect(background.document.appState.viewBackgroundColor).toBe("#f0f9ff");
});

test("clipboard, files, history, clear, and libraries perform their native effects", async () => {
  const store = await fixture("bound");
  const copied = z.object({ text: z.string() }).parse(await action(store, "copy")); expect(JSON.parse(copied.text).type).toBe("excalidraw/clipboard");
  expect(z.object({ text: z.string() }).parse(await action(store, "copyText")).text).toBe("Bound\nlabel");
  const before = content(store);
  await action(store, "cut"); expect(live(store)).toHaveLength(0); await action(store, "undo"); expect(content(store)).toEqual(before);
  await action(store, "paste", { text: copied.text, x: 300, y: 100 }); expect(live(store)).toHaveLength(before.length * 2);
  for (const [name, format] of [["copyAsPng", "png"], ["copyAsSvg", "svg"]] as const) {
    const result = z.object({ mimeType: z.string(), data: z.string(), clipboard: z.object({ data: z.string() }) }).parse(await action(store, name));
    expect(result.mimeType).toBe(format === "png" ? "image/png" : "image/svg+xml"); expect(result.clipboard.data).toBe(result.data);
    expect(format === "png" ? Buffer.from(result.data, "base64").subarray(1, 4).toString() : result.data).toContain(format === "png" ? "PNG" : "<svg");
  }
  await action(store, "addToLibrary"); expect(z.object({ items: z.array(z.unknown()) }).parse(await store.execute("library_get")).items).toHaveLength(1);
  const saved = join(directory, "owned.excalidraw"), copy = join(directory, "copy.excalidraw"), imported = join(directory, "imported.excalidraw");
  await store.execute("save", { path: saved }); await action(store, "changeStrokeColor", { color: "#ff0000" }); await action(store, "saveToActiveFile");
  expect(JSON.parse(await readFile(saved, "utf8")).elements.some((element: { strokeColor: string }) => element.strokeColor === "#ff0000")).toBe(true);
  const copiedFile = z.object({ copy: z.boolean() }).parse(await action(store, "saveFileToDisk", { path: copy })); expect(copiedFile.copy).toBe(true); expect(store.filePath).toBe(saved);
  const source = await fixture("text"); await writeFile(imported, JSON.stringify(source.document)); await action(store, "loadScene", { path: imported });
  expect(store.filePath).toBe(saved); expect(live(store)).toHaveLength(1); expect(live(store)[0]?.type).toBe("text");
  await store.execute("select", { ids: ["a"] }); const deepLink = z.object({ text: z.string() }).parse(await action(store, "copyElementLink"));
  expect(new URL(deepLink.text).searchParams.get("document")).toBe(saved);
  const beforeClear = content(store); await action(store, "clearCanvas"); expect(live(store)).toHaveLength(0); await action(store, "undo"); expect(content(store)).toEqual(beforeClear);
});

test("every advertised local action has an exercised representative case", async () => {
  const manifest = z.object({ actions: z.array(z.object({ name: z.string(), available: z.boolean() })) }).parse(await new DocumentStore().execute("get_actions"));
  expect(manifest.actions.filter(entry => entry.available && !covered.has(entry.name)).map(entry => entry.name)).toEqual([]);
  expect(manifest.actions.filter(entry => !entry.available).map(entry => entry.name).sort()).toEqual(["createContainerFromText", "goToCollaborator", "minimap"]);
  expect([...disabled]).toEqual([]);
});

test("source context-menu composition follows selection type and view mode", async () => {
  async function menu(store: DocumentStore, type: "canvas" | "element", viewModeEnabled = false) {
    const state = { ...getDefaultAppState(), ...store.document.appState, width: store.ui.width, height: store.ui.height, offsetLeft: 0, offsetTop: 0, viewModeEnabled, selectedElementIds: Object.fromEntries(store.ui.selectedIds.map(id => [id, true as const])) };
    return contextMenuActions({ elements: store.document.elements, appState: state, files: store.document.files, filePath: store.filePath }, type);
  }
  const names = (items: Awaited<ReturnType<typeof menu>>) => items.filter(item => item !== "separator").map(item => item.name);
  const canvas = await menu(new DocumentStore(), "canvas");
  expect(names(canvas)).toContain("paste"); expect(names(canvas)).not.toContain("copyAsPng"); expect(names(canvas)).not.toContain("deleteSelectedElements");
  expect(canvas[0]).not.toBe("separator"); expect(canvas.at(-1)).not.toBe("separator"); expect(canvas.some((item, index) => item === "separator" && canvas[index + 1] === "separator")).toBe(false);
  const bound = await menu(await fixture("bound"), "element");
  expect(names(bound)).toContain("copyText"); expect(names(bound)).toContain("unbindText"); expect(names(bound)).not.toContain("cropEditor");
  const image = await menu(await fixture("image"), "element"); expect(names(image)).toContain("cropEditor"); expect(names(image)).not.toContain("copyText");
  const frame = await menu(await fixture("frame"), "element"); expect(names(frame)).toContain("selectAllElementsInFrame"); expect(names(frame)).toContain("removeAllElementsFromFrame");
  const line = await menu(await fixture("line"), "element"); expect(names(line)).toContain("toggleLinearEditor");
  const viewElement = await menu(await fixture("bound"), "element", true); expect(names(viewElement)).toEqual(["copy", "copyAsPng", "copyAsSvg", "copyText"]);
  const viewCanvas = await menu(await fixture(), "canvas", true); expect(names(viewCanvas)).toContain("viewMode"); expect(names(viewCanvas)).not.toContain("paste");
  const grid = viewCanvas.find(item => item !== "separator" && item.name === "gridMode"); expect(grid !== "separator" && grid?.checked).toBe(false);
  const copy = bound.find(item => item !== "separator" && item.name === "copy"); expect(copy !== "separator" && copy?.shortcut).toContain("Ctrl");
});
