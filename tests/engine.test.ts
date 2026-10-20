import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DocumentStore } from "../engine/document";
import { startServer } from "../engine/server";
import { commandManifest, parseRequest } from "../engine/protocol";

const temporary: string[] = [];
afterEach(async () => { await Promise.all(temporary.splice(0).map(path => rm(path, { recursive: true, force: true }))); });
async function directory() { const path = await mkdtemp(join(tmpdir(), "cutboard-engine-")); temporary.push(path); return path; }
const rectangle = (id: string, x = 0) => ({ id, type: "rectangle", x, y: 0, width: 100, height: 80 });

describe("shared document commands", () => {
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
