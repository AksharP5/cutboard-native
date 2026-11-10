import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DocumentStore } from "../engine/document";
import { startServer } from "../engine/server";
import { commandManifest, parseRequest, recoveryJournalPath } from "../engine/protocol";
import { createNativeCanvas, isArrowElement, LinearElementEditor, Scene, computeBoundTextPosition, getBoundTextMaxWidth, isBoundToContainer, isTextElement, type ExcalidrawElement } from "../engine/upstream";
import { claimDocument } from "../engine/ownership";
import { LibraryStore } from "../engine/library";
import { LocaleStore } from "../engine/locale";
import { PreferencesStore } from "../engine/preferences";
import { StateSubscription } from "../engine/subscription";

const temporary: string[] = [];
afterEach(async () => { await Promise.all(temporary.splice(0).map(path => rm(path, { recursive: true, force: true }))); });
async function directory() { const path = await mkdtemp(join(tmpdir(), "cutboard-engine-")); temporary.push(path); return path; }
const rectangle = (id: string, x = 0) => ({ id, type: "rectangle", x, y: 0, width: 100, height: 80 });
const filledRectangle = (id: string, x = 0) => ({ ...rectangle(id, x), backgroundColor: "#ff0000", fillStyle: "solid" });
const liveElements = (elements: readonly ExcalidrawElement[]) => elements.filter(element => !element.isDeleted);
const sceneContent = (elements: readonly ExcalidrawElement[]) => liveElements(elements).map(({ version: _version, versionNonce: _nonce, updated: _updated, index: _index, boundElements, ...element }) => JSON.parse(JSON.stringify({ ...element, boundElements: boundElements ?? [] })) as unknown);

