import { describe, expect, test } from "bun:test";
import { performAction } from "../engine/actions";
import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { isTextFormattingAction, parseTextFormattingAction, textFormattingState, textStyleActions } from "../engine/text-format";
import { convertToExcalidrawElements, getDefaultAppState, isTextElement, type AppState } from "../engine/upstream";

const owner = { clientId: "native-owner" }, foreign = { clientId: "other-agent" };
type TextSession = { sessionId: string; elementId: string };

async function editingLabel() {
  const store = new DocumentStore();
  await store.execute("create_elements", { elements: [
    { id: "box", type: "rectangle", x: 0, y: 0, width: 200, height: 100, label: { text: "Before" } },
    { id: "other", type: "rectangle", x: 400, y: 0, width: 100, height: 80 },
  ] }, owner);
  const session = await store.execute("begin_text_edit", { id: "box" }, owner) as TextSession;
  await store.execute("update_text", { sessionId: session.sessionId, text: "Draft" }, owner);
  return { store, session };
}

describe("properties during an owned text edit", () => {
  test("Alt+W toggles the edited free text's wrap mode without ending its edit", async () => {
    const store = new DocumentStore();
    await store.execute("create_elements", { elements: [{ id: "text", type: "text", x: 100, y: 100, text: "Wider text", autoResize: false }] }, owner);
    const session = await store.execute("begin_text_edit", { id: "text" }, owner) as TextSession;
    await store.execute("ui.key", { key: "w", alt: true }, owner);
    expect(store.document.elements.find(isTextElement)?.autoResize).toBe(true);
    expect(store.ui.textSessionId).toBe(session.sessionId);
    await store.execute("ui.key", { key: "w", alt: true }, owner);
    expect(store.document.elements.find(isTextElement)?.autoResize).toBe(false);
    expect(store.ui.textSessionId).toBe(session.sessionId);
    await store.execute("finish_text_edit", { sessionId: session.sessionId }, owner);
    await store.execute("undo", {}, owner);
    expect(store.document.elements.find(isTextElement)?.autoResize).toBe(true);
    await store.execute("undo", {}, owner);
    expect(store.document.elements.find(isTextElement)?.autoResize).toBe(false);
  });
  test("source actions format the active text without selecting its container and request immediate history", async () => {
    const elements = convertToExcalidrawElements([{ id: "box", type: "rectangle", x: 0, y: 0, width: 200, height: 100, label: { text: "Draft" } }], { regenerateIds: false });
    const editingTextElement = elements.find(isTextElement)!;
    const appState: AppState = { ...getDefaultAppState(), width: 1280, height: 800, offsetLeft: 0, offsetTop: 0, editingTextElement, selectedElementIds: {} };
    for (const fixture of [
      { name: "changeStrokeColor", data: { color: "#ff0000" }, key: "strokeColor", value: "#ff0000" },
      { name: "changeOpacity", data: 50, key: "opacity", value: 50 },
      { name: "changeFontFamily", data: { currentItemFontFamily: 6 }, key: "fontFamily", value: 6 },
      { name: "changeFontSize", data: 32, key: "fontSize", value: 32 },
      { name: "changeTextAlign", data: "right", key: "textAlign", value: "right" },
    ]) {
      const input = structuredClone({ elements, appState, files: {} });
      const result = await performAction(fixture.name, fixture.data, input);
      expect(result.applied).toBe(true);
      if (!result.applied) throw new Error(`Source ${fixture.name} did not apply`);
      expect(result.captureUpdate).toBe("IMMEDIATELY");
      expect(Reflect.get(result.elements.find(isTextElement)!, fixture.key)).toBe(fixture.value);
      expect(result.elements.find(element => element.id === "box")!.strokeColor).toBe(elements[0]!.strokeColor);
      expect(result.elements.find(element => element.id === "box")!.opacity).toBe(elements[0]!.opacity);
    }
  });

  test("the owner can format its draft in place without changing the container's ink", async () => {
    const { store, session } = await editingLabel();
    const strokeColor = store.document.elements.find(element => element.id === "box")!.strokeColor;
    await store.execute("run_action", { name: "changeFontFamily", data: { currentItemFontFamily: 6 } }, owner);
    await store.execute("set_style", { style: { strokeColor: "#ff0000", fontSize: 32 } }, owner);
    expect(store.ui.textSessionId).toBe(session.sessionId);
    expect(store.document.elements.find(isTextElement)).toMatchObject({ id: session.elementId, fontFamily: 6, fontSize: 32, strokeColor: "#ff0000", originalText: "Draft" });
    expect(store.document.elements.find(element => element.id === "box")!.strokeColor).toBe(strokeColor);
    await store.execute("update_text", { sessionId: session.sessionId, text: "Final" }, owner);
    await store.execute("finish_text_edit", { sessionId: session.sessionId }, owner);
    expect(store.ui.textSessionId).toBeUndefined();
    expect(store.document.elements.find(isTextElement)?.originalText).toBe("Final");
  });

  test("restricted formatting maps a compound style to real source actions before any mutation", async () => {
    const elements = convertToExcalidrawElements([{ id: "box", type: "rectangle", x: 0, y: 0, width: 200, height: 100, label: { text: "Draft" } }], { regenerateIds: false });
    const text = elements.find(isTextElement)!;
    let input: Parameters<typeof performAction>[2] = { elements, appState: textFormattingState({ ...getDefaultAppState(), width: 1280, height: 800, offsetLeft: 0, offsetTop: 0, selectedElementIds: { box: true } }, text), files: {} };
    const style = { fontFamily: 6, fontSize: 32, textAlign: "right", strokeColor: "#ff0000", opacity: 50 };
    const actions = textStyleActions({ ids: ["box"], style }, text);
    expect(isTextFormattingAction("changeFontFamily")).toBe(true);
    expect(isTextFormattingAction("duplicateSelection")).toBe(false);
    for (const action of actions) {
      const result = await performAction(action.name, action.data, input);
      if (!result.applied) throw new Error(`Source ${action.name} did not apply`);
      input = { elements: result.elements, appState: result.appState, files: result.files };
    }
    expect(input.elements.find(isTextElement)).toMatchObject(style);
    expect(input.elements.find(element => element.id === "box")!.strokeColor).toBe(elements[0]!.strokeColor);
    for (const value of [
      { name: "changeStrokeColor", data: { color: "#ff0000", selectedElementIds: { other: true } } },
      { name: "changeFontFamily", data: { currentItemFontFamily: 6, resetAll: true } },
    ]) expect(() => parseTextFormattingAction(value.name, value.data)).toThrow();
    expect(() => textStyleActions({ style: { ...style, x: 999 } }, text)).toThrow();
    expect(() => textStyleActions({ ids: ["other"], style }, text)).toThrow();
    expect(() => textStyleActions({ ids: [], style }, text)).toThrow();
  });

  test("cancel preserves the latest durable formatting checkpoint and discards only later typing", async () => {
    const { store, session } = await editingLabel();
    const original = store.document.elements.find(element => element.id === "box")!.strokeColor;
    await store.execute("run_action", { name: "changeStrokeColor", data: { color: "#ff0000" } }, owner);
    await store.execute("update_text", { sessionId: session.sessionId, text: "Uncommitted tail" }, owner);
    await store.execute("finish_text_edit", { sessionId: session.sessionId, cancel: true }, owner);
    expect(store.ui.textSessionId).toBeUndefined();
    expect(store.ui.editingTextId).toBeUndefined();
    expect(store.document.elements.find(isTextElement)).toMatchObject({ originalText: "Draft", strokeColor: "#ff0000" });
    await store.execute("undo");
    expect(store.document.elements.find(isTextElement)).toMatchObject({ originalText: "Before", strokeColor: original });
  });

  test("compound formatting is one durable checkpoint and finishing later typing adds the next undo", async () => {
    const { store, session } = await editingLabel();
    const original = structuredClone(store.document.elements.find(isTextElement)!);
    await store.execute("set_style", { style: { fontFamily: 6, fontSize: 32, strokeColor: "#ff0000" } }, owner);
    await store.execute("update_text", { sessionId: session.sessionId, text: "Final" }, owner);
    await store.execute("finish_text_edit", { sessionId: session.sessionId }, owner);
    expect(store.ui.selectedIds).toEqual(["box"]);
    await store.execute("undo");
    expect(store.document.elements.find(isTextElement)).toMatchObject({ originalText: "Draft", fontFamily: 6, fontSize: 32, strokeColor: "#ff0000" });
    await store.execute("undo");
    expect(store.document.elements.find(isTextElement)).toMatchObject({ originalText: "Before", fontFamily: original.fontFamily, fontSize: original.fontSize, strokeColor: original.strokeColor });
  });

  test("foreign formatting and unrelated owner mutations cannot cross the text lease", async () => {
    const { store, session } = await editingLabel();
    const before = structuredClone(store.document), style = structuredClone(store.ui.style), revision = store.revision;
    for (const operation of [
      { method: "run_action", params: { name: "changeFontFamily", data: { currentItemFontFamily: 6 } }, context: foreign },
      { method: "set_style", params: { style: { strokeColor: "#ff0000" } }, context: foreign },
      { method: "run_action", params: { name: "duplicateSelection" }, context: owner },
      { method: "set_style", params: { style: { x: 999 } }, context: owner },
      { method: "set_style", params: { style: { strokeColor: "#ff0000", x: 999 } }, context: owner },
      { method: "run_action", params: { name: "changeStrokeColor", data: { color: "#ff0000", selectedElementIds: { other: true } } }, context: owner },
      { method: "set_style", params: { ids: ["other"], style: { strokeColor: "#ff0000" } }, context: owner },
    ]) {
      await expect(store.execute(operation.method, operation.params, operation.context)).rejects.toThrow();
      expect(store.document).toEqual(before);
      expect(store.ui.style).toEqual(style);
      expect(store.ui.textSessionId).toBe(session.sessionId);
      expect(store.revision).toBe(revision);
    }
  });

  test("invalid formatting retains the valid draft, lease, UI and preceding redo", async () => {
    const store = new DocumentStore();
    await store.execute("add_text", { text: "Before", x: 0, y: 0 }, owner);
    const id = store.document.elements.find(isTextElement)!.id;
    await store.execute("create_elements", { elements: [{ id: "redo", type: "rectangle", x: 400, y: 0, width: 100, height: 80 }] }, owner);
    await store.execute("undo", {}, owner);
    const session = await store.execute("begin_text_edit", { id }, owner) as TextSession;
    await store.execute("update_text", { sessionId: session.sessionId, text: "Valid draft" }, owner);
    const before = { document: structuredClone(store.document), ui: structuredClone(store.ui), revision: store.revision, dirty: store.dirty };
    expect((await store.snapshot()).canRedo).toBe(true);
    await expect(store.execute("set_style", { style: { fontFamily: 999 } }, owner)).rejects.toThrow();
    expect({ document: store.document, ui: store.ui, revision: store.revision, dirty: store.dirty }).toEqual(before);
    expect((await store.snapshot()).canRedo).toBe(true);
    await store.execute("finish_text_edit", { sessionId: session.sessionId, cancel: true }, owner);
    await store.execute("redo", {}, owner);
    expect(store.document.elements.find(element => element.id === "redo")?.isDeleted).toBe(false);
    expect(store.document.elements.find(isTextElement)?.originalText).toBe("Before");
  });

  test("compound source version overflow rolls back formatting without clearing the text lease", async () => {
    const store = new DocumentStore(parseDocument({ type: "excalidraw", version: 2, elements: [{ id: "text", index: "a0", type: "text", text: "Before", x: 0, y: 0, width: 100, height: 25, version: Number.MAX_SAFE_INTEGER - 3 }] }));
    const session = await store.execute("begin_text_edit", { id: "text" }, owner) as TextSession;
    const before = { document: structuredClone(store.document), ui: structuredClone(store.ui), revision: store.revision, dirty: store.dirty };
    await expect(store.execute("set_style", { style: { fontFamily: 6, fontSize: 32 } }, owner)).rejects.toThrow("version");
    expect({ document: store.document, ui: store.ui, revision: store.revision, dirty: store.dirty }).toEqual(before);
    await store.execute("finish_text_edit", { sessionId: session.sessionId, cancel: true }, owner);
    expect(store.ui.textSessionId).toBeUndefined();
  });

  test("the existing finalize barrier safely resolves a text session before a queued save", async () => {
    const store = new DocumentStore();
    await store.execute("set_tool", { tool: "text" }, owner);
    await store.execute("ui.pointer", { phase: "down", x: 100, y: 100 }, owner);
    await store.execute("ui.pointer", { phase: "up", x: 100, y: 100 }, owner);
    expect(store.ui.textSessionId).toBeString();
    await expect(store.execute("save", {}, owner)).rejects.toThrow("is being edited");
    await store.execute("finalize", {}, owner);
    expect(store.ui.textSessionId).toBeUndefined();
    expect(store.document.elements.filter(element => !element.isDeleted)).toEqual([]);
    // The save reached its path precondition rather than an abandoned lease.
    await expect(store.execute("save", {}, owner)).rejects.toThrow("No file is open");
  });
});
