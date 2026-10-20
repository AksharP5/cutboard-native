import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DocumentStore } from "../engine/document";
import { startServer } from "../engine/server";
import { commandManifest, parseRequest, recoveryJournalPath } from "../engine/protocol";
import { createNativeCanvas, isArrowElement } from "../engine/upstream";
import { claimDocument } from "../engine/ownership";

const temporary: string[] = [];
afterEach(async () => { await Promise.all(temporary.splice(0).map(path => rm(path, { recursive: true, force: true }))); });
async function directory() { const path = await mkdtemp(join(tmpdir(), "cutboard-engine-")); temporary.push(path); return path; }
const rectangle = (id: string, x = 0) => ({ id, type: "rectangle", x, y: 0, width: 100, height: 80 });

describe("shared document commands", () => {
  test("document kernel locks protect custom sockets and saved-copy targets", async () => {
    const folder = await directory(), runtime = process.env.XDG_RUNTIME_DIR;
    process.env.XDG_RUNTIME_DIR = folder;
    const path = join(folder, "open.excalidraw");
    let engine: Awaited<ReturnType<typeof startServer>> | undefined;
    try {
      engine = await startServer({ file: path, socket: join(folder, "first.sock"), autosave: false });
      await expect(startServer({ file: path, socket: join(folder, "second.sock"), autosave: false })).rejects.toThrow("already open in another engine");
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
      expect(recovered.document.elements.map(el => el.id)).toEqual(["saved", "unsaved"]);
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
    const source = new DocumentStore(), data = createNativeCanvas(8, 4).toBuffer("image/png").toString("base64");
    await source.execute("paste_image", { data, mimeType: "image/png", width: 80 });
    await source.execute("library_add", { name: "Image" });
    const library = await source.execute("library_get") as { items: { id: string; preview: { svg: string; width: number; height: number } }[] };
    expect(library.items[0]!.preview.svg).toContain("<svg");
    expect(library.items[0]!.preview.width).toBeGreaterThan(0);
    const path = join(await directory(), "images.excalidrawlib");
    await source.execute("library_export", { path });
    const target = new DocumentStore();
    await target.execute("library_import", { path });
    const imported = await target.execute("library_get") as typeof library;
    await target.execute("library_insert", { id: imported.items[0]!.id, x: 50, y: 40 });
    const image = target.document.elements[0]!;
    if (image.type !== "image" || !image.fileId) throw new Error("Missing inserted image");
    expect(String(target.document.files[image.fileId]!.dataURL)).toBe(`data:image/png;base64,${data}`);
    expect([image.x, image.y]).toEqual([50, 40]);
    await target.execute("undo"); expect(target.document.elements).toHaveLength(0);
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
      expect(store.document.elements.map(el => [el.id, el.x])).toEqual([["original", 75]]);
      expect(store.dirty).toBe(false);
      expect(await Bun.file(recoveryJournalPath(path)).exists()).toBe(false);
      await store.execute("undo"); expect(store.document.elements).toHaveLength(1);
      const reopened = await DocumentStore.open(path);
      expect(reopened.document.elements).toHaveLength(1);
      expect(reopened.recovery).toBeNull();
      await store.execute("create_elements", { elements: [rectangle("retained")] });
      await store.persistRecovery();
      await writeFile(path, "broken JSON");
      await expect(store.execute("discard_changes")).rejects.toThrow();
      expect(store.document.elements).toHaveLength(2);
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
    expect(store.document.elements.map(el => el.id)).toEqual(["b"]);
    await store.execute("undo"); expect(store.document.elements.map(el => el.id)).toEqual(["a"]);
    await store.execute("redo");
    const copied = await store.execute("save", { path: copyPath }) as { copy: boolean; filePath: string };
    expect(copied).toMatchObject({ copy: true, filePath: path }); expect(store.dirty).toBe(true);
    expect(JSON.parse(await readFile(path, "utf8")).elements[0].id).toBe("a");
    expect(JSON.parse(await readFile(copyPath, "utf8")).elements[0].id).toBe("b");
    await store.execute("save"); expect(store.dirty).toBe(false);
    expect(JSON.parse(await readFile(path, "utf8")).elements[0].id).toBe("b");
    expect((await store.execute("ping") as { filePath: string }).filePath).toBe(path);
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
    expect(store.document.elements).toHaveLength(0);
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
    expect(store.document.elements).toHaveLength(0);
    await store.execute("set_tool", { tool: "rectangle", locked: true });
    await store.execute("ui.pointer", { phase: "down", x: 0, y: 0 });
    await store.execute("ui.pointer", { phase: "up", x: 100, y: 100 });
    expect(store.ui.tool).toBe("rectangle");
    await store.execute("set_tool_lock", { locked: false });
    await store.execute("ui.pointer", { phase: "down", x: 200, y: 0 });
    await store.execute("ui.pointer", { phase: "up", x: 300, y: 100 });
    expect(store.ui.tool).toBe("selection");
    await store.execute("ui.key", { key: "z", ctrl: true });
    expect(store.document.elements).toHaveLength(1);
    await store.execute("undo"); expect(store.document.elements).toHaveLength(0);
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
    await store.execute("ui.pointer", { phase: "down", x: 60, y: 60 });
    await store.execute("ui.pointer", { phase: "up", x: 80, y: 90 });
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
    expect(store.document.elements).toHaveLength(5);
    const arrows = store.document.elements.filter(isArrowElement);
    expect(arrows.every(el => el.elbowed && el.startBinding?.elementId === "parent" && !!el.endBinding)).toBe(true);
    expect(store.document.elements.find(el => el.id === "parent")!.boundElements?.map(el => el.id).sort()).toEqual(arrows.map(el => el.id).sort());
    await store.execute("ui.key", { key: "ArrowLeft", alt: true });
    expect(store.ui.selectedIds).toEqual(["parent"]);
    await store.execute("ui.key", { phase: "up", key: "Alt" });
    await store.execute("undo"); expect(store.document.elements).toEqual(before);
    await store.execute("ui.key", { key: "ArrowDown", ctrl: true });
    await store.execute("ui.key", { key: "Escape" });
    expect(store.ui.flowchartActive).toBe(false); expect(store.document.elements).toEqual(before);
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
    expect(store.document.elements).toHaveLength(4);
    await store.execute("undo"); expect(store.document.elements).toHaveLength(3);
    await store.execute("undo"); expect(store.document.elements.map(el => el.id)).toEqual(["parent"]);
    await store.execute("ui.key", { key: "ArrowDown", ctrl: true }, { clientId: "native" });
    expect(await store.releaseClient("native")).toBe(true);
    expect(store.ui.flowchartActive).toBe(false); expect(store.document.elements).toHaveLength(1);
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
    await store.execute("undo"); expect(store.document.elements).toHaveLength(0);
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
    expect(store.document.elements.every(el => el.width > 100 && el.height > 80)).toBe(true);
    expect(store.document.elements[1]!.x).toBeGreaterThan(200);
    await store.execute("undo");
    expect(store.document.elements.map(el => [el.x, el.width, el.height])).toEqual([[0, 100, 80], [200, 100, 80]]);
  });
  test("native context menus select locked targets without consuming undo", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [rectangle("locked")] });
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
    await store.execute("create_elements", { elements: [rectangle("source"), rectangle("a", 300), rectangle("b", 500)] });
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
    expect(store.document.elements.map(el => el.type)).toEqual(["rectangle"]);
    await store.execute("ui.pointer", { phase: "up", x: 0, y: 0 });
    expect(store.document.elements).toHaveLength(1);
    await store.execute("undo"); expect(store.document.elements).toHaveLength(0);
    await store.execute("set_tool", { tool: "autoshape" });
    await store.execute("run_action", { name: "finalize" });
    expect(store.document.elements).toHaveLength(0);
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
    await store.execute("create_elements", { elements: [rectangle("a")] });
    await store.execute("select", { ids: [] });
    await store.execute("ui.pointer", { phase: "down", x: 50, y: 40 });
    await store.execute("ui.pointer", { phase: "move", x: 80, y: 90 });
    await store.execute("ui.pointer", { phase: "up", x: 100, y: 100 });
    expect(store.document.elements.find(el => el.id === "a")!.x).toBe(50);
    expect(store.document.elements.find(el => el.id === "a")!.y).toBe(60);
    await store.execute("undo");
    expect(store.document.elements.find(el => el.id === "a")!.x).toBe(0);
    await store.execute("undo");
    expect(store.document.elements).toHaveLength(0);
  });
  test("native text creation, typing and undo share history", async () => {
    const store = new DocumentStore();
    await store.execute("set_tool", { tool: "text" });
    await store.execute("ui.pointer", { phase: "down", x: 50, y: 50 });
    await store.execute("ui.key", { key: "h", text: "hello" });
    await store.execute("ui.key", { key: "escape" });
    expect(store.document.elements.some(el => el.type === "text" && el.text === "hello")).toBe(true);
    await store.execute("undo");
    expect(store.document.elements).toHaveLength(0);
  });
  test("duplicate remaps group and binding references", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [rectangle("a"), rectangle("b", 300)] });
    await store.execute("connect", { fromId: "a", toId: "b" });
    const originals = store.document.elements.map(el => el.id);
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
    await store.execute("select", { ids: store.document.elements.map(el => el.id) });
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
    await store.execute("create_elements", { elements: [rectangle("a")] });
    await store.execute("select", { ids: [] });
    await store.execute("ui.pointer", { phase: "down", x: 50, y: 40 });
    await store.execute("ui.pointer", { phase: "move", x: 70, y: 60 });
    await store.execute("create_elements", { elements: [rectangle("agent", 400)] });
    await store.execute("ui.pointer", { phase: "up", x: 90, y: 80 });
    await store.execute("undo");
    expect(store.document.elements.map(el => el.id)).toEqual(["a"]);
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
    expect(store.document.elements).toHaveLength(0);
    const canceled = await store.execute("begin_text_edit", { x: 5, y: 5 }) as { sessionId: string };
    await store.execute("update_text", { sessionId: canceled.sessionId, text: "Discard" });
    await store.execute("finish_text_edit", { sessionId: canceled.sessionId, cancel: true });
    expect(store.document.elements).toHaveLength(0);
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
      await recovered.execute("undo"); expect(recovered.document.elements).toHaveLength(0);
      expect(await store.releaseClient("agent")).toBe(false);
      expect(await store.releaseClient("native")).toBe(true);
      await store.execute("create_elements", { elements: [rectangle("after-disconnect")] }, agent);
      await store.execute("undo"); await store.execute("undo"); expect(store.document.elements).toHaveLength(0);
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
    expect(store.document.elements).toHaveLength(0);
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
    const engine = await startServer({ socket: path, file: join(folder, "scene.excalidraw"), autosave: false });
    try {
      expect((await stat(path)).mode & 0o777).toBe(0o600);
      expect((await stat(folder)).mode & 0o777).toBe(0o700);
      await expect(startServer({ socket: path, file: join(folder, "other.excalidraw") })).rejects.toThrow("already listening");
    } finally { await engine.close(); }
  });
});
