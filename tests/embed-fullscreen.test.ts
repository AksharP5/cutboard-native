import { expect, test } from "bun:test";
import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { semanticDocumentHash } from "../engine/history";

const fixture = () => new DocumentStore(parseDocument({ type: "excalidraw", version: 2, elements: [
  { id: "ready", type: "iframe", x: 10, y: 10, width: 200, height: 150,
    customData: { generationData: { status: "done", html: "<html><body>Ready</body></html>" } } },
  { id: "pending", type: "iframe", x: 250, y: 10, width: 200, height: 150,
    customData: { generationData: { status: "pending" } } },
  { id: "shape", type: "rectangle", x: 500, y: 500, width: 100, height: 80 },
] }));

test("native fullscreen activates and selects its source-ready target while returning only a local browser effect", async () => {
  const store = fixture(), before = semanticDocumentHash(store.document), revision = store.revision;
  expect(await store.execute("ui.embed_fullscreen", { id: "ready" })).toEqual({
    browserFullscreen: { id: "ready", enabled: true }, revision: revision + 1,
  });
  expect(store.ui.activeEmbedId).toBe("ready");
  expect(store.ui.selectedIds).toEqual(["ready"]);
  expect(await store.execute("ui.embed_fullscreen", { id: "ready" })).toEqual({
    browserFullscreen: { id: "ready", enabled: true }, revision: revision + 1,
  });
  expect(semanticDocumentHash(store.document)).toBe(before);
  expect(store.dirty).toBe(false);
  expect(await store.execute("undo")).toMatchObject({ changed: false });
  await expect(store.execute("ui.embed_fullscreen", { id: "pending" })).rejects.toMatchObject({ code: "EMBED_UNAVAILABLE" });
  expect(store.ui.activeEmbedId).toBe("ready");
});

test("native fullscreen cannot finalize a canvas gesture or active text edit as a side effect", async () => {
  const store = fixture(), owner = { clientId: "native" };
  await store.execute("select", { ids: ["shape"] }, owner);
  await store.execute("ui.pointer", { phase: "down", x: 550, y: 540 }, owner);
  await store.execute("ui.pointer", { phase: "move", x: 570, y: 560 }, owner);
  const before = structuredClone(store.document), revision = store.revision;
  await expect(store.execute("ui.embed_fullscreen", { id: "ready" }, owner)).rejects.toMatchObject({ code: "BUSY" });
  expect(store.document).toEqual(before);
  expect(store.revision).toBe(revision);
  await store.execute("cancel_gesture", {}, owner);
  expect(store.document.elements.find(element => element.id === "shape")).toMatchObject({ x: 500, y: 500 });
  expect(await store.execute("undo")).toMatchObject({ changed: false });
  const { sessionId } = await store.execute("begin_text_edit", { x: 900, y: 600 }, owner) as { sessionId: string };
  await store.execute("update_text", { sessionId, text: "Uncommitted text" }, owner);
  const draft = structuredClone(store.document), textRevision = store.revision;
  await expect(store.execute("ui.embed_fullscreen", { id: "ready" }, owner)).rejects.toMatchObject({ code: "BUSY" });
  expect(store.document).toEqual(draft);
  expect(store.revision).toBe(textRevision);
  expect(store.ui.textSessionId).toBe(sessionId);
  await store.execute("finish_text_edit", { sessionId, cancel: true }, owner);
  expect(await store.execute("undo")).toMatchObject({ changed: false });
});