describe("shared document commands", () => {
  test("document kernel locks protect custom sockets and saved-copy targets", async () => {
    const folder = await directory(), runtime = process.env.XDG_RUNTIME_DIR;
    process.env.XDG_RUNTIME_DIR = folder;
    const path = join(folder, "open.excalidraw");
    let engine: Awaited<ReturnType<typeof startServer>> | undefined;
    try {
      engine = await startServer({ file: path, socket: join(folder, "first.sock"), autosave: false, library: new LibraryStore(join(folder, "library")), locale: new LocaleStore(join(folder, "preferences")), preferences: new PreferencesStore(join(folder, "preferences")) });
      await expect(startServer({ file: path, socket: join(folder, "second.sock"), autosave: false, library: new LibraryStore(join(folder, "library")), locale: new LocaleStore(join(folder, "preferences")), preferences: new PreferencesStore(join(folder, "preferences")) })).rejects.toThrow("already open in another engine");
      const store = await DocumentStore.open(join(folder, "source.excalidraw"));
      await store.execute("create_elements", { elements: [rectangle("source")] });
      await expect(store.execute("save", { path })).rejects.toThrow("already open in another engine");
      expect(await Bun.file(path).exists()).toBe(false);
      await engine.close(); engine = undefined;
      await store.execute("save", { path });
      expect(JSON.parse(await readFile(path, "utf8")).elements[0].id).toBe("source");
    } finally {
      await engine?.close();
      if (runtime === undefined) delete process.env.XDG_RUNTIME_DIR; else process.env.XDG_RUNTIME_DIR = runtime;
    }
  });
  test("a crashed owner releases its kernel document lock", async () => {
    const folder = await directory(), runtime = process.env.XDG_RUNTIME_DIR;
    process.env.XDG_RUNTIME_DIR = folder;
    const path = join(folder, "crash.excalidraw");
    const module = new URL("../engine/ownership.ts", import.meta.url).href;
    const child = Bun.spawn([process.execPath, "-e", `const {claimDocument}=await import(${JSON.stringify(module)});const release=await claimDocument(process.argv.at(-1));console.log("locked");await Bun.sleep(60000);await release();`, path], { env: { ...process.env }, stdout: "pipe", stderr: "pipe" });
    try {
      const reader = child.stdout.getReader();
      const ready = await Promise.race([reader.read(), Bun.sleep(5000).then(() => { throw new Error("Lock owner did not start"); })]);
      expect(new TextDecoder().decode(ready.value)).toContain("locked");
      await expect(claimDocument(path)).rejects.toThrow("already open in another engine");
      child.kill("SIGKILL"); await child.exited;
      const release = await claimDocument(path); await release();
      expect(await Bun.file(path).exists()).toBe(false);
    } finally {
      child.kill("SIGKILL"); await child.exited;
      if (runtime === undefined) delete process.env.XDG_RUNTIME_DIR; else process.env.XDG_RUNTIME_DIR = runtime;
    }
  });
  test("recovery retains committed unsaved scenes and detects changed explicit files", async () => {
    const folder = await directory(), originalStateHome = process.env.XDG_STATE_HOME;
    process.env.XDG_STATE_HOME = folder;
    try {
      const path = join(folder, "drawing.excalidraw"), store = await DocumentStore.open(path);
      await store.execute("create_elements", { elements: [rectangle("saved")] });
      await store.execute("save");
      await store.execute("create_elements", { elements: [rectangle("unsaved", 200)] });
      await store.execute("ui.pointer", { phase: "down", x: 250, y: 40 });
      await store.execute("ui.pointer", { phase: "move", x: 280, y: 70 });
      await store.persistRecovery();
      const journal = recoveryJournalPath(path);
      expect((await stat(journal)).mode & 0o777).toBe(0o600);
      expect((await stat(join(folder, "cutboard-native", "recovery"))).mode & 0o777).toBe(0o700);
      expect(JSON.parse(await readFile(path, "utf8")).elements).toHaveLength(1);
      const recovered = await DocumentStore.open(path);
      expect(liveElements(recovered.document.elements).map(el => el.id)).toEqual(["saved", "unsaved"]);
      expect(recovered.document.elements.find(el => el.id === "unsaved")!.x).toBe(200);
      expect(recovered.dirty).toBe(true);
      await writeFile(path, (await readFile(path, "utf8")) + " ");
      const conflict = await DocumentStore.open(path);
      expect(conflict.recovery?.diskConflict).toBe(true);
      await expect(conflict.execute("save")).rejects.toThrow("File changed outside Cutboard");
      await conflict.execute("save", { force: true }); await conflict.persistRecovery();
      expect(await Bun.file(journal).exists()).toBe(false);
      expect(JSON.parse(await readFile(path, "utf8")).elements).toHaveLength(2);
    } finally {
      if (originalStateHome === undefined) delete process.env.XDG_STATE_HOME;
      else process.env.XDG_STATE_HOME = originalStateHome;
    }
  });
  test("library previews and image sources survive cross-document export and import", async () => {
    const folder = await directory();
    const source = new DocumentStore(undefined, { library: new LibraryStore(join(folder, "source-library")) }), data = createNativeCanvas(8, 4).toBuffer("image/png").toString("base64");
    await source.execute("paste_image", { data, mimeType: "image/png", width: 80 });
    await source.execute("library_add", { name: "Image" });
    const library = await source.execute("library_get") as { items: { id: string; preview: { svg: string; width: number; height: number } }[] };
    expect(library.items[0]!.preview.svg).toContain("<svg");
    expect(library.items[0]!.preview.width).toBeGreaterThan(0);
    const path = join(await directory(), "images.excalidrawlib");
    await source.execute("library_export", { path });
    const target = new DocumentStore(undefined, { library: new LibraryStore(join(folder, "target-library")) });
    await target.execute("library_import", { path });
    const imported = await target.execute("library_get") as typeof library;
    await target.execute("library_insert", { id: imported.items[0]!.id, x: 50, y: 40 });
    const image = target.document.elements[0]!;
    if (image.type !== "image" || !image.fileId) throw new Error("Missing inserted image");
    expect(String(target.document.files[image.fileId]!.dataURL)).toBe(`data:image/png;base64,${data}`);
    expect([image.x, image.y]).toEqual([50, 40]);
    await target.execute("undo"); expect(liveElements(target.document.elements)).toHaveLength(0);
  });
  test("injected library changes stay outside scene history and preserve legacy extensions", async () => {
    const folder = await directory(), library = new LibraryStore(join(folder, "library"));
    const fixture = new DocumentStore(); await fixture.execute("create_elements", { elements: [rectangle("legacy-shape")] });
    const legacy = [{ id: "legacy-item", name: "Legacy", elements: fixture.document.elements, created: 123, vendor: { keep: true } }];
    fixture.document.cutboardLibrary = legacy;
    const path = join(folder, "legacy.excalidraw"); await fixture.execute("save", { path });
    const store = await DocumentStore.open(path, { library });
    const items = await store.execute("library_get") as { items: { id: string }[] };
    expect(items.items.map(item => item.id)).toEqual(["legacy-item"]);
    expect(store.document.cutboardLibrary).toEqual(legacy); expect(store.dirty).toBe(false);
    await store.execute("select", { ids: ["legacy-shape"] });
    await store.execute("library_add", { name: "Same selection" });
    await store.execute("library_remove", { ids: ["legacy-item"] });
    const revision = store.ui.libraryRevision;
    expect(store.dirty).toBe(false);
    expect((await store.snapshot()).canUndo).toBe(false);
    await store.execute("create_elements", { elements: [rectangle("edit", 200)] });
    await store.execute("undo"); expect(store.ui.libraryRevision).toBe(revision);
    await store.execute("discard_changes"); expect(store.ui.libraryRevision).toBe(revision);
    expect(store.document.cutboardLibrary).toEqual(legacy);
    const reopened = await DocumentStore.open(path, { library });
    expect((await reopened.execute("library_get") as typeof items).items).toEqual([]);
    expect(reopened.dirty).toBe(false);
    await expect(reopened.execute("batch", { commands: [{ method: "library_add" }] })).rejects.toThrow("not a document mutation");
  });
  test("library multi-insert preserves frame identities and is one atomic scene edit", async () => {
    const library = new LibraryStore(join(await directory(), "library"));
    const source = new DocumentStore(undefined, { library });
    await source.execute("create_elements", { elements: [
      { id: "frame", type: "frame", x: 0, y: 0, width: 500, height: 300, children: [] },
      { ...rectangle("child", 50), frameId: "frame", label: { text: "Frame label" } },
    ] });
    const framed = await source.execute("library_add", { name: "Framed" }) as { id: string };
    await source.execute("create_elements", { elements: [rectangle("separate", 800)] });
    const separate = await source.execute("library_add", { ids: ["separate"] }) as { id: string };
    const target = new DocumentStore(undefined, { library });
    await target.execute("library_insert", { ids: [framed.id, separate.id], x: 300, y: 400 });
    const frame = target.document.elements.find(el => el.type === "frame")!;
    const child = target.document.elements.find(el => el.type === "rectangle" && el.frameId)!;
    expect(frame.id).not.toBe("frame"); expect(child.frameId).toBe(frame.id);
    const label = target.document.elements.find(el => el.type === "text");
    expect(label?.type === "text" && label.containerId).toBe(child.id);
    expect(Math.min(...liveElements(target.document.elements).map(el => el.x))).toBe(300);
    await target.execute("undo"); expect(liveElements(target.document.elements)).toEqual([]);
    const beforeBatch = structuredClone(target.document);
    await expect(target.execute("batch", { commands: [
      { method: "library_insert", params: { id: framed.id } },
      { method: "update_elements", params: { updates: [{ id: "missing", fields: { x: 1 } }] } },
    ] })).rejects.toThrow("Unknown element");
    expect(target.document).toEqual(beforeBatch); expect(target.dirty).toBe(false);
    await target.execute("batch", { commands: [{ method: "library_insert", params: { id: framed.id } }, { method: "library_insert", params: { id: separate.id } }] });
    expect(liveElements(target.document.elements)).toHaveLength(4);
    await target.execute("undo"); expect(liveElements(target.document.elements)).toEqual([]);
  });
  test("discard reloads current disk changes and removes live and recovered edits", async () => {
    const folder = await directory(), path = join(folder, "drawing.excalidraw"), originalStateHome = process.env.XDG_STATE_HOME;
    process.env.XDG_STATE_HOME = folder;
    try {
      const store = await DocumentStore.open(path);
      await store.execute("create_elements", { elements: [rectangle("original")] });
      await store.execute("save");
      await store.execute("create_elements", { elements: [rectangle("unsaved", 200)] });
      await store.persistRecovery();
      const external = JSON.parse(await readFile(path, "utf8")); external.elements[0].x = 75;
      await writeFile(path, JSON.stringify(external));
      await store.execute("discard_changes");
      expect(liveElements(store.document.elements).map(el => [el.id, el.x])).toEqual([["original", 75]]);
      expect(store.dirty).toBe(false);
      expect(await Bun.file(recoveryJournalPath(path)).exists()).toBe(false);
      await store.execute("undo"); expect(liveElements(store.document.elements)).toHaveLength(1);
      const reopened = await DocumentStore.open(path);
      expect(liveElements(reopened.document.elements)).toHaveLength(1);
      expect(reopened.recovery).toBeNull();
      await store.execute("create_elements", { elements: [rectangle("retained")] });
      await store.persistRecovery();
      await writeFile(path, "broken JSON");
      await expect(store.execute("discard_changes")).rejects.toThrow();
      expect(liveElements(store.document.elements)).toHaveLength(2);
      expect(await Bun.file(recoveryJournalPath(path)).exists()).toBe(true);
    } finally {
      if (originalStateHome === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = originalStateHome;
    }
  });
  test("scene imports and saved copies keep the running document identity", async () => {
    const folder = await directory(), path = join(folder, "a.excalidraw"), importedPath = join(folder, "b.excalidraw"), copyPath = join(folder, "copy.excalidraw");
    const store = await DocumentStore.open(path);
    await store.execute("create_elements", { elements: [rectangle("a")] }); await store.execute("save");
    const imported = new DocumentStore();
    await imported.execute("create_elements", { elements: [rectangle("b", 300)] }); await imported.execute("save", { path: importedPath });
    await store.execute("import_file", { path: importedPath });
    expect(store.filePath).toBe(path); expect(store.dirty).toBe(true);
    expect(liveElements(store.document.elements).map(el => el.id)).toEqual(["b"]);
    await store.execute("undo"); expect(liveElements(store.document.elements).map(el => el.id)).toEqual(["a"]);
    await store.execute("redo");
    const copied = await store.execute("save", { path: copyPath }) as { copy: boolean; filePath: string };
    expect(copied).toMatchObject({ copy: true, filePath: path }); expect(store.dirty).toBe(true);
    expect(JSON.parse(await readFile(path, "utf8")).elements[0].id).toBe("a");
    expect(liveElements(JSON.parse(await readFile(copyPath, "utf8")).elements)[0]!.id).toBe("b");
    await store.execute("save"); expect(store.dirty).toBe(false);
    expect(liveElements(JSON.parse(await readFile(path, "utf8")).elements)[0]!.id).toBe("b");
    expect((await store.execute("ping") as { filePath: string }).filePath).toBe(path);
  });
  test("replacement import history restores saved content, lower-version IDs, files and extensions", async () => {
    const folder = await directory(), path = join(folder, "owned.excalidraw"), importedPath = join(folder, "import.excalidraw");
    const store = new DocumentStore({ type: "excalidraw", version: 2, source: "initial", elements: [], files: {}, appState: {}, futureEnvelope: { value: "initial" } });
    await store.execute("create_elements", { elements: [rectangle("shared")] });
    for (const x of [10, 20, 30]) await store.execute("update_elements", { updates: [{ id: "shared", fields: { x } }] });
    await store.execute("save", { path });
    const version = store.document.elements[0]!.version;
    const imported = new DocumentStore({ type: "excalidraw", version: 2, source: "external", elements: [], files: {}, appState: {}, futureEnvelope: { value: "imported" } });
    await imported.execute("create_elements", { elements: [rectangle("shared", 900)] });
    await imported.execute("paste_image", { data: createNativeCanvas(2, 2).toBuffer("image/png").toString("base64"), mimeType: "image/png", x: 1200, y: 0 });
    Reflect.set(imported.document.appState, "futureState", { values: [1, 2] });
    await imported.execute("save", { path: importedPath });
    await store.execute("import_file", { path: importedPath });
    expect(store.document.elements.find(el => el.id === "shared")!.version).toBeGreaterThan(version);
    expect(store.document.elements.find(el => el.id === "shared")!.x).toBe(900);
    expect(Object.keys(store.document.files)).toHaveLength(1); expect(store.dirty).toBe(true);
    await store.execute("undo");
    expect(store.document.elements.find(el => el.id === "shared")!.x).toBe(30);
    expect(store.document.futureEnvelope).toEqual({ value: "initial" }); expect(Object.keys(store.document.files)).toHaveLength(0);
    expect(Reflect.get(store.document.appState, "futureState")).toBeUndefined(); expect(store.dirty).toBe(false);
    await store.execute("redo");
    expect(store.document.futureEnvelope).toEqual({ value: "imported" }); expect(Object.keys(store.document.files)).toHaveLength(1);
    expect(Reflect.get(store.document.appState, "futureState")).toEqual({ values: [1, 2] }); expect(store.dirty).toBe(true);
    expect(store.document.elements.some(el => el.isDeleted)).toBe(false);
    await store.execute("run_action", { name: "zoomIn" });
    expect(Reflect.get(store.document.appState, "futureState")).toEqual({ values: [1, 2] });
    await store.execute("undo"); expect(Reflect.get(store.document.appState, "futureState")).toBeUndefined();
    await store.execute("redo"); expect(Reflect.get(store.document.appState, "futureState")).toEqual({ values: [1, 2] });
  });
  test("clipboard image bytes remain embedded and share undo", async () => {
    const store = new DocumentStore(), data = createNativeCanvas(8, 4).toBuffer("image/png").toString("base64");
    await store.execute("paste_image", { data, mimeType: "image/png", x: 25, y: 40, width: 80 });
    const image = store.document.elements[0]!;
    if (image.type !== "image" || !image.fileId) throw new Error("Missing pasted image");
    expect([image.x, image.y, image.width, image.height]).toEqual([25, 40, 80, 40]);
    expect(String(store.document.files[image.fileId]!.dataURL)).toBe(`data:image/png;base64,${data}`);
    await expect(store.execute("paste_image", { data: "not base64", mimeType: "image/png" })).rejects.toThrow("Expected base64");
    await store.execute("undo");
    expect(liveElements(store.document.elements)).toHaveLength(0);
    expect(Object.keys(store.document.files)).toHaveLength(0);
  });
  test("source shortcuts, tool locking and cancellation preserve committed history", async () => {
    const store = new DocumentStore();
    for (const [key, shift, tool] of [["p", false, "freedraw"], ["n", false, "stickynote"], ["x", true, "autoshape"], ["2", false, "rectangle"]] as const) {
      await store.execute("ui.key", { key, shift }); expect(store.ui.tool).toBe(tool);
    }
    await store.execute("ui.pointer", { phase: "down", x: 0, y: 0 });
    await store.execute("ui.pointer", { phase: "move", x: 100, y: 100 });
    await store.execute("cancel_gesture");
    expect(liveElements(store.document.elements)).toHaveLength(0);
    await store.execute("set_tool", { tool: "rectangle", locked: true });
    await store.execute("ui.pointer", { phase: "down", x: 0, y: 0 });
    await store.execute("ui.pointer", { phase: "up", x: 100, y: 100 });
    expect(store.ui.tool).toBe("rectangle");
    await store.execute("set_tool_lock", { locked: false });
    expect(store.ui.tool).toBe("selection");
    await store.execute("set_tool", { tool: "rectangle" });
    await store.execute("ui.pointer", { phase: "down", x: 200, y: 0 });
    await store.execute("ui.pointer", { phase: "up", x: 300, y: 100 });
    expect(store.ui.tool).toBe("selection");
    await store.execute("ui.key", { key: "z", ctrl: true });
    expect(liveElements(store.document.elements)).toHaveLength(1);
    await store.execute("undo"); expect(liveElements(store.document.elements)).toHaveLength(0);
  });
  test("frame skeletons default to no children and reject malformed children atomically", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [{ id: "frame", type: "frame", width: 200, height: 150, name: "Empty frame" }, { id: "magic", type: "magicframe", x: 300, width: 200, height: 150 }] });
    expect(liveElements(store.document.elements).map(el => el.type)).toEqual(["frame", "magicframe"]);
    const before = structuredClone(store.document), revision = store.revision;
    for (const children of ["invalid", {}, [42], [null], ["missing"]]) {
      await expect(store.execute("create_elements", { elements: [rectangle("not-added"), { id: "bad", type: "frame", children }] })).rejects.toThrow();
      expect(store.document).toEqual(before); expect(store.revision).toBe(revision);
    }
    await store.execute("undo"); expect(liveElements(store.document.elements)).toEqual([]);
  });
  test("source frame membership follows creation and frame movement", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [{ ...rectangle("child", 100), y: 100 }] });
    await store.execute("set_tool", { tool: "frame" });
    await store.execute("ui.pointer", { phase: "down", x: 50, y: 50 });
    await store.execute("ui.pointer", { phase: "up", x: 300, y: 300 });
    const frame = store.document.elements.find(el => el.type === "frame")!;
    expect(store.document.elements.find(el => el.id === "child")!.frameId).toBe(frame.id);
    await store.execute("select", { ids: [] });
    await store.execute("ui.pointer", { phase: "down", x: 50, y: 100 });
    await store.execute("ui.pointer", { phase: "move", x: 70, y: 130 });
    await store.execute("ui.pointer", { phase: "up", x: 70, y: 130 });
    const child = store.document.elements.find(el => el.id === "child")!;
    expect([child.x, child.y, child.frameId]).toEqual([120, 130, frame.id]);
    await store.execute("undo"); expect(store.document.elements.find(el => el.id === "child")!.x).toBe(100);
  });
  test("linear point edits use world coordinates and undo atomically", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [{ id: "line", type: "line", x: 100, y: 100, points: [[0, 0], [100, 0]] }] });
    await store.execute("add_points", { id: "line", points: [[300, 150], [300, 250]] });
    const line = store.document.elements[0]!;
    if (line.type !== "line") throw new Error("Missing line");
    expect(line.points.map(point => [...point])).toEqual([[0, 0], [100, 0], [200, 50], [200, 150]]);
    await store.execute("delete_points", { id: "line", indices: [2] });
    expect(store.document.elements[0]!.height).toBe(150);
    await store.execute("undo");
    const restored = store.document.elements[0]!;
    if (restored.type !== "line") throw new Error("Missing line");
    expect(restored.points).toHaveLength(4);
    await store.execute("undo"); expect(store.document.elements[0]!.height).toBe(0);
  });
  test("source flowchart previews commit on modifier release and cancel without dangling bindings", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [rectangle("parent")] });
    const before = structuredClone(store.document.elements);
    await store.execute("ui.key", { key: "ArrowRight", ctrl: true });
    expect(store.ui.flowchartActive).toBe(true);
    expect(store.document.elements).toEqual(before);
    let snapshot = await store.snapshot();
    if ("unchanged" in snapshot) throw new Error("Expected snapshot");
    expect(snapshot.layers).toHaveLength(3);
    await store.execute("ui.key", { key: "ArrowRight", ctrl: true });
    expect(store.ui.flowchartPendingIds).toHaveLength(4);
    await store.execute("ui.key", { phase: "up", key: "Control" });
    expect(store.ui.flowchartActive).toBe(false);
    expect(liveElements(store.document.elements)).toHaveLength(5);
    const arrows = store.document.elements.filter(isArrowElement);
    expect(arrows.every(el => el.elbowed && el.startBinding?.elementId === "parent" && !!el.endBinding)).toBe(true);
    expect(store.document.elements.find(el => el.id === "parent")!.boundElements?.map(el => el.id).sort()).toEqual(arrows.map(el => el.id).sort());
    await store.execute("ui.key", { key: "ArrowLeft", alt: true });
    expect(store.ui.selectedIds).toEqual(["parent"]);
    await store.execute("ui.key", { phase: "up", key: "Alt" });
    await store.execute("undo"); expect(sceneContent(store.document.elements)).toEqual(sceneContent(before));
    const afterUndo = structuredClone(store.document.elements);
    await store.execute("ui.key", { key: "ArrowDown", ctrl: true });
    await store.execute("ui.key", { key: "Escape" });
    expect(store.ui.flowchartActive).toBe(false); expect(store.document.elements).toEqual(afterUndo);
    snapshot = await store.snapshot();
    if ("unchanged" in snapshot) throw new Error("Expected snapshot");
    expect(snapshot.layers).toHaveLength(1);
  });
  test("external mutations commit flowchart previews before applying their own undo step", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [rectangle("parent")] });
    await store.execute("ui.key", { key: "ArrowDown", ctrl: true }, { clientId: "native" });
    await expect(store.execute("ui.key", { key: "ArrowUp", ctrl: true }, { clientId: "other" })).rejects.toThrow("Another connected client");
    await store.execute("create_elements", { elements: [rectangle("agent", 800)] });
    expect(liveElements(store.document.elements)).toHaveLength(4);
    await store.execute("undo"); expect(liveElements(store.document.elements)).toHaveLength(3);
    await store.execute("undo"); expect(liveElements(store.document.elements).map(el => el.id)).toEqual(["parent"]);
    await store.execute("ui.key", { key: "ArrowDown", ctrl: true }, { clientId: "native" });
    expect(await store.releaseClient("native")).toBe(true);
    expect(store.ui.flowchartActive).toBe(false); expect(liveElements(store.document.elements)).toHaveLength(1);
  });
  test("failed source point movement cancels its gesture and preserves preceding agent history", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [{ id: "line", type: "line", x: 0, y: 0, points: [[0, 0], [100, 0]] }] });
    await store.execute("update_elements", { updates: [{ id: "line", fields: { x: 20 } }] });
    await store.execute("ui.pointer", { phase: "down", x: 70, y: 0, clickCount: 2 });
    const committed = structuredClone(store.document.elements);
    await store.execute("ui.pointer", { phase: "down", x: 120, y: 0 });
    await store.execute("ui.pointer", { phase: "move", x: 140, y: 20 });
    const revision = store.revision, original = LinearElementEditor.handlePointDragging;
    try {
      LinearElementEditor.handlePointDragging = (...args) => { original(...args); throw new Error("source point movement failed after mutation"); };
      await expect(store.execute("ui.pointer", { phase: "move", x: 160, y: 40 })).rejects.toThrow("The gesture was canceled: source point movement failed after mutation");
    } finally { LinearElementEditor.handlePointDragging = original; }
    expect(store.document.elements).toEqual(committed); expect(store.revision).toBeGreaterThan(revision);
    await store.execute("undo"); expect(store.document.elements[0]!.x).toBe(0);
    await store.execute("redo"); expect(sceneContent(store.document.elements)).toEqual(sceneContent(committed));
  });
  test("a failed multi-point preview removes only its uncommitted drawing", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [rectangle("agent")] });
    const committed = structuredClone(store.document.elements);
    await store.execute("set_tool", { tool: "line" });
    for (const phase of ["down", "up"]) await store.execute("ui.pointer", { phase, x: 200, y: 0 });
    for (const phase of ["move", "down", "up"]) await store.execute("ui.pointer", { phase, x: 300, y: 0 });
    const original = LinearElementEditor.handlePointerMove;
    try {
      LinearElementEditor.handlePointerMove = (...args) => { original(...args); throw new Error("source preview failed after mutation"); };
      await expect(store.execute("ui.pointer", { phase: "move", x: 300, y: 100 })).rejects.toThrow("The gesture was canceled");
    } finally { LinearElementEditor.handlePointerMove = original; }
    expect(store.document.elements).toEqual(committed); expect(store.ui.multiElementId).toBeUndefined();
    await store.execute("undo"); expect(liveElements(store.document.elements)).toEqual([]);
  });
  test("click-built lines preview trailing points and finalize as one undo", async () => {
    const store = new DocumentStore();
    await store.execute("set_tool", { tool: "line" });
    for (const phase of ["down", "up"]) await store.execute("ui.pointer", { phase, x: 0, y: 0 });
    expect(store.ui.multiElementId).toBeTruthy();
    for (const [x, y] of [[100, 0], [100, 100]]) {
      await store.execute("ui.pointer", { phase: "move", x, y });
      for (const phase of ["down", "up"]) await store.execute("ui.pointer", { phase, x, y });
    }
    await store.execute("ui.pointer", { phase: "move", x: 200, y: 100 });
    await store.execute("ui.key", { key: "enter" });
    const line = store.document.elements[0]!;
    if (line.type !== "line") throw new Error("Missing line");
    expect(line.points.map(p => [...p])).toEqual([[0, 0], [100, 0], [100, 100]]);
    expect(store.ui.multiElementId).toBeUndefined();
    expect(store.ui.tool).toBe("selection");
    await store.execute("undo"); expect(liveElements(store.document.elements)).toHaveLength(0);
    await store.execute("redo"); expect(store.document.elements.filter(el => !el.isDeleted)).toHaveLength(1);
  });
  test("click-built polygons close with source geometry and Escape keeps committed points", async () => {
    const store = new DocumentStore();
    await store.execute("set_tool", { tool: "line", locked: true });
    for (const [x, y] of [[0, 0], [100, 0], [100, 100], [0, 0]]) {
      await store.execute("ui.pointer", { phase: "move", x, y });
      for (const phase of ["down", "up"]) await store.execute("ui.pointer", { phase, x, y });
    }
    const line = store.document.elements.find(el => !el.isDeleted)!;
    if (line.type !== "line") throw new Error("Missing polygon");
    expect("polygon" in line && line.polygon).toBe(true);
    expect(line.points.at(-1)).toEqual(line.points[0]);
    expect(store.ui.tool).toBe("line");
    await store.execute("set_tool", { tool: "arrow", locked: false });
    for (const phase of ["down", "up"]) await store.execute("ui.pointer", { phase, x: 400, y: 0 });
    for (const phase of ["move", "down", "up"]) await store.execute("ui.pointer", { phase, x: 500, y: 100 });
    await store.execute("ui.pointer", { phase: "move", x: 600, y: 100 });
    await store.execute("ui.key", { key: "escape" });
    const arrow = store.document.elements.find(el => el.type === "arrow" && !el.isDeleted)!;
    if (arrow.type !== "arrow") throw new Error("Missing arrow");
    expect(arrow.points).toHaveLength(2);
    await store.execute("undo"); expect(store.document.elements.filter(el => !el.isDeleted)).toHaveLength(1);
  });
  test("source line modifier angles preserve diagonals in each quadrant", async () => {
    for (const [x, y] of [[100, 90], [-100, 90], [100, -90], [-100, -90]]) {
      const store = new DocumentStore();
      await store.execute("set_tool", { tool: "arrow" });
      await store.execute("ui.pointer", { phase: "down", x: 0, y: 0 });
      await store.execute("ui.pointer", { phase: "up", x, y, shift: true });
      const arrow = store.document.elements[0]!;
      if (arrow.type !== "arrow") throw new Error("Missing arrow");
      expect(Math.abs(arrow.points.at(-1)![0])).toBeCloseTo(Math.abs(arrow.points.at(-1)![1]));
      expect(Math.sign(arrow.points.at(-1)![0])).toBe(Math.sign(x!));
      expect(Math.sign(arrow.points.at(-1)![1])).toBe(Math.sign(y!));
      expect(Math.abs(arrow.points.at(-1)![0])).toBeGreaterThan(90);
    }
  });
  test("catalog fingerprints survive content undo, canceled gestures and discard", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [rectangle("existing")] });
    store.setAssetCatalogRevision("new-catalog");
    await store.execute("undo"); expect(store.ui.assetCatalogRevision).toBe("new-catalog");
    await store.execute("set_tool", { tool: "rectangle" });
    await store.execute("ui.pointer", { phase: "down", x: 100, y: 100 });
    store.setAssetCatalogRevision("latest-catalog");
    await store.execute("cancel_gesture"); expect(store.ui.assetCatalogRevision).toBe("latest-catalog");
    await store.execute("discard_changes"); expect(store.ui.assetCatalogRevision).toBe("latest-catalog");
  });
  test("native midpoint insertion and point deletion use upstream editor state", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [{ id: "line", type: "line", x: 0, y: 0, points: [[0, 0], [200, 0]] }] });
    const initial = await store.snapshot();
    if (!initial.ui) throw new Error("No editor snapshot");
    expect(initial.ui.linearMidpoints.map(point => [point.x, point.y])).toEqual([[100, 0]]);
    expect(initial.ui.handles).toHaveLength(0);
    await store.execute("ui.pointer", { phase: "down", x: 100, y: 0 });
    await store.execute("ui.pointer", { phase: "move", x: 100, y: 60 });
    await store.execute("ui.pointer", { phase: "up", x: 100, y: 60 });
    const line = store.document.elements[0]!;
    if (line.type !== "line") throw new Error("Missing line");
    expect(line.points.map(point => [...point])).toEqual([[0, 0], [100, 60], [200, 0]]);
    await store.execute("ui.pointer", { phase: "down", x: 100, y: 60, clickCount: 2 });
    expect(store.ui.linearEditing).toBe(true);
    await store.execute("ui.pointer", { phase: "down", x: 100, y: 60 });
    await store.execute("ui.pointer", { phase: "up", x: 100, y: 60 });
    await store.execute("ui.key", { key: "Delete" });
    const reduced = store.document.elements[0]!;
    if (reduced.type !== "line") throw new Error("Missing line");
    expect(reduced.points).toHaveLength(2);
    await store.execute("undo");
    await store.execute("ui.key", { key: "Escape" });
    expect(store.ui.linearEditing).toBe(false);
    await store.execute("undo");
    expect(store.ui.linearEditing).toBe(true);
    await store.execute("undo");
    const original = store.document.elements[0]!;
    if (original.type !== "line") throw new Error("Missing line");
    expect(original.points.map(point => [...point])).toEqual([[0, 0], [200, 0]]);
  });
  test("native multi-selection handles resize together with shared undo", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [rectangle("a"), rectangle("b", 200)] });
    const state = await store.snapshot();
    const handle = state.ui?.handles.find(handle => handle.kind === "se");
    if (!handle) throw new Error("Missing multi-selection source handle");
    const x = handle.x + handle.width / 2, y = handle.y + handle.height / 2;
    await store.execute("ui.pointer", { phase: "down", x, y });
    await store.execute("ui.pointer", { phase: "move", x: x + 300, y: y + 80 });
    await store.execute("ui.pointer", { phase: "up", x: x + 300, y: y + 80 });
    expect(liveElements(store.document.elements).every(el => el.width > 100 && el.height > 80)).toBe(true);
    expect(store.document.elements[1]!.x).toBeGreaterThan(200);
    await store.execute("undo");
    expect(liveElements(store.document.elements).map(el => [el.x, el.width, el.height])).toEqual([[0, 100, 80], [200, 100, 80]]);
  });
  test("nested groups enter on double-click, select within the edited group, and unwind with Escape", async () => {
    const store = new DocumentStore();
    const filled = { backgroundColor: "#ff0000", fillStyle: "solid" };
    await store.execute("create_elements", { elements: [
      { ...rectangle("a"), ...filled, groupIds: ["inner", "outer"] },
      { ...rectangle("b", 180), ...filled, groupIds: ["outer"] },
      { ...rectangle("c", 360), ...filled, groupIds: ["inner", "outer"] },
    ] });
    const click = async (x: number, clickCount = 1) => {
      await store.execute("ui.pointer", { phase: "down", x, y: 40, clickCount });
      await store.execute("ui.pointer", { phase: "up", x, y: 40, clickCount });
    };
    await click(40); expect(store.ui.selectedIds).toEqual(["a", "b", "c"]);
    await click(40, 2); expect(store.document.appState.editingGroupId).toBe("outer"); expect(store.ui.selectedIds).toEqual(["a", "c"]);
    await click(220); expect(store.ui.selectedIds).toEqual(["b"]); expect(store.document.appState.editingGroupId).toBe("outer");
    await click(40); expect(store.ui.selectedIds).toEqual(["a", "c"]);
    await click(40, 2); expect(store.document.appState.editingGroupId).toBe("inner"); expect(store.ui.selectedIds).toEqual(["a"]);
    await click(400); expect(store.ui.selectedIds).toEqual(["c"]); expect(store.document.appState.editingGroupId).toBe("inner");
    await store.execute("ui.key", { key: "Escape" }); expect(store.document.appState.editingGroupId).toBe("outer"); expect(store.ui.selectedIds).toEqual(["a", "c"]);
    await store.execute("ui.key", { key: "Escape" }); expect(store.document.appState.editingGroupId).toBeNull(); expect(store.ui.selectedIds).toEqual(["a", "b", "c"]);
    await store.execute("ui.key", { key: "Escape" }); expect(store.ui.selectedIds).toEqual([]);
    expect(liveElements(store.document.elements)).toHaveLength(3); expect(store.ui.textSessionId).toBeUndefined();
    await store.execute("undo"); expect(store.ui.selectedIds).toEqual(["a", "b", "c"]);
    await store.execute("undo"); expect(store.document.appState.editingGroupId).toBe("outer");
    await store.execute("undo"); expect(store.document.appState.editingGroupId).toBe("inner");
    await store.execute("undo"); expect(liveElements(store.document.elements)).toEqual([]);
  });
  test("source Ctrl-click drills into a nested group and clicking outside exits editing", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [{ ...rectangle("a"), groupIds: ["inner", "outer"] }, { ...rectangle("b", 180), groupIds: ["inner", "outer"] }, rectangle("outside", 400)].map(element => ({ ...element, backgroundColor: "#ff0000", fillStyle: "solid" })) });
    await store.execute("select", { ids: [] });
    for (const phase of ["down", "up"]) await store.execute("ui.pointer", { phase, x: 40, y: 40, ctrl: true });
    expect(store.ui.selectedIds).toEqual(["a"]); expect(store.document.appState.editingGroupId).toBe("inner");
    for (const phase of ["down", "up"]) await store.execute("ui.pointer", { phase, x: 220, y: 40, shift: true });
    expect(store.ui.selectedIds).toEqual(["a", "b"]); expect(store.document.appState.editingGroupId).toBe("inner");
    for (const phase of ["down", "up"]) await store.execute("ui.pointer", { phase, x: 440, y: 40 });
    expect(store.ui.selectedIds).toEqual(["outside"]); expect(store.document.appState.editingGroupId).toBeNull();
    await store.execute("undo"); expect(liveElements(store.document.elements)).toEqual([]);
  });
  test("Alt-click cycles overlapping source selection units without creating elements", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: ["bottom", "middle", "top"].map((id, index) => ({ ...rectangle(id, index * 10), y: index * 10, height: 100, backgroundColor: "red", fillStyle: "solid", roundness: null })) });
    await store.execute("select", { ids: ["top"] });
    const click = async (extra: { alt?: boolean; ctrl?: boolean; clickCount?: number } = {}, x = 50, y = 50) => {
      for (const phase of ["down", "up"]) await store.execute("ui.pointer", { phase, x, y, ...extra });
    };
    for (const id of ["middle", "bottom", "top"]) { await click({ alt: true }); expect(store.ui.selectedIds).toEqual([id]); }
    await click({ alt: true, clickCount: 2 });
    expect(liveElements(store.document.elements)).toHaveLength(3); expect(store.ui.editingTextId).toBeUndefined();
    await store.execute("update_elements", { updates: ["bottom", "middle"].map(id => ({ id, fields: { groupIds: ["group"] } })) });
    await store.execute("select", { ids: ["top"] });
    await click({ alt: true }); expect(store.ui.selectedIds).toEqual(["bottom", "middle"]);
    await click({ alt: true }); expect(store.ui.selectedIds).toEqual(["top"]);
    await store.execute("select", { ids: [] });
    await click({ ctrl: true }, 12, 12); expect(store.ui.selectedIds).toEqual(["middle"]);
    for (const id of ["bottom", "middle"]) {
      await click({ alt: true }); expect(store.ui.selectedIds).toEqual([id]); expect(store.document.appState.editingGroupId).toBe("group");
    }
    await store.execute("undo"); expect(liveElements(store.document.elements).every(el => el.groupIds.length === 0)).toBe(true);
    await store.execute("undo"); expect(liveElements(store.document.elements)).toEqual([]);
  });
  test("Alt-drag duplicates the original selection only after the source threshold with one undo", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [{ ...rectangle("container"), label: { text: "Bound label" } }, rectangle("other", 220)] });
    const connection = await store.execute("connect", { fromId: "container", toId: "other" }) as { ids: string[] };
    const selected = ["container", "other", ...connection.ids];
    await store.execute("select", { ids: selected });
    const before = structuredClone(store.document.elements), count = before.length;
    await store.execute("ui.pointer", { phase: "down", x: 20, y: 30, alt: true });
    await store.execute("ui.pointer", { phase: "move", x: 25, y: 35, alt: true });
    await store.execute("ui.pointer", { phase: "up", x: 25, y: 35, alt: true });
    expect(store.document.elements).toEqual(before);
    await store.execute("select", { ids: selected });
    await store.execute("ui.pointer", { phase: "down", x: 20, y: 30, alt: true });
    await store.execute("ui.pointer", { phase: "move", x: 60, y: 70, alt: true });
    await store.execute("ui.pointer", { phase: "move", x: 80, y: 90, alt: true });
    await store.execute("ui.pointer", { phase: "up", x: 80, y: 90, alt: true });
    expect(liveElements(store.document.elements)).toHaveLength(count * 2);
    const originals = new Set(before.map(el => el.id)), copies = store.document.elements.filter(el => !originals.has(el.id));
    for (const original of before) expect(store.document.elements.find(el => el.id === original.id)).toMatchObject({ x: original.x, y: original.y });
    const container = copies.find(el => el.type === "rectangle" && el.boundElements?.some(bound => bound.type === "text"))!;
    const label = copies.find(el => el.type === "text");
    expect(container).toMatchObject({ x: 60, y: 60 });
    expect(label && isTextElement(label) && label.containerId).toBe(container.id);
    const arrow = copies.find(isArrowElement)!;
    expect(copies.map(el => el.id)).toContain(arrow.startBinding!.elementId); expect(copies.map(el => el.id)).toContain(arrow.endBinding!.elementId);
    expect(store.ui.selectedIds).not.toContain(label!.id);
    await store.execute("undo"); expect(sceneContent(store.document.elements)).toEqual(sceneContent(before));
    await store.execute("redo"); expect(liveElements(store.document.elements)).toHaveLength(count * 2);
  });
  test("Alt-drag duplicates the selected unit beneath the topmost hit and excludes bound labels from cycling", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [{ ...rectangle("selected"), label: { text: "Bound" } }, { ...rectangle("top", 10), y: 10 }] });
    await store.execute("select", { ids: ["top"] });
    for (const phase of ["down", "up"]) await store.execute("ui.pointer", { phase, x: 50, y: 40, alt: true });
    expect(store.ui.selectedIds).toEqual(["selected"]);
    const before = structuredClone(store.document.elements);
    await store.execute("ui.pointer", { phase: "down", x: 30, y: 30, alt: true });
    expect(store.ui.selectedIds).toEqual(["selected"]);
    await store.execute("ui.pointer", { phase: "move", x: 70, y: 60, alt: true });
    await store.execute("ui.pointer", { phase: "up", x: 70, y: 60, alt: true });
    expect(liveElements(store.document.elements)).toHaveLength(5);
    const copy = store.document.elements.find(el => el.id === store.ui.selectedIds[0])!;
    expect(copy).toMatchObject({ type: "rectangle", x: 40, y: 30 }); expect(copy.boundElements).toHaveLength(1);
    expect(store.document.elements.find(el => el.id === "top")).toMatchObject({ x: 10, y: 10, width: 100, height: 80 });
    await store.execute("undo"); expect(sceneContent(store.document.elements)).toEqual(sceneContent(before));
  });
  test("Alt-click on a resize handle cycles while a deliberate Alt-resize keeps its center", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [{ ...filledRectangle("middle", 10), y: 10, height: 100 }, { ...filledRectangle("top", 20), y: 20, height: 100 }] });
    await store.execute("select", { ids: ["middle"] });
    await store.execute("ui.pointer", { phase: "down", x: 113, y: 60, alt: true });
    await store.execute("ui.pointer", { phase: "move", x: 118, y: 60, alt: true });
    await store.execute("ui.pointer", { phase: "up", x: 118, y: 60, alt: true });
    expect(store.ui.selectedIds).toEqual(["top"]); expect(store.document.elements.find(el => el.id === "middle")!.width).toBe(100);
    await store.execute("select", { ids: ["middle"] });
    await store.execute("ui.pointer", { phase: "down", x: 113, y: 60, alt: true });
    await store.execute("ui.pointer", { phase: "move", x: 153, y: 60, alt: true });
    await store.execute("ui.pointer", { phase: "up", x: 153, y: 60, alt: true });
    expect(store.ui.selectedIds).toEqual(["middle"]); expect(liveElements(store.document.elements)).toHaveLength(2);
    expect(store.document.elements.find(el => el.id === "middle")).toMatchObject({ x: -30, width: 180 });
  });
  test("competing keys and replacement pointer presses commit gestures before their own undo steps", async () => {
    const store = new DocumentStore(), human = { clientId: "human" }, agent = { clientId: "agent" };
    await store.execute("create_elements", { elements: [filledRectangle("a"), filledRectangle("b", 300)] });
    await store.execute("select", { ids: ["a"] });
    const original = structuredClone(store.document.elements);
    await store.execute("ui.pointer", { phase: "down", x: 30, y: 30, alt: true }, human);
    await store.execute("ui.pointer", { phase: "move", x: 80, y: 70, alt: true }, human);
    const copyId = store.ui.selectedIds[0]!;
    await expect(store.execute("ui.pointer", { phase: "up", x: 80, y: 70 }, agent)).rejects.toThrow("another connected client");
    await expect(store.execute("cancel_gesture", {}, agent)).rejects.toThrow("another connected client");
    await store.execute("ui.key", { key: "ArrowRight" }, agent);
    await store.execute("cancel_gesture", {}, human);
    await store.execute("undo"); expect(store.document.elements.find(el => el.id === copyId)).toMatchObject({ x: 50, y: 40 });
    await store.execute("undo"); expect(sceneContent(store.document.elements)).toEqual(sceneContent(original));
    await store.execute("ui.pointer", { phase: "down", x: 30, y: 30, alt: true }, human);
    await store.execute("ui.pointer", { phase: "move", x: 80, y: 70, alt: true }, human);
    await store.execute("ui.pointer", { phase: "down", x: 330, y: 30 }, agent);
    await store.execute("ui.pointer", { phase: "move", x: 350, y: 30 }, agent);
    await store.execute("ui.pointer", { phase: "up", x: 350, y: 30 }, agent);
    await store.execute("undo"); expect(liveElements(store.document.elements)).toHaveLength(3); expect(store.document.elements.find(el => el.id === "b")!.x).toBe(300);
    await store.execute("undo"); expect(sceneContent(store.document.elements)).toEqual(sceneContent(original));
  });
  test("Alt-duplicated list items commit the source marker step and hand off its content selection", async () => {
    const store = new DocumentStore(), human = { clientId: "human" };
    await store.execute("add_text", { text: "1. First", x: 0, y: 0 });
    const original = structuredClone(store.document.elements);
    await store.execute("ui.pointer", { phase: "down", x: 30, y: 12, alt: true }, human);
    await store.execute("ui.pointer", { phase: "move", x: 70, y: 52, alt: true }, human);
    const result = await store.execute("ui.pointer", { phase: "up", x: 80, y: 62, alt: true }, human) as { sessionId: string; elementId: string };
    expect(result).toMatchObject({ text: "2. First", initialSelection: { kind: "range", start: 3, end: 8 } });
    expect(store.ui.editingTextId).toBe(result.elementId); expect(store.ui.textSelection).toEqual([3, 8]);
    await store.execute("finish_text_edit", { sessionId: result.sessionId, cancel: true }, human);
    await store.execute("undo");
    expect(liveElements(store.document.elements)).toHaveLength(2);
    expect(store.document.elements.find(el => el.id === result.elementId)).toMatchObject({ originalText: "1. First", x: 40, y: 40 });
    await store.execute("undo"); expect(sceneContent(store.document.elements)).toEqual(sceneContent(original));
  });
  test("interrupted Alt-list duplication commits source history without opening another client's editor", async () => {
    const store = new DocumentStore(), human = { clientId: "human" }, agent = { clientId: "agent" };
    await store.execute("add_text", { text: "1. First", x: 0, y: 0 });
    const original = structuredClone(store.document.elements);
    await store.execute("ui.pointer", { phase: "down", x: 30, y: 12, alt: true }, human);
    await store.execute("ui.pointer", { phase: "move", x: 70, y: 52, alt: true }, human);
    await store.execute("ui.key", { key: "ArrowRight" }, agent);
    expect(store.ui.editingTextId).toBeUndefined();
    await store.execute("undo");
    expect(store.document.elements.some(el => isTextElement(el) && el.originalText === "2. First")).toBe(true);
    await store.execute("undo");
    expect(liveElements(store.document.elements).every(el => isTextElement(el) && el.originalText === "1. First")).toBe(true);
    await store.execute("undo"); expect(sceneContent(store.document.elements)).toEqual(sceneContent(original));
  });
  test("disconnect finalizes an owned gesture and releases it for the next client", async () => {
    const store = new DocumentStore(), human = { clientId: "human" }, agent = { clientId: "agent" };
    await store.execute("add_text", { text: "1. First", x: 0, y: 0 });
    await store.execute("ui.pointer", { phase: "down", x: 30, y: 12, alt: true }, human);
    await store.execute("ui.pointer", { phase: "move", x: 70, y: 52, alt: true }, human);
    expect(await store.releaseClient(human.clientId)).toBe(true); expect(store.ui.editingTextId).toBeUndefined();
    await store.execute("ui.pointer", { phase: "down", x: 500, y: 500 }, agent);
    await store.execute("cancel_gesture", {}, agent);
    await store.execute("undo"); expect(liveElements(store.document.elements)).toHaveLength(2);
    await store.execute("undo"); expect(liveElements(store.document.elements)).toHaveLength(1);
    await store.execute("set_tool", { tool: "line" });
    await store.execute("ui.pointer", { phase: "down", x: 400, y: 200 }, human);
    await store.execute("ui.pointer", { phase: "up", x: 400, y: 200 }, human);
    await store.execute("ui.pointer", { phase: "move", x: 450, y: 250 }, human);
    expect(store.ui.multiElementId).toBeTruthy();
    expect(await store.releaseClient(human.clientId)).toBe(true); expect(store.ui.multiElementId).toBeUndefined();
    await store.execute("ui.pointer", { phase: "down", x: 700, y: 700 }, agent);
    await store.execute("cancel_gesture", {}, agent);
  });
  test("style commits keep pinned targets when another client changes selection", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [rectangle("original"), rectangle("other", 200)] });
    await store.execute("save", { path: join(await directory(), "styles.excalidraw") });
    await store.execute("select", { ids: ["original"] });
    const targets = [...store.ui.selectedIds];
    await store.execute("select", { ids: ["other"] });
    await store.execute("set_style", { ids: targets, style: { strokeColor: "#ff0000" } });
    expect(store.document.elements.find(el => el.id === "original")!.strokeColor).toBe("#ff0000");
    expect(store.document.elements.find(el => el.id === "other")!.strokeColor).not.toBe("#ff0000");
    expect(store.ui.selectedIds).toEqual(["other"]);
    await store.execute("undo"); expect(store.dirty).toBe(false);
    const elements = structuredClone(store.document.elements);
    await store.execute("set_style", { ids: [], style: { strokeColor: "#0000ff" } });
    expect(store.document.elements).toEqual(elements); expect(store.ui.style.strokeColor).toBe("#0000ff"); expect(store.dirty).toBe(false);
    await store.execute("set_style", { style: { opacity: 40 } });
    expect(store.document.elements.find(el => el.id === "other")!.opacity).toBe(40);
    expect(store.document.elements.find(el => el.id === "original")!.opacity).toBe(100);
  });
  test("missing or deleted pinned style targets fail before changing elements or defaults", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [rectangle("kept"), rectangle("deleted", 200)] });
    await store.execute("delete_elements", { ids: ["deleted"] });
    await store.execute("select", { ids: ["kept"] });
    const before = { document: structuredClone(store.document), ui: structuredClone(store.ui), revision: store.revision };
    for (const id of ["missing", "deleted"]) {
      await expect(store.execute("set_style", { ids: ["kept", id], style: { strokeColor: "#ff0000" } })).rejects.toThrow(`Unknown element: ${id}`);
      expect(store.document).toEqual(before.document); expect(store.ui).toEqual(before.ui); expect(store.revision).toBe(before.revision);
    }
  });
  test("source action selection guards fail before finalizing a gesture and allow unrelated edits", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [rectangle("target"), rectangle("other", 300)] });
    await store.execute("select", { ids: ["target"] });
    await store.execute("ui.pointer", { phase: "down", x: 40, y: 40 });
    await store.execute("ui.pointer", { phase: "move", x: 80, y: 40 });
    const before = { document: structuredClone(store.document), ui: structuredClone(store.ui), revision: store.revision };
    await expect(store.execute("run_action", { name: "changeStrokeColor", data: { color: "#ff0000" }, expectedSelection: ["other"] })).rejects.toMatchObject({ code: "SELECTION_CONFLICT" });
    expect(store.document).toEqual(before.document); expect(store.ui).toEqual(before.ui); expect(store.revision).toBe(before.revision);
    await store.execute("cancel_gesture"); expect(store.document.elements.find(el => el.id === "target")!.x).toBe(0);
    const revision = store.revision;
    await store.execute("update_elements", { updates: [{ id: "other", fields: { strokeColor: "#0000ff" } }] });
    expect(store.revision).toBeGreaterThan(revision);
    await store.execute("run_action", { name: "changeStrokeColor", data: { color: "#ff0000" }, expectedSelection: ["target", "target"] });
    expect(store.document.elements.find(el => el.id === "target")!.strokeColor).toBe("#ff0000");
    await store.execute("undo");
    expect(store.document.elements.find(el => el.id === "target")!.strokeColor).toBe("#1e1e1e");
    expect(store.document.elements.find(el => el.id === "other")!.strokeColor).toBe("#0000ff");
    await store.execute("undo"); expect(store.document.elements.find(el => el.id === "other")!.strokeColor).toBe("#1e1e1e");
    await store.execute("undo"); expect(liveElements(store.document.elements)).toEqual([]);
  });
  test("explicitly selected locked elements retain source style and keyboard behavior", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [{ ...rectangle("locked"), locked: true }, rectangle("other", 200)] });
    await store.execute("get_context_menu", { x: 50, y: 40 });
    const selected = new Scene(store.document.elements, { skipValidation: true }).getSelectedElements({ selectedElementIds: { locked: true }, includeBoundTextElement: true, includeElementsInFrames: true });
    expect(selected.map(el => el.id)).toEqual(["locked"]);
    await store.execute("ui.key", { key: "ArrowRight" }); expect(store.document.elements[0]!.x).toBe(1);
    await store.execute("undo"); expect(store.document.elements[0]!.x).toBe(0);
    await store.execute("run_action", { name: "changeStrokeColor", data: { color: "#ff0000" } });
    expect(store.document.elements[0]!.strokeColor).toBe("#ff0000");
    await store.execute("select", { ids: ["other"] });
    await store.execute("set_style", { ids: ["locked"], style: { strokeColor: "#0000ff" } });
    expect(store.document.elements[0]!.strokeColor).toBe("#0000ff"); expect(store.document.elements[0]!.locked).toBe(true);
    expect(store.document.elements[1]!.strokeColor).not.toBe("#0000ff");
  });
  test("native context menus select locked targets without consuming undo", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [filledRectangle("locked")] });
    await store.execute("lock"); await store.execute("select", { ids: [] });
    const elementMenu = await store.execute("get_context_menu", { x: 50, y: 40 }) as { type: string; items: ({ name: string } | "separator")[] };
    expect(elementMenu.type).toBe("element"); expect(store.ui.selectedIds).toEqual(["locked"]);
    expect(elementMenu.items.some(item => item !== "separator" && item.name === "toggleElementLock")).toBe(true);
    const canvasMenu = await store.execute("get_context_menu", { x: 500, y: 500 }) as typeof elementMenu;
    expect(canvasMenu.type).toBe("canvas"); expect(store.ui.selectedIds).toEqual([]);
    await store.execute("undo"); expect(store.document.elements[0]!.locked).toBe(false);
  });
  test("element links select source groups, confirm once, and cancel without mutation", async () => {
    const path = join(await directory(), "links.excalidraw"), store = await DocumentStore.open(path);
    await store.execute("create_elements", { elements: [rectangle("source"), filledRectangle("a", 300), filledRectangle("b", 500)] });
    await store.execute("group", { ids: ["a", "b"] }); await store.execute("save"); await store.execute("discard_changes");
    await store.execute("select", { ids: ["source"] });
    await store.execute("run_action", { name: "linkToElement" });
    expect(store.ui.selectedIds).toEqual([]);
    await store.execute("ui.pointer", { phase: "down", x: 350, y: 40 });
    expect(store.ui.elementLink?.targetIds).toEqual(["a", "b"]);
    expect(store.document.elements.find(el => el.id === "source")!.link).toBeNull();
    const uri = new URL(store.ui.elementLink!.link!);
    expect(uri.protocol).toBe("cutboard-native:"); expect(uri.searchParams.get("type")).toBe("group");
    expect(uri.searchParams.get("document")).toBe(path);
    await expect(store.execute("confirm_element_link", { expectedRevision: store.revision - 1 })).rejects.toThrow("Expected revision");
    await store.execute("confirm_element_link", { expectedRevision: store.revision });
    expect(store.document.elements.find(el => el.id === "source")!.link).toBe(uri.toString());
    await store.execute("undo");
    expect(store.document.elements.find(el => el.id === "source")!.link).toBeNull();
    expect(store.ui.elementLink).toBeUndefined();
    await store.execute("select", { ids: ["source"] }); await store.execute("run_action", { name: "linkToElement" });
    await store.execute("set_link_url", { link: "https://example.com" });
    const before = structuredClone(store.document.elements);
    await store.execute("cancel_element_link"); expect(store.document.elements).toEqual(before);
  });
  test("following local element links selects and fits targets without document history", async () => {
    const path = join(await directory(), "links.excalidraw"), store = await DocumentStore.open(path);
    await store.execute("create_elements", { elements: [rectangle("source"), rectangle("target", 2000)] });
    const url = new URL("cutboard-native://element");
    url.searchParams.set("document", path); url.searchParams.set("id", "target"); url.searchParams.set("type", "element");
    await store.execute("update_elements", { updates: [{ id: "source", fields: { link: url.toString() } }] });
    await store.execute("save");
    const result = await store.execute("follow_link", { id: "source" }) as { kind: string; ids: string[] };
    expect(result.kind).toBe("internal"); expect(result.ids).toEqual(["target"]);
    expect(store.ui.scrollX).toBeLessThan(0); expect(store.dirty).toBe(false);
    await store.execute("undo"); expect(store.document.elements.find(el => el.id === "source")!.link).toBeNull();
    await store.execute("update_elements", { updates: [{ id: "source", fields: { link: "https://excalidraw.com/#element=target" } }] });
    expect(await store.execute("follow_link", { id: "source" })).toMatchObject({ kind: "external", url: "https://excalidraw.com/#element=target" });
  });
  test("local group links honor their target type when an element ID collides", async () => {
    const path = join(await directory(), "groups.excalidraw"), store = await DocumentStore.open(path);
    const url = new URL("cutboard-native://element");
    url.searchParams.set("document", path); url.searchParams.set("id", "shared"); url.searchParams.set("type", "group");
    await store.execute("create_elements", { elements: [{ ...rectangle("source"), link: url.toString() }, rectangle("shared", 200), { ...rectangle("grouped", 400), groupIds: ["shared"] }] });
    const result = await store.execute("follow_link", { id: "source" }) as { ids: string[] };
    expect(result.ids).toEqual(["grouped"]);
  });
  test("element-link confirmation refuses intervening source edits", async () => {
    const store = await DocumentStore.open(join(await directory(), "conflict.excalidraw"));
    await store.execute("create_elements", { elements: [rectangle("source"), rectangle("target", 300)] });
    await store.execute("select", { ids: ["source"] }); await store.execute("run_action", { name: "linkToElement" });
    await store.execute("select_link_target", { ids: ["target"] });
    await store.execute("update_elements", { updates: [{ id: "source", fields: { link: "https://example.com/intervening" } }] });
    await expect(store.execute("confirm_element_link")).rejects.toThrow("source element changed");
    expect(store.document.elements.find(el => el.id === "source")!.link).toBe("https://example.com/intervening");
    await store.execute("ui.key", { key: "Escape" }); expect(store.ui.elementLink).toBeUndefined();
  });
  test("switching tools finalizes a pending recognized sketch once", async () => {
    const store = new DocumentStore();
    await store.execute("set_tool", { tool: "autoshape" });
    await store.execute("ui.pointer", { phase: "down", x: 0, y: 0 });
    for (const [x, y] of [[50, 0], [100, 0], [150, 0], [200, 0], [200, 50], [200, 100], [200, 150], [150, 150], [100, 150], [50, 150], [0, 150], [0, 100], [0, 50], [0, 0]]) await store.execute("ui.pointer", { phase: "move", x, y });
    await store.execute("set_tool", { tool: "selection" });
    expect(liveElements(store.document.elements).map(el => el.type)).toEqual(["rectangle"]);
    await store.execute("ui.pointer", { phase: "up", x: 0, y: 0 });
    expect(liveElements(store.document.elements)).toHaveLength(1);
    await store.execute("undo"); expect(liveElements(store.document.elements)).toHaveLength(0);
    await store.execute("set_tool", { tool: "autoshape" });
    await store.execute("run_action", { name: "finalize" });
    expect(liveElements(store.document.elements)).toHaveLength(0);
  });
  test("batch create is atomic and exactly one undo operation", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [rectangle("a"), rectangle("b", 200)] });
    expect(store.document.elements.filter(el => !el.isDeleted)).toHaveLength(2);
    await store.execute("undo");
    expect(store.document.elements.filter(el => !el.isDeleted)).toHaveLength(0);
    await store.execute("redo");
    const before = structuredClone(store.document);
    const revision = store.revision;
    await expect(store.execute("batch", { commands: [
      { method: "update_elements", params: { updates: [{ id: "a", fields: { x: 500 } }] } },
      { method: "update_elements", params: { updates: [{ id: "missing", fields: { x: 10 } }] } },
    ] })).rejects.toThrow("Unknown element");
    expect(store.document).toEqual(before);
    expect(store.revision).toBe(revision);
    await expect(store.execute("create_elements", { elements: [rectangle("c"), { type: "unknown" }] })).rejects.toThrow();
    expect(store.document).toEqual(before);
  });
  test("shared optimistic revisions reject stale mutations", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { expectedRevision: 0, elements: [rectangle("a")] });
    await expect(store.execute("delete_elements", { ids: ["a"], expectedRevision: 0 })).rejects.toThrow("Expected revision 0");
    expect(store.document.elements[0]!.isDeleted).toBe(false);
    expect(await store.snapshot(store.revision)).toEqual({ revision: store.revision, unchanged: true });
  });
  test("modifier-only keys publish binding state without hover or content changes, including release after Undo", async () => {
    const store = new DocumentStore();
    try {
      await store.execute("create_elements", { elements: [rectangle("a")] });
      const initial = await store.snapshot();
      if (!initial.document) throw new Error("Expected full snapshot");
      const subscription = new StateSubscription(initial);
      for (const key of [{ key: "Control", ctrl: true }, { key: "Control", phase: "up" }, { key: "z", ctrl: true }, { key: "Control", phase: "up" }]) {
        const previous = await store.snapshot();
        if (!previous.document) throw new Error("Expected full snapshot");
        const result = await store.execute("ui.key", key);
        const current = await store.snapshot(previous.revision);
        if (!current.document) throw new Error("Binding change was not published");
        const patch = subscription.encode(current).patch;
        expect(result).toMatchObject({ revision: current.revision });
        expect(current.revision).toBeGreaterThan(previous.revision);
        expect(current.ui.textToolHover ?? null).toBeNull(); expect(current.ui.arrowLabelDrag).toBeNull();
        expect(patch.document.appState?.isBindingEnabled).toBe(!key.ctrl);
        expect(await store.execute("get_scene")).toMatchObject({ revision: current.revision, appState: current.document.appState });
        if (key.key === "Control") {
          expect(current.document.elements).toEqual(previous.document.elements);
          expect([current.dirty, current.canUndo, current.canRedo]).toEqual([previous.dirty, previous.canUndo, previous.canRedo]);
          expect(patch.document.elements).toEqual({ upsert: [], removed: [] });
          expect(patch.layers).toEqual({ upsert: [], removed: [] });
        } else {
          expect(liveElements(current.document.elements)).toEqual([]); expect(current.canRedo).toBe(true);
        }
      }
      const revision = store.revision;
      await store.execute("ui.key", { key: "Control", phase: "up" });
      expect(await store.snapshot(revision)).toEqual({ revision, unchanged: true });
      await store.execute("redo"); expect(liveElements(store.document.elements).map(element => element.id)).toEqual(["a"]);
    } finally { store.dispose(); }
  });
  test("bound arrows and labels move with their container", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [rectangle("a"), rectangle("b", 300)] });
    await store.execute("connect", { fromId: "a", toId: "b", label: "request" });
    const arrow = store.document.elements.find(el => el.type === "arrow");
    expect(arrow?.type).toBe("arrow");
    if (!arrow || arrow.type !== "arrow") throw new Error("No arrow created");
    expect(arrow.startBinding?.elementId).toBe("a");
    expect(arrow.endBinding?.elementId).toBe("b");
    const old = structuredClone(arrow);
    await store.execute("update_elements", { updates: [{ id: "a", fields: { y: 200 } }] });
    const moved = store.document.elements.find(el => el.id === arrow.id);
    expect(moved).not.toEqual(old);
    expect(store.document.elements.filter(el => el.type === "text")).toHaveLength(1);
  });
  test("pointer drag commits one undo step and uses world coordinates", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [filledRectangle("a")] });
    await store.execute("select", { ids: [] });
    await store.execute("ui.pointer", { phase: "down", x: 50, y: 40 });
    await store.execute("ui.pointer", { phase: "move", x: 80, y: 90 });
    await store.execute("ui.pointer", { phase: "up", x: 100, y: 100 });
    expect(store.document.elements.find(el => el.id === "a")!.x).toBe(30);
    expect(store.document.elements.find(el => el.id === "a")!.y).toBe(50);
    await store.execute("undo");
    expect(store.document.elements.find(el => el.id === "a")!.x).toBe(0);
    await store.execute("undo");
    expect(liveElements(store.document.elements)).toHaveLength(0);
  });
  test("Enter follows source text, linear, image-crop, and frame editing branches", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [rectangle("shape"), { id: "arrow", type: "arrow", x: 200, y: 0, points: [[0, 0], [100, 0]] }, { id: "line", type: "line", x: 400, y: 0, points: [[0, 0], [100, 0]] }, { id: "frame", type: "frame", x: 600, y: 0, width: 200, height: 200, name: "Named", children: [] }] });
    for (const id of ["shape", "arrow"]) {
      await store.execute("select", { ids: [id] });
      const edit = await store.execute("ui.key", { key: "Enter" }) as { sessionId: string; elementId: string; text: string };
      expect(edit.sessionId).toBeTruthy(); expect(edit.text).toBe("");
      const label = store.document.elements.find(el => el.id === edit.elementId)!;
      expect(label.type === "text" && label.containerId).toBe(id);
      await store.execute("update_text", { sessionId: edit.sessionId, text: `Label for ${id}` });
      await store.execute("finish_text_edit", { sessionId: edit.sessionId });
      await store.execute("undo"); expect(store.document.elements.some(el => el.id === edit.elementId && !el.isDeleted)).toBe(false);
    }
    await store.execute("add_text", { text: "Existing", x: 100, y: 200 });
    const edit = await store.execute("ui.key", { key: "Enter" }) as { sessionId: string; text: string };
    expect(edit.text).toBe("Existing"); await store.execute("finish_text_edit", { sessionId: edit.sessionId, cancel: true });
    for (const [id, ctrl] of [["line", false], ["arrow", true]] as const) {
      await store.execute("select", { ids: [id] });
      await store.execute("ui.key", { key: "Enter", ctrl }); expect(store.ui.linearEditing).toBe(true);
      await store.execute("ui.key", { key: "Enter", ctrl }); expect(store.ui.linearEditing).toBe(true);
      await store.execute("ui.key", { key: "Escape" }); expect(store.ui.linearEditing).toBe(false);
    }
    await store.execute("select", { ids: ["frame"] });
    expect(await store.execute("ui.key", { key: "Enter" })).toMatchObject({ editFrameId: "frame", name: "Named" });
    await store.execute("paste_image", { data: createNativeCanvas(4, 4).toBuffer("image/png").toString("base64"), mimeType: "image/png" });
    const image = store.ui.selectedIds[0]!;
    await store.execute("ui.key", { key: "Enter" }); expect(store.document.appState.croppingElementId).toBe(image);
    await store.execute("ui.key", { key: "Enter" }); expect(store.document.appState.croppingElementId).toBeNull();
    await store.execute("ui.key", { key: "Enter" }); await store.execute("ui.key", { key: "Escape" }); expect(store.document.appState.croppingElementId).toBeNull();
    await store.execute("undo"); expect(store.document.elements.some(el => el.id === image && !el.isDeleted)).toBe(false);
  });
  test("native text entry carries explicit source initial-selection intent", async () => {
    const store = new DocumentStore();
    const created = await store.execute("add_text", { text: "Existing text", x: 50, y: 50 }) as { ids: string[] };
    const id = created.ids[0]!;
    const enter = await store.execute("ui.key", { key: "Enter" }) as { sessionId: string };
    expect(enter).toMatchObject({ elementId: id, text: "Existing text", initialSelection: { kind: "all" } });
    expect(store.ui.textSelection).toEqual([0, 13]);
    await store.execute("finish_text_edit", { sessionId: enter.sessionId, cancel: true });
    await store.execute("set_tool", { tool: "text" });
    const pointer = await store.execute("ui.pointer", { phase: "down", x: 65, y: 58 }) as { sessionId: string };
    expect(pointer).toMatchObject({ elementId: id, initialSelection: { kind: "point", x: 65, y: 58 } });
    await store.execute("finish_text_edit", { sessionId: pointer.sessionId, cancel: true });
    const doubleClick = await store.execute("ui.pointer", { phase: "down", x: 65, y: 58, clickCount: 2 }) as { sessionId: string };
    expect(doubleClick).toMatchObject({ elementId: id, initialSelection: { kind: "all" } });
    await store.execute("finish_text_edit", { sessionId: doubleClick.sessionId, cancel: true });
    const agent = await store.execute("begin_text_edit", { id }) as { sessionId: string; initialSelection?: unknown };
    expect(agent.initialSelection).toBeUndefined(); expect(store.ui.textCaret).toBe(13);
    await store.execute("finish_text_edit", { sessionId: agent.sessionId, cancel: true });
  });
  test("native text creation, typing and undo share history", async () => {
    const store = new DocumentStore();
    await store.execute("set_tool", { tool: "text" });
    await store.execute("ui.pointer", { phase: "down", x: 50, y: 50 });
    await store.execute("ui.pointer", { phase: "up", x: 50, y: 50 });
    await store.execute("ui.key", { key: "h", text: "hello" });
    await store.execute("ui.key", { key: "escape" });
    expect(store.document.elements.some(el => el.type === "text" && el.text === "hello")).toBe(true);
    await store.execute("undo");
    expect(liveElements(store.document.elements)).toHaveLength(0);
  });
  test("duplicate remaps group and binding references", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [rectangle("a"), rectangle("b", 300)] });
    await store.execute("connect", { fromId: "a", toId: "b" });
    const originals = liveElements(store.document.elements).map(el => el.id);
    await store.execute("group", { ids: originals });
    await store.execute("duplicate", { ids: originals });
    const copiedArrow = store.document.elements.find(el => el.type === "arrow" && !originals.includes(el.id));
    expect(copiedArrow?.type).toBe("arrow");
    if (!copiedArrow || copiedArrow.type !== "arrow") throw new Error("No duplicated arrow");
    expect(originals).not.toContain(copiedArrow.startBinding?.elementId);
    expect(originals).not.toContain(copiedArrow.endBinding?.elementId);
    expect(copiedArrow.groupIds).not.toEqual(store.document.elements[0]!.groupIds);
  });
  test("save preserves unknown fields and rejects external edits", async () => {
    const folder = await directory(), file = join(folder, "scene.excalidraw");
    const store = new DocumentStore();
    store.document.futureSetting = { preserved: true };
    await store.execute("create_elements", { elements: [{ ...rectangle("a"), customFutureProperty: { nested: 42 } }] });
    await store.execute("save", { path: file });
    const loaded = await DocumentStore.open(file);
    expect(loaded.document.futureSetting).toEqual({ preserved: true });
    expect(Reflect.get(loaded.document.elements[0]!, "customFutureProperty")).toEqual({ nested: 42 });
    await writeFile(file, (await readFile(file, "utf8")) + " ");
    await expect(loaded.execute("save")).rejects.toThrow("File changed outside Cutboard");
    await loaded.execute("save", { force: true });
    expect(JSON.parse(await readFile(file, "utf8")).futureSetting).toEqual({ preserved: true });
  });
  test("clipboard copies bindings and cut/paste shares undo", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [rectangle("a"), rectangle("b", 300)] });
    await store.execute("connect", { fromId: "a", toId: "b", label: "request" });
    await store.execute("select", { ids: liveElements(store.document.elements).map(el => el.id) });
    const copied = await store.execute("cut") as { text: string };
    expect(store.document.elements.filter(el => !el.isDeleted)).toHaveLength(0);
    await store.execute("paste", { text: copied.text, x: 500, y: 200 });
    const live = store.document.elements.filter(el => !el.isDeleted);
    expect(live).toHaveLength(4);
    const arrow = live.find(el => el.type === "arrow");
    if (!arrow || arrow.type !== "arrow") throw new Error("Missing pasted arrow");
    expect(live.some(el => el.id === arrow.startBinding?.elementId)).toBe(true);
    expect(live.some(el => el.id === arrow.endBinding?.elementId)).toBe(true);
    await store.execute("undo");
    expect(store.document.elements.filter(el => !el.isDeleted)).toHaveLength(0);
    await store.execute("undo");
    expect(store.document.elements.filter(el => !el.isDeleted)).toHaveLength(4);
  });
  test("agent edits interrupt human gestures without corrupting undo order", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [filledRectangle("a")] });
    await store.execute("select", { ids: [] });
    await store.execute("ui.pointer", { phase: "down", x: 50, y: 40 });
    await store.execute("ui.pointer", { phase: "move", x: 70, y: 60 });
    await store.execute("create_elements", { elements: [rectangle("agent", 400)] });
    await store.execute("ui.pointer", { phase: "up", x: 90, y: 80 });
    await store.execute("undo");
    expect(liveElements(store.document.elements).map(el => el.id)).toEqual(["a"]);
    expect(store.document.elements[0]!.x).toBe(20);
    await store.execute("undo");
    expect(store.document.elements[0]!.x).toBe(0);
  });
  test("line endpoint editing uses upstream geometry and one undo step", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [{ id: "line", type: "line", x: 0, y: 0, points: [[0, 0], [200, 0]] }] });
    await store.execute("ui.pointer", { phase: "down", x: 200, y: 0 });
    await store.execute("ui.pointer", { phase: "move", x: 220, y: 100 });
    await store.execute("ui.pointer", { phase: "up", x: 220, y: 150 });
    const line = store.document.elements[0]!;
    expect(line.width).toBe(220);
    expect(line.height).toBe(150);
    await store.execute("undo");
    expect(store.document.elements[0]!.height).toBe(0);
  });
  test("editing geometry matches source rotated free text, bound containers, and arrow labels", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [
      { id: "free", type: "text", x: 50, y: 100, text: "Rotated wrapped text", width: 130, autoResize: false, angle: Math.PI / 4 },
      { id: "diamond", type: "diamond", x: 300, y: 100, width: 240, height: 180, angle: Math.PI / 3, label: { text: "Bound text", textAlign: "left", verticalAlign: "top" } },
      { id: "arrow", type: "arrow", x: 700, y: 100, points: [[0, 0], [140, 120]], label: { text: "Arrow label" } },
    ] });
    for (const id of ["free", "diamond", "arrow"]) {
      const result = await store.execute("begin_text_edit", { id }) as { sessionId: string; elementId: string };
      const snapshot = await store.snapshot();
      if ("unchanged" in snapshot) throw new Error("Expected snapshot");
      const geometry = snapshot.ui.editingTextGeometry!, text = store.document.elements.find(el => el.id === result.elementId);
      if (!text || !isTextElement(text)) throw new Error("Missing editing text");
      const container = id === "free" ? null : store.document.elements.find(el => el.id === id)!;
      const point = container && isBoundToContainer(text) ? computeBoundTextPosition(container, text, new Map(liveElements(store.document.elements).map(el => [el.id, el]))) : text;
      expect([geometry.x, geometry.y]).toEqual([point.x, point.y]);
      expect([geometry.width, geometry.height]).toEqual([text.width, text.height]);
      expect(geometry.center).toEqual({ x: point.x + text.width / 2, y: point.y + text.height / 2 });
      expect(geometry.angle).toBe(id === "free" ? Math.PI / 4 : id === "diamond" ? Math.PI / 3 : 0);
      expect(geometry.inputWidth).toBe(text.width + (container ? 0.5 : 0));
      expect(geometry.wrapWidth).toBe(container ? getBoundTextMaxWidth(container, text) : text.width);
      expect(snapshot.ui.editingTextLayer?.id ?? null).toBe(geometry.angle ? text.id : null);
      await store.execute("finish_text_edit", { sessionId: result.sessionId, cancel: true });
    }
    expect((await store.snapshot()).ui?.editingTextGeometry).toBeNull();
  });
  test("native text replacement updates upstream originalText", async () => {
    const store = new DocumentStore();
    await store.execute("add_text", { text: "Before", x: 0, y: 0 });
    const id = store.document.elements[0]!.id;
    await store.execute("update_elements", { updates: [{ id, fields: { text: "After" } }] });
    const text = store.document.elements[0]!;
    if (text.type !== "text") throw new Error("Expected text");
    expect(text.originalText).toBe("After");
    expect(text.text).toBe("After");
  });
  test("native text sessions block competing writers and commit once", async () => {
    const store = new DocumentStore();
    const session = await store.execute("begin_text_edit", { x: 50, y: 40 }) as { sessionId: string; elementId: string };
    await store.execute("update_text", { sessionId: session.sessionId, text: "First" });
    await store.execute("get_tools");
    await expect(store.execute("update_elements", { updates: [{ id: session.elementId, fields: { text: "Competing writer" } }] })).rejects.toThrow("being edited");
    await store.execute("update_text", { sessionId: session.sessionId, text: "Final" });
    await store.execute("finish_text_edit", { sessionId: session.sessionId });
    await expect(store.execute("update_text", { sessionId: session.sessionId, text: "Stale" })).rejects.toThrow("ended or changed");
    expect(store.document.elements[0]!.type).toBe("text");
    await store.execute("undo");
    expect(liveElements(store.document.elements)).toHaveLength(0);
    const canceled = await store.execute("begin_text_edit", { x: 5, y: 5 }) as { sessionId: string };
    await store.execute("update_text", { sessionId: canceled.sessionId, text: "Discard" });
    await store.execute("finish_text_edit", { sessionId: canceled.sessionId, cancel: true });
    expect(liveElements(store.document.elements)).toHaveLength(0);
  });
  test("switching tools finishes only the owning client's text edit", async () => {
    const store = new DocumentStore(), native = { clientId: "native" }, agent = { clientId: "agent" };
    const session = await store.execute("begin_text_edit", { x: 50, y: 40 }, native) as { sessionId: string };
    await store.execute("update_text", { sessionId: session.sessionId, text: "Last characters" }, native);
    await expect(store.execute("set_tool", { tool: "rectangle" }, agent)).rejects.toThrow("another connected client");
    expect(store.ui.editingTextId).toBeDefined();
    await store.execute("set_tool", { tool: "rectangle" }, native);
    expect(store.ui.editingTextId).toBeUndefined();
    expect(store.ui.tool).toBe("rectangle");
    expect(liveElements(store.document.elements).some(el => el.type === "text" && el.originalText === "Last characters")).toBe(true);
    await store.execute("undo", {}, native);
    expect(liveElements(store.document.elements)).toHaveLength(0);
    await store.execute("begin_text_edit", { x: 100, y: 100 }, native);
    await store.execute("set_tool", { tool: "ellipse" }, native);
    expect(store.ui.editingTextId).toBeUndefined();
    expect(store.ui.tool).toBe("ellipse");
    expect(liveElements(store.document.elements)).toHaveLength(0);
  });
  test("text leases protect writers and draft recovery retains one undo step", async () => {
    const folder = await directory(), stateHome = process.env.XDG_STATE_HOME;
    process.env.XDG_STATE_HOME = folder;
    try {
      const path = join(folder, "draft.excalidraw"), store = await DocumentStore.open(path);
      const native = { clientId: "native" }, agent = { clientId: "agent" };
      const session = await store.execute("begin_text_edit", { x: 50, y: 40 }, native) as { sessionId: string };
      await expect(store.execute("begin_text_edit", {}, native)).rejects.toThrow("already active");
      await expect(store.execute("update_text", { sessionId: session.sessionId, text: "Competing writer" }, agent)).rejects.toThrow("another connected client");
      await expect(store.execute("ui.key", { key: "x" }, agent)).rejects.toThrow("another connected client");
      await store.execute("update_text", { sessionId: session.sessionId, text: "Recovered draft" }, native);
      await store.persistRecovery();
      const recovered = await DocumentStore.open(path);
      expect(recovered.document.elements.some(el => el.type === "text" && el.originalText === "Recovered draft")).toBe(true);
      expect(recovered.ui.editingTextId).toBeUndefined();
      await recovered.execute("undo"); expect(liveElements(recovered.document.elements)).toHaveLength(0);
      expect(await store.releaseClient("agent")).toBe(false);
      expect(await store.releaseClient("native")).toBe(true);
      await store.execute("create_elements", { elements: [rectangle("after-disconnect")] }, agent);
      await store.execute("undo"); await store.execute("undo"); expect(liveElements(store.document.elements)).toHaveLength(0);
    } finally {
      if (stateHome === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = stateHome;
    }
  });
  test("text hit testing binds the clicked container and ignores stale selection", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [rectangle("a"), rectangle("b", 300)] });
    await store.execute("select", { ids: ["a"] });
    const blank = await store.execute("begin_text_edit", { hitTest: true, x: 600, y: 200 }) as { sessionId: string; elementId: string };
    await store.execute("update_text", { sessionId: blank.sessionId, text: "Standalone" });
    await store.execute("finish_text_edit", { sessionId: blank.sessionId });
    const standalone = store.document.elements.find(el => el.id === blank.elementId)!;
    if (standalone.type !== "text") throw new Error("Missing standalone text");
    expect(standalone.containerId).toBeNull();
    expect(store.document.elements.find(el => el.id === "a")!.boundElements).toBeNull();
    const bound = await store.execute("begin_text_edit", { hitTest: true, x: 350, y: 40 }) as { sessionId: string; elementId: string };
    await store.execute("update_text", { sessionId: bound.sessionId, text: "Clicked B" });
    await store.execute("finish_text_edit", { sessionId: bound.sessionId });
    const label = store.document.elements.find(el => el.id === bound.elementId)!;
    if (label.type !== "text") throw new Error("Missing bound text");
    expect(label.containerId).toBe("b"); expect(store.ui.selectedIds).toEqual(["b"]);
  });
  test("committing a bound label keeps its container selected for native copying", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [rectangle("container")] });
    const session = await store.execute("begin_text_edit", { id: "container" }) as { sessionId: string; elementId: string };
    await store.execute("update_text", { sessionId: session.sessionId, text: "Bound label" });
    await store.execute("finish_text_edit", { sessionId: session.sessionId });
    expect(store.ui.selectedIds).toEqual(["container"]);
    const copied = await store.execute("copy") as { text: string };
    expect(JSON.parse(copied.text).elements.map((el: { id: string }) => el.id)).toEqual(["container", session.elementId]);
    await store.execute("paste", { text: copied.text, x: 300, y: 0 });
    const label = store.document.elements.filter(el => el.type === "text").at(-1)!;
    if (label.type !== "text") throw new Error("Missing copied label");
    expect(label.containerId).toBe(store.ui.selectedIds[0]!);
  });
  test("upstream actions preserve grouping and UI actions stay outside document undo", async () => {
    const folder = await directory(), store = new DocumentStore();
    await store.execute("create_elements", { elements: [rectangle("a"), rectangle("b", 300)] });
    await store.execute("run_action", { name: "group" });
    expect(store.document.elements[0]!.groupIds).toHaveLength(1);
    await store.execute("run_action", { name: "ungroup" });
    expect(store.document.elements[0]!.groupIds).toHaveLength(0);
    await store.execute("save", { path: join(folder, "scene.excalidraw") });
    await store.execute("run_action", { name: "zoomIn" });
    await store.execute("run_action", { name: "selectAll" });
    expect(store.dirty).toBe(false);
    const zoom = store.ui.zoom;
    await store.execute("undo");
    expect(store.document.elements[0]!.groupIds).toHaveLength(1);
    expect(store.ui.zoom).toBe(zoom);
  });
  test("upstream shape conversion and fonts execute with native metrics", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [{ ...rectangle("shape"), label: { text: "Label" } }] });
    expect(store.ui.selectedIds).toEqual(["shape"]);
    await store.execute("run_action", { name: "changeElementType", data: { type: "diamond" } });
    expect(store.document.elements.find(el => el.id === "shape")!.type).toBe("diamond");
    await store.execute("run_action", { name: "changeFontFamily", data: { currentItemFontFamily: 8 } });
    const text = store.document.elements.find(el => el.type === "text");
    if (text?.type !== "text") throw new Error("Missing bound text");
    expect(text.fontFamily).toBe(8);
    await store.execute("run_action", { name: "toggleWrap" });
    await store.execute("run_action", { name: "toggleWrap" });
    expect(store.document.elements.find(el => el.id === "shape")!.isDeleted).toBe(false);
    expect(store.document.elements.find(el => el.id === "shape")!.type).toBe("diamond");
    await expect(store.execute("run_action", { name: "copyElementLink" })).rejects.toThrow("Save the drawing");
    await store.execute("save", { path: join(await directory(), "linked.excalidraw") });
    const copied = await store.execute("run_action", { name: "copyElementLink" }) as { text: string };
    expect(new URL(copied.text).protocol).toBe("cutboard-native:");
    expect(new URL(copied.text).searchParams.get("id")).toBe("shape");
  });
  test("view mode prevents human edits and native interface flags are shared", async () => {
    const store = new DocumentStore();
    await store.execute("run_action", { name: "viewMode" });
    await store.execute("set_tool", { tool: "rectangle" });
    await store.execute("ui.pointer", { phase: "down", x: 0, y: 0 });
    await store.execute("ui.pointer", { phase: "up", x: 100, y: 100 });
    expect(liveElements(store.document.elements)).toHaveLength(0);
    await store.execute("set_interface", { viewMode: false, searchOpen: true, statsOpen: true });
    expect(store.ui.viewMode).toBe(false);
    expect(store.ui.searchOpen).toBe(true);
    expect(store.ui.statsOpen).toBe(true);
  });
  test("command discovery returns machine-usable schemas", () => {
    const manifest = commandManifest();
    expect(manifest.find(command => command.name === "create_elements")?.inputSchema.type).toBe("object");
    expect(manifest.some(command => command.name === "batch")).toBe(true);
    expect(() => parseRequest({ method: "save" })).toThrow();
  });
  test("Unix service protects socket and refuses a duplicate owner", async () => {
    const folder = await directory(), path = join(folder, "engine.sock");
    const engine = await startServer({ socket: path, file: join(folder, "scene.excalidraw"), autosave: false, library: new LibraryStore(join(folder, "library")), locale: new LocaleStore(join(folder, "preferences")), preferences: new PreferencesStore(join(folder, "preferences")) });
    try {
      expect((await stat(path)).mode & 0o777).toBe(0o600);
      expect((await stat(folder)).mode & 0o777).toBe(0o700);
      await expect(startServer({ socket: path, file: join(folder, "other.excalidraw"), library: new LibraryStore(join(folder, "library")), locale: new LocaleStore(join(folder, "preferences")), preferences: new PreferencesStore(join(folder, "preferences")) })).rejects.toThrow("already listening");
    } finally { await engine.close(); }
  });
});

