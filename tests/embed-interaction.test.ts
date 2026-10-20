import { expect, test } from "bun:test";
import { loadImage } from "@napi-rs/canvas";
import { DRAGGING_THRESHOLD } from "@excalidraw/common";
import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { semanticDocumentHash } from "../engine/history";
import { renderLayers, type RenderLayer } from "../engine/render";
import { createNativeCanvas } from "../engine/upstream";

const human = { clientId: "native" }, agent = { clientId: "agent" };
const embed = (id = "video", patch = {}) => ({ id, type: "embeddable", x: 20, y: 30, width: 300, height: 180, link: "https://youtu.be/dQw4w9WgXcQ", ...patch });
const makeStore = (elements: unknown[] = [embed()]) => new DocumentStore(parseDocument({ type: "excalidraw", version: 2, elements }));
const pointer = (store: DocumentStore, phase: "down" | "move" | "up", x = 170, y = 120, patch = {}, owner = human) => store.execute("ui.pointer", { phase, x, y, ...patch }, owner);

async function activatePending(store: DocumentStore) {
  const pending = store.ui.pendingEmbedActivation!;
  await Bun.sleep(Math.max(0, pending.readyAt - Date.now()) + 2);
  return store.execute("set_active_embed", { id: pending.id, activationToken: pending.token }, human);
}

async function pixel(layer: RenderLayer, x: number, y: number) {
  const canvas = createNativeCanvas(1, 1), context = canvas.getContext("2d");
  context.drawImage(await loadImage(Buffer.from(layer.svg)), layer.x - x, layer.y - y);
  return [...context.getImageData(0, 0, 1, 1).data];
}

test("center activation is delayed, never replays its click, and leaves canonical content and history alone", async () => {
  const store = makeStore(), before = semanticDocumentHash(store.document);
  await pointer(store, "down", 170, 120, { timeStamp: 1000 });
  const released = await pointer(store, "up", 170, 120, { timeStamp: 1300 });
  expect(released).toMatchObject({ embedId: "video", embedActivationDelay: 100 });
  expect(released).not.toHaveProperty("browserPointer");
  expect(store.ui.activeEmbedId).toBeNull(); expect(store.ui.selectedIds).toEqual([]);
  const pending = store.ui.pendingEmbedActivation!;
  expect(pending.token).toBeString();
  expect(await store.execute("set_active_embed", { id: pending.id, activationToken: pending.token })).toMatchObject({ activated: false });
  expect(await activatePending(store)).toMatchObject({ activated: true, activeEmbedId: "video" });
  expect(store.ui.selectedIds).toEqual(["video"]); expect(store.ui.pendingEmbedActivation).toBeNull();
  expect((await store.execute("get_embeds") as { embeds: unknown[] }).embeds).toHaveLength(1);
  expect((await store.snapshot()).ui?.embeds[0]?.id).toBe("video");
  expect(semanticDocumentHash(store.document)).toBe(before); expect(store.dirty).toBe(false);
  expect(await store.execute("undo")).toMatchObject({ changed: false });
});

test("active browser pointer capture and keys bypass canvas gestures, retain ownership, and use viewport coordinates", async () => {
  const store = makeStore(), before = semanticDocumentHash(store.document);
  await store.execute("set_viewport", { zoom: 2, scrollX: 10, scrollY: -5 });
  await store.execute("set_active_embed", { id: "video" });
  expect(await pointer(store, "down", 170, 120, { button: 0, ctrl: true })).toMatchObject({ embedId: "video", browserPointer: { phase: "down", x: 360, y: 230, button: "left", shift: false, ctrl: true, alt: false } });
  await expect(pointer(store, "move", 500, 500, {}, agent)).rejects.toMatchObject({ code: "BUSY" });
  expect(await pointer(store, "move", -100, -100)).toMatchObject({ browserPointer: { phase: "move", x: -180, y: -210 } });
  expect(await pointer(store, "up", -100, -100)).toMatchObject({ browserPointer: { phase: "up" } });
  expect(await store.execute("ui.key", { key: "Delete" }, agent)).toMatchObject({ embedId: "video", browserKey: { phase: "down", key: "Delete" } });
  expect(await store.execute("ui.key", { phase: "up", key: "a", text: "a", ctrl: true })).toMatchObject({ browserKey: { phase: "up", key: "a", text: "a", ctrl: true } });
  expect(semanticDocumentHash(store.document)).toBe(before); expect(store.dirty).toBe(false);
  await pointer(store, "down"); expect(await store.releaseClient("native")).toBe(true);
  expect(store.ui.activeEmbedId).toBeNull();
  expect(await pointer(store, "up", 500, 500, {}, agent)).not.toHaveProperty("browserPointer");
});

