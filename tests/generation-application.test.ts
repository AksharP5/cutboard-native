import { expect, test } from "bun:test";
import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { semanticDocumentHash } from "../engine/history";
import type { GenerationContext } from "../engine/generation";
import type { EmbedPlan } from "../engine/embed-layout";

const owner = { clientId: "provider" };
const fixture = () => new DocumentStore(parseDocument({ type: "excalidraw", version: 2, elements: [
  { id: "frame", type: "magicframe", x: 20, y: 30, width: 200, height: 150 },
  { id: "shape", type: "rectangle", x: 40, y: 50, width: 80, height: 40, frameId: "frame" },
] }));
const begin = (store: DocumentStore) => store.execute("generation_begin", { frameId: "frame" }, owner) as Promise<GenerationContext>;
const embeds = async (store: DocumentStore) => (await store.execute("get_embeds") as { embeds: EmbedPlan[] }).embeds;

test("generation streams remain transient, complete into the latest iframe, and join its creation undo across independent edits", async () => {
  const store = fixture(), context = await begin(store), id = context.iframe.id;
  expect(context.children.map(element => element.id)).toEqual(["shape"]);
  expect(context.iframe).toMatchObject({ x: 250, y: 30, width: 200, height: 150 });
  expect((await embeds(store))[0]).toMatchObject({ interactive: false, pendingOverlay: true });
  const initial = semanticDocumentHash(store.document), initialVersion = store.document.elements.find(element => element.id === id)!.version;
  const initialRevision = store.revision;
  const html = "<!doctype html><html><body>Stream";
  expect(await store.execute("generation_partial", { jobId: context.jobId, html }, owner)).toMatchObject({ changed: true });
  expect(store.revision).toBe(initialRevision + 1);
  expect(semanticDocumentHash(store.document)).toBe(initial);
  expect(store.document.elements.find(element => element.id === id)!.version).toBe(initialVersion);
  expect((await embeds(store))[0]!.resolution.generationStream).toEqual({ sequence: 1, html });
  await store.execute("create_elements", { elements: [{ id: "independent", type: "ellipse", x: 600, y: 50, width: 40, height: 40 }] });
  await store.execute("update_elements", { updates: [{ id, fields: { x: 300, customData: { foreign: "preserved" } } }] });
  expect(await store.execute("generation_finish", { jobId: context.jobId, result: { status: "done", html: "Preamble <!DOCTYPE html><html><body>Done</body></html> tail" } }, owner))
    .toMatchObject({ iframeId: id, data: { status: "done", html: "<!DOCTYPE html><html><body>Done</body></html>" } });
  const result = store.document.elements.find(element => element.id === id)!;
  expect(result).toMatchObject({ x: 300, customData: { foreign: "preserved", generationData: { status: "done" } } });
  expect((await embeds(store))[0]).toMatchObject({ interactive: true, pendingOverlay: false });
  expect((await embeds(store))[0]!.resolution.generationStream).toBeUndefined();
  await store.execute("undo");
  expect(store.document.elements.find(element => element.id === id)).toMatchObject({ x: 250, customData: { generationData: { status: "done" } } });
  await store.execute("undo");
  expect(store.document.elements.find(element => element.id === "independent")?.isDeleted).toBe(true);
  expect(store.document.elements.find(element => element.id === id)?.customData?.generationData).toMatchObject({ status: "done" });
  await store.execute("undo");
  expect(store.document.elements.find(element => element.id === id)?.isDeleted).toBe(true);
  await store.execute("redo");
  expect(store.document.elements.find(element => element.id === id)).toMatchObject({ isDeleted: false, customData: { generationData: { status: "done" } } });
});

test("disconnect cancellation and explicit ownership transfer never revive an undone output", async () => {
  const store = fixture(), first = await begin(store), second = await begin(store);
  await store.execute("generation_claim", { jobId: second.jobId }, { clientId: "replacement" });
  expect(await store.releaseClient(owner.clientId)).toBe(true);
  expect(store.document.elements.find(element => element.id === first.iframe.id)?.customData?.generationData).toEqual({ status: "error", code: "ERR_GENERATION_INTERRUPTED" });
  expect(await store.execute("get_generations", {}, { clientId: "replacement" })).toMatchObject({ jobs: [{ jobId: second.jobId, owned: true }] });
  await store.execute("undo");
  await expect(store.execute("generation_finish", { jobId: second.jobId, result: { status: "done", html: "Late" } }, { clientId: "replacement" }))
    .rejects.toMatchObject({ code: "GENERATION_STALE" });
  expect(store.document.elements.find(element => element.id === second.iframe.id)?.isDeleted).toBe(true);
  await store.execute("redo");
  expect(await store.execute("get_generations")).toMatchObject({ jobs: [] });
});

