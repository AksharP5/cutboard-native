import { expect, test } from "bun:test";
import { DocumentStore } from "../engine/document";
import { layoutEmbeds, type EmbedPlan } from "../engine/embed-layout";
import { prepareGenerationDisplay } from "../engine/embed-generation";
import { resolveEmbed } from "../engine/embeds";
import { parseDocument, serializeDocument } from "../engine/files";
import { getDefaultAppState } from "../engine/upstream";

const iframe = (id: string, generationData?: unknown, x = 20) => ({
  id, type: "iframe", x, y: 30, width: 300, height: 180, customData: { generationData, foreign: { retained: true } },
});
const storeFor = (elements: unknown[]) => new DocumentStore(parseDocument({ type: "excalidraw", version: 2, elements }));
const pointer = (store: DocumentStore, phase: "down" | "up", patch = {}) => store.execute("ui.pointer", { phase, x: 170, y: 120, ...patch });

test("async state and embed queries display exact source generation pages without changing synchronous consumers or canonical history", async () => {
  const store = storeFor([
    iframe("pending", { status: "pending" }),
    iframe("error", { status: "error", code: "ERR_PROVIDER", message: "Local provider unavailable" }, 400),
    iframe("missing", undefined, 800),
    iframe("done", { status: "done", html: "<p>Saved content</p>" }, 1200),
  ]);
  const before = serializeDocument(store.document.elements, store.document.appState, store.document.files);
  const queried = await store.execute("get_embeds") as { embeds: EmbedPlan[] };
  const snapshot = await store.snapshot();
  expect(queried.embeds.map(plan => plan.id)).toEqual(["pending", "error", "missing", "done"]);
  expect(snapshot.ui?.embeds).toEqual(queried.embeds);
  for (const [index, element] of store.document.elements.entries()) {
    const source = await prepareGenerationDisplay(element, "light");
    expect(queried.embeds[index]!.resolution).toEqual(source!.resolution);
    expect(queried.embeds[index]!.interactive).toBe(source!.interactive);
    expect(queried.embeds[index]!.pendingOverlay).toBe(source!.pendingOverlay);
    expect(queried.embeds[index]!.pendingText).toBe(source!.pendingText);
  }
  expect(queried.embeds[0]).toMatchObject({ interactive: false, pendingOverlay: true, pendingText: "Generating…" });
  expect(queried.embeds.slice(1).every(plan => plan.interactive)).toBe(true);
  const sync = layoutEmbeds(store.document.elements, { ...getDefaultAppState(), width: 1280, height: 800, offsetLeft: 0, offsetTop: 0 });
  expect(sync.map(plan => plan.id)).toEqual(["done"]);
  expect(resolveEmbed(store.document.elements[0]!, "light").status).toBe("pending");
  expect(resolveEmbed(store.document.elements[1]!, "light").status).toBe("unavailable");
  expect(serializeDocument(store.document.elements, store.document.appState, store.document.files)).toBe(before);
  expect(store.dirty).toBe(false);
  expect(await store.execute("undo")).toMatchObject({ changed: false });
  const first = queried.embeds[0]!;
  if (first.resolution.content.type !== "document") throw new Error("Expected generated source document");
  first.resolution.content.html = "Consumer changed its own snapshot";
  first.resolution.attributes.sandbox = "";
  const next = await store.execute("get_embeds") as { embeds: EmbedPlan[] };
  expect(next.embeds[0]!.resolution).toEqual((await prepareGenerationDisplay(store.document.elements[0]!, "light"))!.resolution);
});

test("direct and pointer activation use source terminal-page interaction before any snapshot while pending never activates", async () => {
  for (const generationData of [undefined, { status: "error", message: "Failed without a legacy error code" }]) {
    const store = storeFor([iframe("status", generationData)]);
    expect(await store.execute("set_active_embed", { id: "status" })).toMatchObject({ activated: true });
    expect(await pointer(store, "down")).toMatchObject({ embedId: "status", browserPointer: { phase: "down" } });
    await pointer(store, "up");
    await store.execute("set_active_embed", { id: null });
    expect(await pointer(store, "down", { clickCount: 2 })).toMatchObject({ activated: true, embedId: "status" });
    await store.execute("set_active_embed", { id: null });
    await pointer(store, "down", { timeStamp: 1000 });
    const up = await pointer(store, "up", { timeStamp: 1100 });
    expect(up).toMatchObject({ embedId: "status", embedActivationDelay: 100 });
    expect(up).not.toHaveProperty("browserPointer");
    const pending = store.ui.pendingEmbedActivation!;
    await Bun.sleep(Math.max(0, pending.readyAt - Date.now()) + 2);
    expect(await store.execute("set_active_embed", { id: "status", activationToken: pending.token })).toMatchObject({ activated: true });
    expect(store.dirty).toBe(false);
    expect(await store.execute("undo")).toMatchObject({ changed: false });
  }
  const pending = storeFor([iframe("pending", { status: "pending" })]);
  await expect(pending.execute("set_active_embed", { id: "pending" })).rejects.toMatchObject({ code: "EMBED_UNAVAILABLE" });
  expect(await pointer(pending, "down", { clickCount: 2 })).not.toHaveProperty("activated");
  await pointer(pending, "up");
  expect(pending.ui.activeEmbedId).toBeNull();
  expect(pending.ui.pendingEmbedActivation).toBeNull();
});

test("content changes invalidate active browser policy and cached source page without requiring a prior display refresh", async () => {
  const store = storeFor([iframe("html", { status: "done", html: "<p>Completed</p>" })]);
  await store.execute("set_active_embed", { id: "html" });
  await pointer(store, "down");
  await store.execute("update_elements", { updates: [{ id: "html", fields: { customData: { generationData: { status: "pending" } } } }] });
  expect(store.ui.activeEmbedId).toBeNull();
  expect(await pointer(store, "up")).not.toHaveProperty("browserPointer");
  const loading = await store.execute("get_embeds") as { embeds: EmbedPlan[] };
  expect(loading.embeds[0]).toMatchObject({ pendingOverlay: true, interactive: false });
  await store.execute("undo");
  expect(store.ui.activeEmbedId).toBeNull();
  expect((await store.execute("get_embeds") as { embeds: EmbedPlan[] }).embeds[0]).toMatchObject({ pendingOverlay: false, interactive: true });
  expect(store.dirty).toBe(false);
  await store.execute("set_active_embed", { id: "html" });
  await store.execute("redo");
  expect(store.ui.activeEmbedId).toBeNull();
  await expect(store.execute("set_active_embed", { id: "html" })).rejects.toMatchObject({ code: "EMBED_UNAVAILABLE" });
});
