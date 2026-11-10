import { expect, spyOn, test } from "bun:test";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { startServer } from "../engine/server";
import { StateSubscription, type DocumentSnapshot } from "../engine/subscription";
import { EngineClient } from "../agent/client";
import { LibraryStore } from "../engine/library";
import { LocaleStore } from "../engine/locale";
import { PreferencesStore } from "../engine/preferences";

type Patch = ReturnType<StateSubscription["encode"]>["patch"];
async function fullState(store: DocumentStore) {
  const state = await store.snapshot(undefined, false);
  if (!state.document) throw new Error("Expected a complete snapshot");
  return state;
}

test("incremental native subscriptions retain full clients and send only one dragged layer", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-subscription-"));
  const server = await startServer({ socket: join(directory, "engine.sock"), file: join(directory, "drawing.excalidraw"), autosave: false, library: new LibraryStore(join(directory, "library")), locale: new LocaleStore(join(directory, "preferences")), preferences: new PreferencesStore(join(directory, "preferences")) });
  const client = await EngineClient.connect({ socket: server.socketPath, start: false });
  const native = createConnection(server.socketPath);
  const legacy = createConnection(server.socketPath);
  const nativeLines = createInterface({ input: native })[Symbol.asyncIterator]();
  const legacyLines = createInterface({ input: legacy })[Symbol.asyncIterator]();
  const snapshots = spyOn(server.store, "snapshot");
  const next = async (lines: typeof nativeLines) => {
    const line = await lines.next();
    if (line.done) throw new Error("Subscription ended unexpectedly");
    return JSON.parse(line.value) as { result?: DocumentSnapshot; event?: string; state?: DocumentSnapshot; patch?: Patch };
  };
  try {
    await Promise.all([once(native, "connect"), once(legacy, "connect")]);
    await client.call("create_elements", { elements: Array.from({ length: 1000 }, (_, index) => ({ id: `box-${index}`, type: "rectangle", x: index * 150, y: 0, width: 100, height: 80 })) });
    await expect(client.call("subscribe", { incremental: "yes" })).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    await expect(client.call("subscribe", { expectedRevision: server.store.revision + 1 })).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
    expect(snapshots).not.toHaveBeenCalled();
    native.write(`${JSON.stringify({ id: 1, method: "subscribe", params: { incremental: true, embedPatches: true } })}\n`);
    legacy.write(`${JSON.stringify({ id: 2, method: "subscribe", params: {} })}\n`);
    const initial = (await next(nativeLines)).result!;
    expect((await next(legacyLines)).result!.revision).toBe(initial.revision);
    expect(snapshots).toHaveBeenCalledTimes(2);
    await client.call("update_elements", { updates: [{ id: "box-0", fields: { x: 25 } }] });
    const changed = await next(nativeLines);
    const compatible = await next(legacyLines);
    expect(changed.event).toBe("patch");
    expect(changed.patch!.baseRevision).toBe(initial.revision);
    expect(changed.patch!.document.elements.upsert.map(element => element.id)).toEqual(["box-0"]);
    expect(changed.patch!.layers.upsert.map(layer => layer.id)).toEqual(["box-0"]);
    expect(changed.patch!.selectionOutlines.upsert.map(outline => outline.id)).toEqual(["box-0"]);
    expect(changed.patch!.selectionOutlines.order).toBeUndefined();
    expect(changed.patch!.ui).not.toHaveProperty("selectionOutlines");
    expect(changed.patch!.ui).not.toHaveProperty("embeds");
    expect(changed.patch!.embeds).toEqual({ upsert: [], removed: [] });
    expect(changed.patch!.layers.order).toBeUndefined();
    expect(changed.patch!.document.files).toEqual({ upsert: {}, removed: [] });
    expect(Buffer.byteLength(JSON.stringify(changed))).toBeLessThan(Buffer.byteLength(JSON.stringify(initial)) / 100);
    expect(compatible.event).toBe("state");
    expect(compatible.state!.document.elements).toHaveLength(1000);
    expect(compatible.state!.revision).toBe(changed.patch!.revision);
    await client.call("set_viewport", { zoom: 2 });
    const navigation = (await next(nativeLines)).patch!;
    expect(navigation.ui.zoom).toBe(2);
    expect(navigation.document.elements.upsert).toEqual([]);
    expect(navigation.layers.upsert).toEqual([]);
    expect(navigation.selectionOutlines).toEqual({upsert:[],removed:[]});
  } finally {
    snapshots.mockRestore();
    native.destroy(); legacy.destroy(); client.close();
    await server.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 15_000);

test("patch fingerprints preserve extension changes, file keys, deletion and ordering", async () => {
  const store = new DocumentStore();
  await store.execute("create_elements", { elements: [
    { id: "a", type: "rectangle", x: 0, y: 0, width: 100, height: 80 },
    { id: "b", type: "rectangle", x: 200, y: 0, width: 100, height: 80 },
  ] });
  const cursor = new StateSubscription(await fullState(store));
  await store.execute("update_elements", { updates: [{ id: "a", fields: { vendor: { retained: true } } }] });
  store.document.files = parseDocument({ type: "excalidraw", elements: [], files: { alias: { id: "file-id", created: 1, mimeType: "image/png", dataURL: "data:image/png;base64,AA==" } } }).files;
  store.document.vendor = { retained: true };
  store.revision++;
  const changes = cursor.encode(await fullState(store)).patch;
  expect(Reflect.get(changes.document.elements.upsert[0]!, "vendor")).toEqual({ retained: true });
  expect(changes.document.files.upsert.alias!.id).toBe(store.document.files.alias!.id);
  expect(changes.document.extras!.vendor).toEqual({ retained: true });
  await store.execute("reorder", { ids: ["a"], position: "front" });
  const reordered = cursor.encode(await fullState(store)).patch;
  expect(reordered.document.elements.order).toEqual(["b", "a"]);
  expect(reordered.layers.order).toEqual(["b", "a"]);
  await store.execute("delete_elements", { ids: ["a"] });
  const removed = cursor.encode(await fullState(store)).patch;
  expect(removed.document.elements.upsert.find(element => element.id === "a")!.isDeleted).toBe(true);
  expect(removed.layers.removed).toEqual(["a"]);
  store.document.files = {};
  store.revision++;
  expect(cursor.encode(await fullState(store)).patch.document.files.removed).toEqual(["alias"]);
});

test("file patches track image bytes and mutable metadata independently for each subscriber", async () => {
  const store = new DocumentStore(parseDocument({ type: "excalidraw", elements: [], files: {
    alias: { id: "file-id", created: 1, mimeType: "image/png", dataURL: "data:image/png;base64,AA==", vendor: { label: "original" } },
  } }));
  try {
    const state = await fullState(store);
    const first = new StateSubscription(state), second = new StateSubscription(state);
    const file = state.document.files.alias!;
    const vendor = { label: "original" };
    Reflect.set(file, "vendor", vendor);
    expect(first.encode(state).patch.document.files).toEqual({ upsert: {}, removed: [] });

    file.dataURL = parseDocument({ type: "excalidraw", elements: [], files: {
      replacement: { ...file, dataURL: "data:image/png;base64,AQ==" },
    } }).files.replacement!.dataURL;
    expect(first.encode(state).patch.document.files).toEqual({ upsert: { alias: file }, removed: [] });
    expect(first.encode(state).patch.document.files.upsert).toEqual({});
    file.lastRetrieved = 2;
    expect(first.encode(state).patch.document.files.upsert).toEqual({ alias: file });
    vendor.label = "changed in place";
    expect(first.encode(state).patch.document.files.upsert).toEqual({ alias: file });
    expect(second.encode(state).patch.document.files.upsert).toEqual({ alias: file });

    delete state.document.files.alias;
    expect(first.encode(state).patch.document.files).toEqual({ upsert: {}, removed: ["alias"] });
    expect(second.encode(state).patch.document.files.removed).toEqual(["alias"]);
    state.document.files.alias = file;
    expect(first.encode(state).patch.document.files).toEqual({ upsert: { alias: file }, removed: [] });
    expect(second.encode(state).patch.document.files.upsert).toEqual({ alias: file });
    state.document.files.alias = structuredClone(file);
    expect(first.encode(state).patch.document.files.upsert).toEqual({});
  } finally { store.dispose(); }
});

test("opt-in embed patches send small pan layouts while retaining full snapshots and older incremental clients", async () => {
  const html = `<!doctype html><body>Local content<!--${"x".repeat(512 * 1024)}--></body>`;
  const store = new DocumentStore(parseDocument({ type: "excalidraw", elements: [
    { id: "page", type: "iframe", x: 50, y: 60, width: 500, height: 400, customData: { generationData: { status: "done", html } } },
  ] }));
  const initial = await fullState(store), initialPlan = initial.ui.embeds[0]!;
  const compact = new StateSubscription(initial, { embedPatches: true });
  const compatible = new StateSubscription(initial);
  await store.execute("set_viewport", { scrollX: 12, scrollY: -7 });
  const current = await fullState(store), navigation = compact.encode(current).patch;
  expect(navigation.ui).not.toHaveProperty("embeds");
  const { resolution, ...layout } = current.ui.embeds[0]!;
  expect(navigation.embeds).toEqual({ upsert: [layout], removed: [] });
  expect(navigation.embeds!.upsert[0]).not.toHaveProperty("resolution");
  expect(navigation.document.elements.upsert).toEqual([]);
  expect(Buffer.byteLength(JSON.stringify(navigation))).toBeLessThan(16_384);
  const oldNavigation = compatible.encode(current).patch;
  expect(oldNavigation).not.toHaveProperty("embeds");
  expect("embeds" in oldNavigation.ui && oldNavigation.ui.embeds).toEqual(current.ui.embeds);
  expect(Buffer.byteLength(JSON.stringify(navigation))).toBeLessThan(Buffer.byteLength(JSON.stringify(oldNavigation)) / 32);
  expect(current.ui.embeds[0]!.resolution).toEqual(initialPlan.resolution);
  expect(resolution.content).toEqual({ type: "document", html });

  const replacement = "<!doctype html><body>Updated local content</body>";
  await store.execute("update_elements", { updates: [{ id: "page", fields: { customData: { generationData: { status: "done", html: replacement } } } }] });
  const replaced = await fullState(store), content = compact.encode(replaced).patch;
  expect(content.embeds).toEqual({ upsert: replaced.ui.embeds, removed: [] });
  expect(content.embeds!.upsert[0]!.resolution!.content).toEqual({ type: "document", html: replacement });
  expect(content.embeds!.upsert[0]!.x).toBe(layout.x);
  expect("embeds" in compatible.encode(replaced).patch.ui).toBe(true);
  await store.execute("set_viewport", { scrollX: 13 });
  const later = compact.encode(await fullState(store)).patch;
  expect(later.embeds!.upsert).toHaveLength(1);
  expect(later.embeds!.upsert[0]).not.toHaveProperty("resolution");
  expect(JSON.stringify(later)).not.toContain(replacement);
  const full = await store.execute("get_state") as DocumentSnapshot;
  expect(full.ui.embeds[0]!.resolution.content).toEqual({ type: "document", html: replacement });
  expect(full.document.elements[0]!.customData?.generationData).toEqual({ status: "done", html: replacement });
});

test("embed patches preserve independent content fingerprints, ordering, deletion and full reintroduction", async () => {
  const store = new DocumentStore(parseDocument({ type: "excalidraw", elements: ["a", "b"].map((id, index) => ({
    id, type: "iframe", x: index * 400, y: 0, width: 300, height: 200,
    customData: { generationData: { status: "done", html: `<body>${id}</body>` } },
  })) }));
  const initial = await fullState(store), cursor = new StateSubscription(initial, { embedPatches: true });
  // Trusted snapshots can reuse mutable objects; the cursor must retain fingerprints.
  const plan = initial.ui.embeds[0]!;
  const mutable = plan.resolution.content;
  if (mutable.type !== "document") throw new Error("Expected generated HTML");
  mutable.html = "<body>In-place change</body>";
  store.revision++; initial.revision = store.revision;
  expect(cursor.encode(initial).patch.embeds!.upsert).toEqual([plan]);
  expect(cursor.encode(await fullState(store)).patch.embeds!.upsert[0]!.resolution!.content).toEqual({ type: "document", html: "<body>a</body>" });
  await store.execute("reorder", { ids: ["a"], position: "front" });
  expect(cursor.encode(await fullState(store)).patch.embeds).toEqual({ upsert: [], removed: [], order: ["b", "a"] });
  await store.execute("delete_elements", { ids: ["a"] });
  expect(cursor.encode(await fullState(store)).patch.embeds).toEqual({ upsert: [], removed: ["a"], order: ["b"] });
  await store.execute("undo");
  const restored = await fullState(store), changes = cursor.encode(restored).patch.embeds!;
  expect(changes.order).toEqual(["b", "a"]);
  expect(changes.upsert).toEqual([restored.ui.embeds.find(plan => plan.id === "a")!]);
  expect(changes.upsert[0]!.resolution!.content).toEqual({ type: "document", html: "<body>a</body>" });
  expect(changes.removed).toEqual([]);
  expect(cursor.encode(restored).patch.embeds).toEqual({ upsert: [], removed: [] });
});
