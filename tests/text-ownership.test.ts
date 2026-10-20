import { expect, test } from "bun:test";
import { z } from "zod";
import { DocumentStore } from "../engine/document";

const human = { clientId: "human-window" }, agent = { clientId: "agent-connection" };
const sessionSchema = z.object({ sessionId: z.string(), elementId: z.string() });

test("foreign Finalize leaves the human draft and lease intact, while its owner commits one undo step", async () => {
  const store = new DocumentStore();
  const session = sessionSchema.parse(await store.execute("begin_text_edit", { x: 40, y: 80 }, human));
  await store.execute("update_text", { sessionId: session.sessionId, text: "Human draft" }, human);
  const document = structuredClone(store.document), ui = structuredClone(store.ui), revision = store.revision;
  await expect(store.execute("finalize", {}, agent)).rejects.toThrow("another connected client");
  expect(store.document).toEqual(document); expect(store.ui).toEqual(ui); expect(store.revision).toBe(revision);
  await store.execute("update_text", { sessionId: session.sessionId, text: "Human final characters" }, human);
  await store.execute("finalize", {}, human);
  expect(store.ui.textSessionId).toBeUndefined();
  expect(store.document.elements.find(element => element.id === session.elementId)).toMatchObject({ originalText: "Human final characters", isDeleted: false });
  await store.execute("undo", {}, human);
  expect(store.document.elements.filter(element => !element.isDeleted)).toEqual([]);
});

test("only an explicit takeover can finish another connection's text session", async () => {
  const store = new DocumentStore();
  const session = sessionSchema.parse(await store.execute("begin_text_edit", { x: 40, y: 80 }, human));
  await store.execute("update_text", { sessionId: session.sessionId, text: "Latest acknowledged human text" }, human);
  await expect(store.execute("finish_text_edit", { sessionId: session.sessionId }, agent)).rejects.toThrow("another connected client");
  expect(store.ui.textSessionId).toBe(session.sessionId);
  await store.execute("finish_text_edit", { sessionId: session.sessionId, takeover: true }, agent);
  expect(store.ui.textSessionId).toBeUndefined();
  await expect(store.execute("update_text", { sessionId: session.sessionId, text: "Late owner update" }, human)).rejects.toThrow("session has ended");
  expect(store.document.elements.find(element => element.id === session.elementId)).toMatchObject({ originalText: "Latest acknowledged human text", isDeleted: false });
  await store.execute("undo", {}, agent);
  expect(store.document.elements.filter(element => !element.isDeleted)).toEqual([]);
});
