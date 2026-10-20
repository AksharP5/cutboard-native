import { expect, test } from "bun:test";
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
  const next = async (lines: typeof nativeLines) => {
    const line = await lines.next();
    if (line.done) throw new Error("Subscription ended unexpectedly");
    return JSON.parse(line.value) as { result?: DocumentSnapshot; event?: string; state?: DocumentSnapshot; patch?: Patch };
  };
  try {
    await Promise.all([once(native, "connect"), once(legacy, "connect")]);
    await client.call("create_elements", { elements: Array.from({ length: 1000 }, (_, index) => ({ id: `box-${index}`, type: "rectangle", x: index * 150, y: 0, width: 100, height: 80 })) });
    native.write(`${JSON.stringify({ id: 1, method: "subscribe", params: { incremental: true } })}\n`);
    legacy.write(`${JSON.stringify({ id: 2, method: "subscribe", params: {} })}\n`);
    const initial = (await next(nativeLines)).result!;
    expect((await next(legacyLines)).result!.revision).toBe(initial.revision);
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
    native.destroy(); legacy.destroy(); client.close();
    await server.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 15_000);

test("patch fingerprints preserve in-place extension changes, file keys, deletion and ordering", async () => {
  const store = new DocumentStore();
  await store.execute("create_elements", { elements: [
    { id: "a", type: "rectangle", x: 0, y: 0, width: 100, height: 80 },
    { id: "b", type: "rectangle", x: 200, y: 0, width: 100, height: 80 },
  ] });
  const cursor = new StateSubscription(await fullState(store));
  Reflect.set(store.document.elements[0]!, "vendor", { retained: true });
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