test("requests split across socket chunks keep multibyte text and the following request", async () => {
  const { createConnection } = await import("node:net");
  const { createInterface } = await import("node:readline");
  const directory = await mkdtemp(join(tmpdir(), "cutboard-framing-"));
  const server = await startServer({ socket: join(directory, "engine.sock"), file: join(directory, "drawing.excalidraw"), autosave: false, library: new LibraryStore(join(directory, "library")), locale: new LocaleStore(join(directory, "preferences")), preferences: new PreferencesStore(join(directory, "preferences")) });
  const socket = createConnection(server.socketPath);
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
  try {
    await new Promise(resolve => socket.once("connect", resolve));
    const create = Buffer.from(`${JSON.stringify({ id: 1, method: "create_elements", params: { elements: [{ id: "label", type: "text", x: 0, y: 0, text: "日本語".repeat(2000) }] } })}\n`);
    const follow = Buffer.from(`${JSON.stringify({ id: 2, method: "get_scene", params: { ids: ["label"] } })}\n`);
    const bytes = Buffer.concat([create, follow]);
    // Split inside a three-byte character, and deliver the next request in the same write as the first newline.
    const cuts = [37, 38, 1000, create.length - 1, bytes.length];
    let start = 0;
    for (const end of cuts) { socket.write(bytes.subarray(start, end)); start = end; await Bun.sleep(5); }
    const reply = async () => JSON.parse((await lines.next()).value ?? "");
    const replies = [await reply(), await reply()];
    expect(replies.map(reply => reply.id)).toEqual([1, 2]);
    expect(replies[1].result.elements[0].text).toBe("日本語".repeat(2000));
  } finally {
    socket.destroy(); await server.close(); await rm(directory, { recursive: true, force: true });
  }
});

