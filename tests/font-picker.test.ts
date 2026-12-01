import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { FONT_FAMILY, FONT_FAMILY_FALLBACKS, FONT_METADATA, FONT_TOP_PICKS_SLOTS } from "@excalidraw/common";
import { DocumentStore } from "../engine/document";
import { defaultFontTopPicks, fontPicker, fontTopPicksState, restoreFontTopPicks } from "../engine/font-picker";
import { serializeDocument } from "../engine/files";
import { semanticDocumentHash } from "../engine/history";
import { appPreferences, changedPreferences, PreferencesStore } from "../engine/preferences";
import { commandManifest, parseParams } from "../engine/protocol";
import { convertToExcalidrawElements, type AppState } from "../engine/upstream";

const owner = { clientId: "human" }, foreign = { clientId: "agent" };
const drawing = () => new DocumentStore({ type: "excalidraw", version: 2, source: "test", appState: {}, files: {}, elements: convertToExcalidrawElements([
  { id: "text", type: "text", x: 100, y: 100, text: "Picker text", fontFamily: FONT_FAMILY.Excalifont },
], { regenerateIds: false }) });

async function sourceTopPicks() {
  const text = await Bun.file(new URL("../upstream/excalidraw/packages/excalidraw/components/FontPicker/FontPicker.tsx", import.meta.url)).text();
  const file = ts.createSourceFile("FontPicker.tsx", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const names = ["DEFAULT_FONTS", "getFontTopPicks"], expressions = new Map<string, string>();
  const inspect = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && names.includes(node.name.getText(file)) && node.initializer) expressions.set(node.name.getText(file), node.initializer.getText(file));
    ts.forEachChild(node, inspect);
  };
  inspect(file);
  assert.equal(expressions.size, names.length, "Pinned source font-picker normalization changed");
  const compiled = new Bun.Transpiler({ loader: "tsx" }).transformSync(`const DEFAULT_FONTS=${expressions.get("DEFAULT_FONTS")}; const DEFAULT_FONT_TOP_PICKS=DEFAULT_FONTS.map(font=>font.value); const getFontTopPicks=${expressions.get("getFontTopPicks")};`);
  return new Function("FONT_FAMILY", "FONT_TOP_PICKS_SLOTS", "t", "FreedrawIcon", "FontFamilyNormalIcon", "FontFamilyCodeIcon", `${compiled};return {defaults:DEFAULT_FONT_TOP_PICKS,normalize:getFontTopPicks};`)(FONT_FAMILY, FONT_TOP_PICKS_SLOTS, () => "", null, null, null) as { defaults: number[]; normalize: (families: NonNullable<AppState["fontTopPicks"]>) => NonNullable<AppState["fontTopPicks"]> };
}

test("picker defaults and normalization match the pinned source; catalog keeps source visibility, grouping, order and search", async () => {
  const source = await sourceTopPicks();
  expect([...defaultFontTopPicks]).toEqual(source.defaults);
  for (const families of [[], [7], [7, 7, 6, 5, 8], [5, 6, 8], [1, 3]]) {
    const restored = restoreFontTopPicks(families);
    expect<NonNullable<AppState["fontTopPicks"]>>(fontTopPicksState(restored).picks).toEqual(source.normalize(restored ?? []));
    expect(fontTopPicksState(restored).customized).toBe(!!restored?.length);
  }
  expect(restoreFontTopPicks([7, "7", 7, 4, FONT_FAMILY.Assistant, FONT_FAMILY_FALLBACKS.Xiaolai, 1])).toEqual([7, 1]);
  for (const value of [null, "junk", [4, "5"], []]) expect(restoreFontTopPicks(value)).toBeNull();

  const elements = convertToExcalidrawElements([
    { type: "text", id: "old", text: "old", fontFamily: FONT_FAMILY.Virgil, x: 0, y: 0 },
    { type: "text", id: "used", text: "used", fontFamily: FONT_FAMILY.Nunito, x: 0, y: 100 },
    { type: "text", id: "internal", text: "internal", fontFamily: FONT_FAMILY.Assistant, x: 0, y: 200 },
    { type: "text", id: "deleted", text: "deleted", fontFamily: FONT_FAMILY.Cascadia, x: 0, y: 300 },
  ], { regenerateIds: false }).map(element => element.id === "deleted" ? { ...element, isDeleted: true } : element);
  const result = fontPicker(elements, null);
  expect(result.fonts.map(font => font.text)).toEqual(["Nunito", "Virgil", "Comic Shanns", "Excalifont", "Lilita One"]);
  expect(result.fonts.filter(font => font.scene).map(font => font.value)).toEqual([6, 1]);
  expect(result.fonts.find(font => font.value === 1)).toMatchObject({ deprecated: true, icon: "hand-drawn" });
  expect(result.fonts.every(font => !FONT_METADATA[font.value]?.private && !FONT_METADATA[font.value]?.fallback)).toBe(true);
  expect(fontPicker(elements, [7], "  SHANNS ").fonts.map(font => font.value)).toEqual([8]);
  expect(fontPicker(elements, null, "not a font").fonts).toEqual([]);
  expect(fontPicker([], null).fonts.map(font => font.value)).toEqual([8, 5, 7, 6]);
  expect(typeof document).toBe("undefined");
});