test("terminal generation rebases committed content without consuming or cancelling a concurrent human drag", async () => {
  for (const target of ["independent", "output"] as const) for (const cancel of [false, true]) {
    const store = fixture(), context = await begin(store), id = context.iframe.id;
    await store.execute("create_elements", { elements: [{ id: "independent", type: "rectangle", x: 600, y: 300, width: 120, height: 80 }] });
    const human = { clientId: "human" }, targetId = target === "output" ? id : target;
    const element = () => store.document.elements.find(element => element.id === targetId)!;
    const originalX = element().x, originalY = element().y;
    await store.execute("select", { ids: [targetId] }, human);
    await store.execute("ui.pointer", { phase: "down", x: originalX + 50, y: originalY + 40 }, human);
    await store.execute("ui.pointer", { phase: "move", x: originalX + 100, y: originalY + 90 }, human);
    expect(element().x).toBe(originalX + 50);
    await store.execute("generation_finish", { jobId: context.jobId, result: { status: "done", html: "<html>During drag</html>" } }, owner);
    if (cancel) await store.execute("cancel_gesture", {}, human);
    else {
      await store.execute("ui.pointer", { phase: "up", x: originalX + 100, y: originalY + 90 }, human);
      expect(element().x).toBe(originalX + 50);
      await store.execute("undo");
    }
    expect(element().x).toBe(originalX);
    expect(store.document.elements.find(element => element.id === id)?.customData?.generationData).toEqual({ status: "done", html: "<html>During drag</html>" });
  }
});

test("terminal generation survives text cancel and keeps a disconnected human's text undo independent", async () => {
  for (const finish of ["cancel", "disconnect"] as const) {
    const store = fixture(), context = await begin(store), human = { clientId: "human" };
    await store.execute("create_elements", { elements: [{ id: "text", type: "text", x: 600, y: 300, text: "Original" }] });
    const session = await store.execute("begin_text_edit", { id: "text" }, human) as { sessionId: string };
    await store.execute("update_text", { sessionId: session.sessionId, text: "Human draft" }, human);
    // Provider EOF cancels its output while the other client's text draft stays active.
    await store.releaseClient(owner.clientId);
    expect(store.ui.editingTextId).toBe("text");
    if (finish === "cancel") await store.execute("finish_text_edit", { sessionId: session.sessionId, cancel: true }, human);
    else { await store.releaseClient(human.clientId); await store.execute("undo"); }
    expect(store.document.elements.find(element => element.id === "text")).toMatchObject({ text: "Original" });
    expect(store.document.elements.find(element => element.id === context.iframe.id)?.customData?.generationData).toEqual({ status: "error", code: "ERR_GENERATION_INTERRUPTED" });
  }
});

test("text width gestures retain terminal generation content when their cached scene is installed again", async () => {
  const store = fixture(), context = await begin(store), human = { clientId: "human" };
  await store.execute("set_tool", { tool: "text" }, human);
  await store.execute("ui.pointer", { phase: "down", x: 700, y: 300 }, human);
  await store.execute("ui.pointer", { phase: "move", x: 850, y: 300 }, human);
  await store.execute("generation_finish", { jobId: context.jobId, result: { status: "done", html: "<html>During width gesture</html>" } }, owner);
  await store.execute("ui.pointer", { phase: "move", x: 900, y: 300 }, human);
  await store.execute("ui.pointer", { phase: "up", x: 900, y: 300 }, human);
  expect(store.document.elements.find(element => element.id === context.iframe.id)?.customData?.generationData).toEqual({ status: "done", html: "<html>During width gesture</html>" });
  await store.releaseClient(human.clientId);
});

test("exhausted cancellation still releases a disconnected owner's text lease and publishes a runtime failure", async () => {
  const store = fixture(), context = await begin(store);
  await store.execute("create_elements", { elements: [{ id: "text", type: "text", x: 20, y: 300, text: "Before" }] });
  const total = () => store.document.elements.reduce((sum, element) => sum + element.version, 0);
  await store.execute("create_elements", { elements: [{ id: "filler", type: "ellipse", x: 700, y: 700, width: 30, height: 30, version: Number.MAX_SAFE_INTEGER - total() - 8 }] });
  const session = await store.execute("begin_text_edit", { id: "text" }, owner) as { sessionId: string };
  for (let i = 0; total() < Number.MAX_SAFE_INTEGER; i++) await store.execute("update_text", { sessionId: session.sessionId, text: `Draft ${i}` }, owner);
  const revision = store.revision;
  await expect(store.releaseClient(owner.clientId)).rejects.toMatchObject({ code: "VERSION_EXHAUSTED" });
  expect(store.revision).toBeGreaterThan(revision);
  expect(store.ui.textSessionId).toBeUndefined();
  expect(await store.execute("get_generations")).toMatchObject({ jobs: [] });
  expect((await embeds(store)).find(plan => plan.id === context.iframe.id)).toMatchObject({ interactive: true, pendingOverlay: false });
  expect(store.document.elements.find(element => element.id === context.iframe.id)?.customData?.generationData).toBeUndefined();
  expect(await store.execute("begin_text_edit", { id: "text" }, { clientId: "replacement" })).toHaveProperty("sessionId");
});