test("source quick-click gates reject long, dragged, modified, edge and nonprimary clicks; view and laser permit edges", async () => {
  for (const fixture of [
    { x: 170, duration: 301, dx: 0, patch: {} },
    { x: 170, duration: 100, dx: DRAGGING_THRESHOLD + 1, patch: {} },
    { x: 170, duration: 100, dx: 0, patch: { shift: true } },
    { x: 170, duration: 100, dx: 0, patch: { ctrl: true } },
    { x: 40, duration: 100, dx: 0, patch: {} },
    { x: 170, duration: 100, dx: 0, patch: { button: 2 } },
  ]) {
    const store = makeStore();
    await pointer(store, "down", fixture.x, 120, { timeStamp: 1000, ...fixture.patch });
    await pointer(store, "up", fixture.x + fixture.dx, 120, { timeStamp: 1000 + fixture.duration, ...fixture.patch });
    expect(store.ui.activeEmbedId).toBeNull(); expect(store.ui.pendingEmbedActivation).toBeNull();
  }
  for (const mode of ["view", "laser", "lasso"]) {
    const store = makeStore();
    if (mode === "view") await store.execute("set_interface", { viewMode: true });
    else await store.execute("set_tool", { tool: mode });
    const x = mode === "lasso" ? 170 : 40;
    await pointer(store, "down", x, 120, { timeStamp: 1000 });
    await pointer(store, "up", x, 120, { timeStamp: 1100 });
    expect(store.ui.pendingEmbedActivation?.id).toBe("video"); expect(store.dirty).toBe(false);
  }
});

test("doubleclick activates immediately; outside presses, tool changes and invalidating edits cancel activation", async () => {
  const store = makeStore();
  expect(await pointer(store, "down", 40, 60, { clickCount: 2 })).toMatchObject({ activated: true, embedActivationDelay: 0 });
  expect(store.ui.activeEmbedId).toBe("video");
  await pointer(store, "down", 600, 600); expect(store.ui.activeEmbedId).toBeNull(); await pointer(store, "up", 600, 600);
  await pointer(store, "down"); await pointer(store, "up"); const token = store.ui.pendingEmbedActivation!.token;
  await store.execute("set_tool", { tool: "selection" });
  expect(await store.execute("set_active_embed", { id: "video", activationToken: token })).toMatchObject({ activated: false, stale: true });
  expect(store.ui.activeEmbedId).toBeNull();
  await store.execute("set_active_embed", { id: "video" });
  await store.execute("lock", { ids: ["video"] }); expect(store.ui.activeEmbedId).toBeNull();
  await expect(store.execute("set_active_embed", { id: "video" })).rejects.toMatchObject({ code: "EMBED_UNAVAILABLE" });
  await store.execute("unlock", { ids: ["video"] }); await store.execute("set_active_embed", { id: "video" });
  await store.execute("delete_elements", { ids: ["video"] }); expect(store.ui.activeEmbedId).toBeNull();
  await store.execute("undo"); expect(store.ui.activeEmbedId).toBeNull();
});

test("stale activation acknowledgements do not finalize a new canvas gesture or revive changed content", async () => {
  const store = makeStore();
  await pointer(store, "down"); await pointer(store, "up");
  const token = store.ui.pendingEmbedActivation!.token;
  await store.execute("update_elements", { updates: [{ id: "video", fields: { x: 25 } }] });
  expect(store.ui.pendingEmbedActivation).toBeNull();
  await store.execute("set_tool", { tool: "rectangle" });
  await pointer(store, "down", 500, 400); await pointer(store, "move", 540, 440);
  expect(await store.execute("set_active_embed", { id: "video", activationToken: token })).toMatchObject({ stale: true });
  await pointer(store, "move", 580, 460); await pointer(store, "up", 580, 460);
  expect(store.document.elements.find(element => element.type === "rectangle")).toMatchObject({ width: 80, height: 60 });
  await store.execute("undo"); expect(store.document.elements.filter(element => !element.isDeleted).map(element => element.id)).toEqual(["video"]);
  expect(store.document.elements[0]!.x).toBe(25);
});