test("a request line over 64 MiB is rejected even when split across chunks", async () => {
  const { createConnection } = await import("node:net");
  const { createInterface } = await import("node:readline");
  const directory = await mkdtemp(join(tmpdir(), "cutboard-limit-"));
  const server = await startServer({ socket: join(directory, "engine.sock"), file: join(directory, "drawing.excalidraw"), autosave: false, library: new LibraryStore(join(directory, "library")), locale: new LocaleStore(join(directory, "preferences")), preferences: new PreferencesStore(join(directory, "preferences")) });
  const socket = createConnection(server.socketPath);
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
  try {
    await new Promise(resolve => socket.once("connect", resolve));
    const prefix = '{"id":1,"method":"ping","params":{"pad":"';
    socket.write(`${prefix}${"A".repeat(64 * 1024 * 1024 - prefix.length + 1)}"}}\n`);
    expect(JSON.parse((await lines.next()).value ?? "").error.code).toBe("REQUEST_TOO_LARGE");
  } finally {
    socket.destroy(); await server.close(); await rm(directory, { recursive: true, force: true });
  }
});

test("a committed edit whose broadcast fails gets one success reply and subscribers get the render error", async () => {
  const { createConnection } = await import("node:net");
  const { createInterface } = await import("node:readline");
  const directory = await mkdtemp(join(tmpdir(), "cutboard-reply-"));
  const server = await startServer({ socket: join(directory, "engine.sock"), file: join(directory, "drawing.excalidraw"), autosave: false, library: new LibraryStore(join(directory, "library")), locale: new LocaleStore(join(directory, "preferences")), preferences: new PreferencesStore(join(directory, "preferences")) });
  const socket = createConnection(server.socketPath);
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await lines.next()).value ?? "");
  try {
    await new Promise(resolve => socket.once("connect", resolve));
    socket.write(`${JSON.stringify({ id: 1, method: "subscribe", params: { incremental: true } })}\n`);
    expect((await next()).id).toBe(1);
    const snapshot = server.store.snapshot.bind(server.store);
    let failures = 0;
    server.store.snapshot = async (...args) => { if (failures++ < 2) throw new Error("render exploded"); return snapshot(...args); };
    socket.write(`${JSON.stringify({ id: 2, method: "create_elements", params: { elements: [{ id: "box", type: "rectangle", x: 0, y: 0, width: 10, height: 10 }] } })}\n`);
    socket.write(`${JSON.stringify({ id: 3, method: "ping", params: {} })}\n`);
    const messages = [];
    for (let message = await next(); message.id !== 3; message = await next()) messages.push(message);
    expect(messages.filter(message => message.id === 2).map(message => message.error?.code ?? "result")).toEqual(["result"]);
    expect(messages.some(message => message.id === null && message.error?.code === "RENDER_FAILED")).toBe(true);
    expect(server.store.document.elements.map(element => element.id)).toEqual(["box"]);
  } finally {
    socket.destroy(); await server.close(); await rm(directory, { recursive: true, force: true });
  }
});
