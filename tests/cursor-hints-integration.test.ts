import { expect, jest, test } from "bun:test";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { renderToStaticMarkup } from "react-dom/server";
import { positionElementBesideCursor } from "@excalidraw/excalidraw/components/positionElementBesideCursor";
import { EngineClient } from "../agent/client";
import { CURSOR_HINT_DURATION, CURSOR_HINT_FADE_DURATION, CURSOR_HINT_GAP } from "../engine/cursor-hints";
import { DocumentStore } from "../engine/document";
import { semanticDocumentHash } from "../engine/history";
import { LibraryStore } from "../engine/library";
import { LocaleStore } from "../engine/locale";
import { PreferencesStore } from "../engine/preferences";
import { parseParams } from "../engine/protocol";
import { startServer } from "../engine/server";
import { type DocumentSnapshot, type StateSubscription } from "../engine/subscription";

const human = { clientId: "native" };
const hint = (store: DocumentStore) => store.ui.cursorHint ?? null;

test("source shortcut hint policy preserves unknown-pointer suppression, real layout, digit bypass and cycle order", async () => {
  const store = new DocumentStore();
  try {
    expect(Object.hasOwn(store.ui, "cursorHint")).toBe(true); expect(store.ui.cursorHint).toBeNull();
    const before = structuredClone({ document: store.document, ui: store.ui, revision: store.revision, dirty: store.dirty });
    await expect(store.execute("create_elements", { elements: [{ type: "text", text: "Rejected", x: 0, y: 0, fontFamily: 999 }] })).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    expect(Reflect.ownKeys(store.ui)).toEqual(Reflect.ownKeys(before.ui));
    expect({ document: store.document, ui: store.ui, revision: store.revision, dirty: store.dirty }).toStrictEqual(before);
    await store.execute("ui.key", { key: "a" }, human); expect(hint(store)).toBeNull();
    await store.execute("ui.pointer", { phase: "move", x: 200, y: 100 }, human);
    await store.execute("ui.key", { key: "l" }, human);
    const { LineIcon, elbowArrowIcon } = await import("@excalidraw/excalidraw/components/icons");
    expect(hint(store)?.svg).toBe(renderToStaticMarkup(LineIcon));
    expect(hint(store)?.position).toBeNull();
    await store.execute("set_viewport", { width: 640, height: 480 });
    expect(hint(store)?.position).toEqual(positionElementBesideCursor({ cursor: { x: 200, y: 100 }, container: { left: 0, top: 0, width: 640, height: 480 }, element: { width: 28, height: 28 }, gap: CURSOR_HINT_GAP }));
    const first = hint(store);
    await store.execute("ui.key", { key: "l" }, human); expect(hint(store)).toEqual(first);
    await store.execute("ui.cursor_hint", { phase: "down" }, human); expect(hint(store)).toBeNull();
    await store.execute("ui.key", { key: "6" }, human); expect(hint(store)?.svg).toBe(renderToStaticMarkup(LineIcon));
    const digit = hint(store);
    await store.execute("set_tool", { tool: "arrow" }, human); expect(hint(store)).toEqual(digit);
    await store.execute("ui.key", { key: "a" }, human);
    expect(store.ui.style.arrowType).toBe("elbow"); expect(hint(store)?.svg).toBe(renderToStaticMarkup(elbowArrowIcon));
    await store.execute("ui.cursor_hint", { phase: "move", x: 635, y: 475 }, human);
    expect(hint(store)?.position).toEqual({ left: 591, top: 431 });
    expect(store.document.elements).toEqual([]); expect(store.dirty).toBe(false);
  } finally { store.dispose(); }
  for (const input of [{ phase: "move", x: 1 }, { phase: "move", x: Infinity, y: 1 }, { phase: "up" }, { phase: "down", x: 1 }]) {
    expect(() => parseParams("ui.cursor_hint", input)).toThrow();
  }
});