test("pending, failed, unapproved, deleted and locked content cannot activate while complete generated HTML can", async () => {
  for (const element of [
    embed("unapproved", { link: "https://unapproved.example/page" }), embed("locked", { locked: true }), embed("deleted", { isDeleted: true }),
    { ...embed("pending"), type: "iframe", customData: { generationData: { status: "pending" } } },
    { ...embed("failed"), type: "iframe", customData: { generationData: { status: "error", message: "failed" } } },
  ]) {
    const store = makeStore([element]), before = semanticDocumentHash(store.document);
    await expect(store.execute("set_active_embed", { id: element.id })).rejects.toMatchObject({ code: "EMBED_UNAVAILABLE" });
    if (!("locked" in element && element.locked) && !("isDeleted" in element && element.isDeleted)) await pointer(store, "down", 170, 120, { clickCount: 2 });
    expect(semanticDocumentHash(store.document)).toBe(before); expect(store.dirty).toBe(false);
    expect((await store.execute("get_embeds") as { embeds: { locked: boolean }[] }).embeds.every(plan => plan.locked)).toBe(true);
  }
  const generated = makeStore([{ ...embed("html"), type: "iframe", customData: { generationData: { status: "done", html: "<input aria-label='Name'>" } } }]);
  await generated.execute("set_active_embed", { id: "html" });
  expect(generated.ui.activeEmbedId).toBe("html"); expect(generated.dirty).toBe(false);
});

test("live approved source bodies omit export placeholders while unavailable embeds retain them", async () => {
  const approved = makeStore([embed("video", { strokeColor: "transparent" })]), invalid = makeStore([embed("invalid", { strokeColor: "transparent", link: "https://unapproved.example/page" })]);
  const live = (await renderLayers(approved.document.elements, {}, {}))[0]!;
  const placeholder = (await renderLayers(invalid.document.elements, {}, {}))[0]!;
  expect((await pixel(live, 170, 120))[3]).toBe(0);
  expect((await pixel(placeholder, 170, 120))[3]).toBe(255);
  const exported = await approved.execute("export_file", { format: "svg" }) as { data: string };
  expect(await pixel({ ...live, svg: exported.data, x: 0, y: 0 }, 20, 20)).toEqual([211, 211, 211, 255]);
  expect(approved.document.elements[0]!.link).toBe("https://youtu.be/dQw4w9WgXcQ");
});

test("embed doubleclick follows source tool gates and enters a selected group before activation", async () => {
  for (const tool of ["rectangle", "text", "arrow"]) {
    const store = makeStore();
    await store.execute("set_tool", { tool });
    const result = await pointer(store, "down", 40, 60, { clickCount: 2 });
    expect(result).not.toHaveProperty("activated");
    expect(store.ui.activeEmbedId).toBeNull();
    if (tool !== "text") expect(store.ui.tool).toBe(tool);
  }
  const group = makeStore([embed("video", { groupIds: ["group"] }), { id: "mate", type: "rectangle", x: 400, y: 30, width: 80, height: 60, groupIds: ["group"] }]);
  await group.execute("select", { ids: ["video", "mate"] });
  expect(await pointer(group, "down", 40, 60, { clickCount: 2 })).toMatchObject({ editingGroupId: "group" });
  expect(group.ui.activeEmbedId).toBeNull();
  expect(group.document.elements).toHaveLength(2);
  const view = makeStore();
  await view.execute("set_interface", { viewMode: true });
  expect(await pointer(view, "down", 40, 60, { clickCount: 2 })).not.toHaveProperty("activated");
  expect(view.ui.activeEmbedId).toBeNull();
});