test("top-pick changes are preference-only, preserve canonical preview/lease/defaults/redo, and reject invalid callers atomically", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-font-picker-"));
  try {
    const store = drawing();
    await store.execute("create_elements", { elements: [{ id: "redo", type: "rectangle", x: 500, y: 500, width: 40, height: 40 }] });
    await store.execute("undo"); await store.execute("save", { path: join(directory, "drawing.excalidraw") });
    await store.execute("begin_text_edit", { id: "text" }, owner);
    await store.execute("preview_font", { fontFamily: 6 }, owner);
    const before = await store.snapshot(), elements = structuredClone(store.document.elements), style = structuredClone(store.ui.style);
    const hash = semanticDocumentHash(store.document), serialized = serializeDocument(store.document.elements, store.document.appState, store.document.files);
    const lease = [store.ui.textSessionId, store.ui.textCaret, store.ui.textSelection];
    const response = await store.execute("set_font_top_picks", { fontFamilies: [7, 7, 6] }, foreign);
    expect(response).toMatchObject({ topPicks: [7, 6, 5], defaultTopPicks: [5, 6, 8], customized: true });
    expect(store.ui.fontTopPicks).toEqual({ picks: [7, 6, 5], customized: true });
    expect(store.document.appState.fontTopPicks).toEqual([7, 6]);
    const state = await store.snapshot();
    expect(state.ui!.fontPreview).toEqual(before.ui!.fontPreview);
    expect([store.ui.textSessionId, store.ui.textCaret, store.ui.textSelection]).toEqual(lease);
    expect(store.document.elements).toEqual(elements); expect(store.ui.style).toEqual(style);
    expect(semanticDocumentHash(store.document)).toBe(hash); expect(serializeDocument(store.document.elements, store.document.appState, store.document.files)).toBe(serialized);
    expect([store.dirty, state.canUndo, state.canRedo]).toEqual([false, before.canUndo, before.canRedo]);
    const revision = store.revision;
    await store.execute("set_font_top_picks", { fontFamilies: [7, 6] }, foreign); expect(store.revision).toBe(revision);
    expect((await store.execute("get_font_picker", { query: "NUN" }, foreign))).toMatchObject({ fonts: [{ value: 6 }], topPicks: [7, 6, 5] });
    for (const fontFamilies of [[4], ["7"], [FONT_FAMILY.Assistant], [FONT_FAMILY["Liberation Sans"]], [FONT_FAMILY_FALLBACKS.Xiaolai], null]) {
      await assert.rejects(store.execute("set_font_top_picks", { fontFamilies }, foreign), { code: "INVALID_PARAMS" });
      expect(store.revision).toBe(revision); expect(store.ui.fontTopPicks.picks).toEqual([7, 6, 5]);
    }
    await assert.rejects(store.execute("set_font_top_picks", { fontFamilies: [], expectedRevision: revision - 1 }, foreign), { code: "REVISION_CONFLICT" });
    await store.execute("set_font_top_picks", { fontFamilies: [5, 6, 8] }, foreign); expect(store.ui.fontTopPicks.customized).toBe(true);
    await store.execute("set_font_top_picks", { fontFamilies: [] }, foreign); expect(store.ui.fontTopPicks).toEqual({ picks: [5, 6, 8], customized: false });
    expect((await store.snapshot()).ui!.fontPreview).toEqual(before.ui!.fontPreview);
    await store.execute("finish_text_edit", { sessionId: store.ui.textSessionId }, owner); await store.execute("redo");
    expect(store.document.elements.find(element => element.id === "redo")?.isDeleted).toBe(false);
    expect(commandManifest().filter(command => ["get_font_picker", "set_font_top_picks"].includes(command.name))).toHaveLength(2);
    expect(parseParams("set_font_top_picks", { fontFamilies: [] }).fontFamilies).toEqual([]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("top picks survive gesture cancellation, content undo/redo, import and discard without becoming drawing data", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-font-picker-restore-"));
  try {
    const store = drawing(), path = join(directory, "saved.excalidraw"), imported = join(directory, "imported.excalidraw");
    await store.execute("save", { path });
    await store.execute("select", { ids: ["text"] });
    await store.execute("ui.pointer", { phase: "down", x: 110, y: 110 }, owner);
    await store.execute("ui.pointer", { phase: "move", x: 160, y: 140 }, owner);
    await store.execute("set_font_top_picks", { fontFamilies: [7] }, foreign);
    await store.execute("cancel_gesture", {}, owner);
    expect(store.ui.fontTopPicks.picks).toEqual([7, 5, 6]); expect(store.document.appState.fontTopPicks).toEqual([7]); expect(store.dirty).toBe(false);
    await store.execute("create_elements", { elements: [{ id: "shape", type: "ellipse", x: 500, y: 500, width: 40, height: 40 }] });
    for (const method of ["undo", "redo"] as const) { await store.execute(method); expect(store.document.appState.fontTopPicks).toEqual([7]); }
    await writeFile(imported, JSON.stringify({ type: "excalidraw", version: 2, elements: [], appState: {}, files: {} }));
    await store.execute("import_file", { path: imported }); expect(store.document.appState.fontTopPicks).toEqual([7]);
    await store.execute("undo"); expect(store.document.appState.fontTopPicks).toEqual([7]);
    await store.execute("discard_changes"); expect(store.document.appState.fontTopPicks).toEqual([7]); expect(store.ui.fontTopPicks.picks).toEqual([7, 5, 6]);
    expect(await readFile(path, "utf8")).not.toContain("fontTopPicks");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("persisted top picks use source restoration and structural change detection without rewriting stable preferences", async () => {
  const root = await mkdtemp(join(tmpdir(), "cutboard-font-picks-prefs-")), store = new PreferencesStore(root);
  try {
    await writeFile(store.path, JSON.stringify({ version: 1, appState: { fontTopPicks: [7, "7", 7, FONT_FAMILY.Assistant, FONT_FAMILY_FALLBACKS.Xiaolai, 1, 6, 8], future: "retained" } }), { mode: 0o600 });
    expect((await store.get()).appState.fontTopPicks).toEqual([7, 1, 6]);
    const before = await store.update({ fontTopPicks: [7, 1, 6] }), inode = (await lstat(store.path)).ino;
    await store.update({ fontTopPicks: [...before.appState.fontTopPicks!] }); expect((await lstat(store.path)).ino).toBe(inode);
    expect(changedPreferences(before.appState, structuredClone(before.appState))).toEqual({});
    expect(appPreferences({ fontTopPicks: [7], selectedElementIds: { private: true } } as Partial<AppState>)).toEqual({ fontTopPicks: [7] });
    await store.update({ fontTopPicks: null }); expect((await new PreferencesStore(root).get()).appState.fontTopPicks).toBeNull();
    expect(JSON.parse(await readFile(store.path, "utf8")).appState.future).toBe("retained");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("cancelling an owned text draft preserves the newer shared preference without waiting for another watch revision", async () => {
  const root = await mkdtemp(join(tmpdir(), "cutboard-font-picks-text-cancel-")), preferences = new PreferencesStore(join(root, "preferences"));
  try {
    const store = new DocumentStore(drawing().document, { preferences });
    await store.execute("save", { path: join(root, "drawing.excalidraw") });
    const original = structuredClone(store.document.elements), initial = await store.snapshot();
    await store.execute("begin_text_edit", { id: "text" }, owner);
    await store.execute("update_text", { sessionId: store.ui.textSessionId, text: "Draft to cancel" }, owner);
    await store.execute("set_font_top_picks", { fontFamilies: [7] }, foreign);
    const saved = await readFile(preferences.path, "utf8"), inode = (await lstat(preferences.path)).ino;
    await store.execute("finish_text_edit", { sessionId: store.ui.textSessionId, cancel: true }, owner);
    expect(store.document.appState.fontTopPicks).toEqual([7]);
    expect(store.ui.fontTopPicks).toEqual({ picks: [7, 5, 6], customized: true });
    expect(await store.execute("get_font_picker")).toMatchObject({ topPicks: [7, 5, 6], customized: true });
    expect(store.document.elements).toEqual(original); expect(store.ui.textSessionId).toBeUndefined(); expect(store.dirty).toBe(false);
    const state = await store.snapshot(); expect([state.canUndo, state.canRedo]).toEqual([initial.canUndo, initial.canRedo]);
    expect(await readFile(preferences.path, "utf8")).toBe(saved); expect((await lstat(preferences.path)).ino).toBe(inode);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("a retained source text-tool press cannot overwrite preferences changed before its MOVE or UP", async () => {
  const store = drawing();
  await store.execute("set_tool", { tool: "text" }, owner);
  await store.execute("ui.pointer", { phase: "down", x: 400, y: 300 }, owner);
  expect(store.ui.textSessionId).toBeUndefined();
  await store.execute("set_font_top_picks", { fontFamilies: [7] }, foreign);
  for (const phase of ["move", "up"] as const) {
    await store.execute("ui.pointer", { phase, x: 540, y: 350 }, owner);
    expect(store.document.appState.fontTopPicks).toEqual([7]);
    expect(store.ui.fontTopPicks).toEqual({ picks: [7, 5, 6], customized: true });
    expect(await store.execute("get_font_picker")).toMatchObject({ topPicks: [7, 5, 6], customized: true });
  }
  expect(store.ui.textSessionId).toBeDefined();
  await store.execute("finish_text_edit", { sessionId: store.ui.textSessionId, cancel: true }, owner);
  expect(store.document.appState.fontTopPicks).toEqual([7]); expect(store.dirty).toBe(false);
});
