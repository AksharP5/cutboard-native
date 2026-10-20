import { expect, test } from "bun:test";
import { DocumentStore } from "../engine/document";

async function hoverStore() {
  const store = new DocumentStore();
  await store.execute("create_elements", { elements: [
    { id: "first", type: "diamond", x: 100, y: 100, width: 160, height: 100 },
    { id: "second", type: "diamond", x: 600, y: 100, width: 160, height: 100 },
  ] });
  await store.execute("set_tool", { tool: "text" });
  await store.execute("ui.pointer", { phase: "move", x: 180, y: 150 });
  expect(store.ui.textToolHover).toEqual({ type: "container", elementId: "first" });
  return store;
}

test("text hover follows the element under a stationary viewport pointer after pan and zoom", async () => {
  const store = await hoverStore();
  // AppTextTool.refresh re-derives the scene point from the last viewport pointer.
  await store.execute("set_viewport", { scrollX: -500 });
  expect(store.ui.textToolHover).toEqual({ type: "container", elementId: "second" });
  await store.execute("set_viewport", { zoom: 2 });
  expect(store.ui.textToolHover).toBeNull();
  const snapshot = await store.snapshot();
  if (!snapshot.ui) throw new Error("Expected full snapshot");
  expect(snapshot.ui.textFeedbackLayer).toBeNull();
});

test("Escape leaves the text tool without retaining its hover outline", async () => {
  const store = await hoverStore();
  await store.execute("ui.key", { key: "Escape" });
  expect(store.ui.tool).toBe("selection");
  expect(store.ui.textToolHover).toBeNull();
  const snapshot = await store.snapshot();
  if (!snapshot.ui) throw new Error("Expected full snapshot");
  expect(snapshot.ui.textFeedbackLayer).toBeNull();
});

test("modifier releases and scene edits refresh text hover without another pointer move", async () => {
  const store = await hoverStore();
  await store.execute("ui.key", { key: "Control", ctrl: true });
  expect(store.ui.textToolHover).toBeNull();
  await store.execute("ui.key", { phase: "up", key: "Control", ctrl: false });
  expect(store.ui.textToolHover).toEqual({ type: "container", elementId: "first" });
  await store.execute("update_elements", { updates: [{ id: "first", fields: { x: 300 } }] });
  expect(store.ui.textToolHover).toBeNull();
  await store.execute("undo");
  expect(store.ui.textToolHover).toEqual({ type: "container", elementId: "first" });
});

test("an outside click submits locked text without creating another empty text edit", async () => {
  const store = new DocumentStore(), owner = { clientId: "human" };
  await store.execute("set_tool", { tool: "text", locked: true }, owner);
  await store.execute("ui.pointer", { phase: "down", x: 100, y: 100 }, owner);
  const start = await store.execute("ui.pointer", { phase: "up", x: 100, y: 100 }, owner);
  if (!start || typeof start !== "object" || !("sessionId" in start) || typeof start.sessionId !== "string") throw new Error("Missing text edit handoff");
  await store.execute("update_text", { sessionId: start.sessionId, text: "Draft" }, owner);
  await store.execute("ui.pointer", { phase: "down", x: 500, y: 500 }, owner);
  const released = await store.execute("ui.pointer", { phase: "up", x: 500, y: 500 }, owner);
  expect(released).not.toHaveProperty("sessionId");
  expect(store.ui.textSessionId).toBeUndefined();
  expect(store.ui.tool).toBe("text");
  expect(store.ui.toolLocked).toBe(true);
  expect(store.document.elements.filter(element => !element.isDeleted).map(element => element.type === "text" ? element.originalText : element.type)).toEqual(["Draft"]);
  await store.execute("undo", {}, owner);
  expect(store.document.elements.filter(element => !element.isDeleted)).toEqual([]);
});