test("hint moves, source fade/hide and disposal only invalidate UI and retain body caches, content and redo", async () => {
  const store = new DocumentStore();
  await store.execute("create_elements", { elements: [{ id: "ordinary", type: "rectangle", x: 10, y: 10, width: 80, height: 60 }] });
  await store.execute("update_elements", { updates: [{ id: "ordinary", fields: { x: 30 } }] }); await store.execute("undo");
  await store.execute("set_viewport", { width: 640, height: 480 });
  await store.execute("ui.pointer", { phase: "move", x: 200, y: 100 }, human);
  // Load the source module before replacing global timers.
  await store.execute("ui.key", { key: "a" }, human); await store.execute("ui.cursor_hint", { phase: "down" }, human);
  let notifications = 0;
  store.setCursorHintListener(() => { notifications++; });
  jest.useFakeTimers({ now: 100_000 });
  try {
    await store.execute("ui.key", { key: "6" }, human);
    const before = semanticDocumentHash(store.document), state = await store.snapshot(), layer = state.layers![0]!;
    for (let x = 210; x < 230; x++) await store.execute("ui.cursor_hint", { phase: "move", x, y: 100 }, human);
    expect((await store.snapshot()).layers![0]).toBe(layer);
    expect(semanticDocumentHash(store.document)).toBe(before); expect(store.dirty).toBe(state.dirty!);
    expect((await store.snapshot()).canRedo).toBe(true);
    jest.advanceTimersByTime(CURSOR_HINT_DURATION);
    expect(hint(store)?.fading).toBe(false);
    expect(store.flushCursorHint()).toBe(true); expect(hint(store)?.fading).toBe(true);
    expect((await store.snapshot()).layers![0]).toBe(layer);
    jest.advanceTimersByTime(CURSOR_HINT_FADE_DURATION);
    expect(store.flushCursorHint()).toBe(true); expect(hint(store)).toBeNull();
    expect(store.flushCursorHint()).toBe(false);
    await store.execute("redo"); expect(store.document.elements[0]!.x).toBe(30); expect(hint(store)).toBeNull();
    await store.execute("ui.key", { key: "6" }, human); expect(jest.getTimerCount()).toBe(2);
    store.dispose(); expect(hint(store)).toBeNull(); expect(jest.getTimerCount()).toBe(0);
    const ended = notifications; jest.advanceTimersByTime(10_000);
    expect(notifications).toBe(ended); expect(store.flushCursorHint()).toBe(false);
  } finally { store.dispose(); jest.useRealTimers(); }
});

test("real subscription broadcasts timer-only fade/hide without layer updates and server close disposes source timers", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-cursor-hints-"));
  const server = await startServer({ socket: join(directory, "engine.sock"), file: join(directory, "drawing.excalidraw"), autosave: false,
    library: new LibraryStore(join(directory, "library")), locale: new LocaleStore(join(directory, "locale")), preferences: new PreferencesStore(join(directory, "preferences")) });
  const client = await EngineClient.connect({ socket: server.socketPath, start: false }), native = createConnection(server.socketPath);
  const lines = createInterface({ input: native })[Symbol.asyncIterator]();
  type Message = { result?: DocumentSnapshot; event?: string; patch?: ReturnType<StateSubscription["encode"]>["patch"] };
  async function next() {
    const line = await lines.next();
    if (line.done) throw new Error("Cursor hint subscription ended unexpectedly");
    return JSON.parse(line.value) as Message;
  }
  try {
    await once(native, "connect");
    await client.call("create_elements", { elements: [{ id: "ordinary", type: "rectangle", x: 10, y: 10, width: 80, height: 60 }] });
    await client.call("set_viewport", { width: 640, height: 480 });
    await client.call("ui.pointer", { phase: "move", x: 100, y: 100 });
    native.write(`${JSON.stringify({ id: 1, method: "subscribe", params: { incremental: true } })}\n`);
    await next();
    await client.call("ui.key", { key: "6" });
    const shown = (await next()).patch!;
    expect(shown.ui.cursorHint).toMatchObject({ fading: false, position: { left: 116, top: 116 } });
    const fading = (await next()).patch!, hidden = (await next()).patch!;
    expect(fading.ui.cursorHint).toMatchObject({ fading: true }); expect(hidden.ui.cursorHint).toBeNull();
    for (const patch of [shown, fading, hidden]) {
      expect(patch.layers.upsert).toEqual([]); expect(patch.layers.removed).toEqual([]);
      expect(patch.document.elements.upsert).toEqual([]);
    }
    await client.call("ui.key", { key: "6" }); await next();
    await server.close(); expect(hint(server.store)).toBeNull();
  } finally { native.destroy(); client.close(); await server.close(); await rm(directory, { recursive: true, force: true }); }
}, 10_000);
