import { EngineError, elementFieldsSchema, fontFamilySchema, persistedFontFamilySchema } from "./protocol";
import { Scene, getTargetElements, isTextElement, nativeFonts, nativeFontFaceSet, renderEnvironment, showSelectedShapeActions, syncInvalidIndices } from "./upstream";
import { convertElementTypes, getConversionTypeFromElements } from "@excalidraw/excalidraw/components/ConvertElementTypePopup";
import { z } from "zod";
import { parseHTML } from "linkedom";
import { AppDuplicate } from "@excalidraw/excalidraw/components/App.duplicate";
import { AppText } from "@excalidraw/excalidraw/components/App.text";
import { AppWrap } from "@excalidraw/excalidraw/components/App.wrap";
import { nativeViewport, type SideUi } from "./viewport";
import type { AppState, BinaryFiles, ExcalidrawElement } from "./upstream";
import type { AppClassProperties } from "@excalidraw/excalidraw/types";
import type { ActionResult } from "@excalidraw/excalidraw/actions/types";
import type { TranslationKeys } from "@excalidraw/excalidraw/i18n";
import english from "@excalidraw/excalidraw/locales/en.json";
import { getShortcutFromShortcutName } from "@excalidraw/excalidraw/actions/shortcuts";
import type { ShortcutName } from "@excalidraw/excalidraw/actions/shortcuts";
import { getShapeActionPredicates } from "@excalidraw/excalidraw/components/shapeActionPredicates";
import { getFormValue } from "@excalidraw/excalidraw/actions/actionProperties";
import { actionGroup, actionUngroup } from "@excalidraw/excalidraw/actions/actionGroup";

function isTranslationKey(value: string): value is TranslationKeys {
  let entry: unknown = english;
  for (const part of value.split(".")) {
    if (!entry || typeof entry !== "object" || !(part in entry)) return false;
    entry = Reflect.get(entry, part);
  }
  return typeof entry === "string";
}

const actionDataSchemas: Record<string, z.ZodType> = {
  changeStrokeColor: z.object({ color: z.string().optional() }).passthrough(),
  changeBackgroundColor: z.object({ color: z.string().optional() }).passthrough(),
  changeBucketFillBackgroundColor: z.object({ currentItemBackgroundColor: z.string() }),
  changeFillStyle: z.enum(["solid", "hachure", "cross-hatch", "zigzag"]),
  changeStrokeWidth: z.enum(["thin", "medium", "bold"]), changeSloppiness: z.number().min(0).max(2),
  changeFreedrawMode: z.enum(["variable", "constant"]), changeStrokeStyle: z.enum(["solid", "dashed", "dotted"]),
  changeOpacity: z.number().min(0).max(100), changeFontSize: z.number().positive().max(10000),
  changeFontFamily: z.object({ currentItemFontFamily: fontFamilySchema, currentHoveredFontFamily: fontFamilySchema.nullable().optional() }).passthrough(),
  changeTextAlign: z.enum(["left", "center", "right"]), changeVerticalAlign: z.enum(["top", "middle", "bottom"]),
  changeRoundness: z.enum(["round", "sharp"]), changeArrowType: z.enum(["sharp", "round", "elbow"]),
  changeArrowhead: z.object({ position: z.enum(["start", "end"]), type: z.enum(["arrow", "bar", "circle", "circle_outline", "triangle", "triangle_outline", "diamond", "diamond_outline", "cardinality_one", "cardinality_many", "cardinality_one_or_many", "cardinality_exactly_one", "cardinality_zero_or_one", "cardinality_zero_or_many"]).nullable() }),
  changeViewBackgroundColor: z.object({ viewBackgroundColor: z.string() }).passthrough(),
  changeProjectName: z.string(), changeExportScale: z.number().min(0.1).max(10),
  changeExportBackground: z.boolean(), changeExportEmbedScene: z.boolean(), exportWithDarkMode: z.boolean(),
  changeElementType: z.object({ type: z.enum(["rectangle", "diamond", "ellipse", "line", "sharpArrow", "curvedArrow", "elbowArrow"]) }),
};

const nativeSurfaces: Record<string, string> = {
  goToCollaborator: "remote collaboration",
  minimap: "minimap",
};
const actionElementSchema = elementFieldsSchema.extend({ fontFamily: persistedFontFamilySchema.optional() });
const canvasActions = { changeViewBackgroundColor: true, clearCanvas: true, export: { saveFileToDisk: true }, loadScene: true, saveToActiveFile: true, toggleTheme: true, saveAsImage: true };
export type ActionContext = { elements: ExcalidrawElement[]; appState: AppState; files: BinaryFiles; filePath?: string | null };

function nativeEligibility(name: string, context: ActionContext, scene: Scene): boolean | undefined {
  if (name === "copyAsPng" || name === "copyAsSvg") return context.elements.some(element => !element.isDeleted);
  if (name === "copyText") return scene.getSelectedElements({ selectedElementIds: context.appState.selectedElementIds, includeBoundTextElement: true }).some(isTextElement);
  if (name === "saveToActiveFile") return Boolean(context.filePath) && !context.appState.viewModeEnabled;
  if (name === "linkToElement" && !context.filePath) return false;
  return undefined;
}

async function registry() {
  await Promise.all([
    import("@excalidraw/excalidraw/actions/index"),
    import("@excalidraw/excalidraw/actions/actionElementLink"),
    import("@excalidraw/excalidraw/actions/actionToggleShapeSwitch"),
    import("@excalidraw/excalidraw/actions/actionToggleViewMode"),
  ]);
  return (await import("@excalidraw/excalidraw/actions/register")).actions;
}

export async function actionManifest(context?: ActionContext) {
  const loaded = await registry();
  const { t } = await import("@excalidraw/excalidraw/i18n");
  const source = await Bun.file(new URL("../upstream/excalidraw/packages/excalidraw/actions/types.ts", import.meta.url)).text();
  const union = source.split("export type ActionName =")[1]?.split(";")[0];
  if (!union) throw new EngineError("UPSTREAM_CONTRACT_CHANGED", "Cannot discover the upstream action-name union.");
  const declared = [...union.matchAll(/"([^"]+)"/g)].map(match => match[1]!);
  const native = new Set(["undo", "redo", "elementStats", "toggleFullScreen", "commandPalette"]);
  const scene = context ? new Scene(context.elements, { skipValidation: true }) : null;
  const props = { UIOptions: { canvasActions }, gridModeEnabled: undefined, viewModeEnabled: undefined, zenModeEnabled: undefined, userToFollow: null };
  const app = context && scene ? strictHost({ state: context.appState, scene, props, editorInterface: { formFactor: "desktop", userAgent: { isMobileDevice: false } }, isNavigationEnabled: () => true, isInteractionEnabled: () => true, isUIControlEnabled: (name: string) => !nativeSurfaces[name] }, "predicate app") as unknown as AppClassProperties : null;
  return [...new Set([...declared, ...loaded.map(action => action.name), "changeElementType"])].map(name => {
    const action = loaded.find(action => action.name === name);
    let enabled = true;
    let eligibilityError: string | undefined;
    if (action?.predicate && context && app) {
      try { enabled = action.predicate(context.elements, context.appState, props as unknown as Parameters<NonNullable<typeof action.predicate>>[2], app); }
      catch (error) { enabled = false; eligibilityError = error instanceof Error ? error.message : String(error); }
    }
    if (context && scene) enabled = nativeEligibility(name, context, scene) ?? enabled;
    const schema = actionDataSchemas[name];
    let label = typeof action?.label === "string" ? action.label : name;
    if (typeof action?.label === "function" && context && app) { try { label = action.label(context.elements, context.appState, app); } catch {} }
    if (isTranslationKey(label)) label = t(label);
    return {
      enabled, eligibilityError, requiresData: !!schema, dataSchema: schema ? z.toJSONSchema(schema) : undefined,
      name, label,
      viewMode: action?.viewMode === true,
      checked: context && action?.checked ? action.checked(context.appState) : false,
      shortcut: getShortcutFromShortcutName(name as ShortcutName),
      keywords: action?.keywords ?? [], source: action ? "upstream" : "native",
      available: !nativeSurfaces[name] && (!!action || native.has(name) || name === "changeElementType"),
      nativeSurface: nativeSurfaces[name] ?? (!action && !native.has(name) && name !== "changeElementType" ? "Unregistered upstream action requires native integration" : undefined),
    };
  });
}

/** Native composition of pinned App.getContextMenuItems, using source
 * predicates/labels and the same declared native capability overrides.
 */
export async function contextMenuActions(context: ActionContext, type: "canvas" | "element") {
  const options = ["copyAsPng", "copyAsSvg"];
  const names = type === "canvas"
    ? context.appState.viewModeEnabled
      ? [...options, "gridMode", "zenMode", "viewMode", "stats"]
      : ["paste", "separator", ...options, "copyText", "separator", "selectAll", "unlockAllElements", "separator", "gridMode", "objectsSnapMode", "arrowBinding", "midpointSnapping", "zenMode", "viewMode", "stats"]
    : context.appState.viewModeEnabled
      ? ["copy", ...options, "copyText"]
      : ["separator", "cut", "copy", "paste", "separator", "selectAllElementsInFrame", "removeAllElementsFromFrame", "wrapSelectionInFrame", "separator", "cropEditor", "separator", ...options, "copyText", "separator", "copyStyles", "pasteStyles", "separator", "group", "autoResize", "unbindText", "bindText", "wrapTextInContainer", "ungroup", "separator", "addToLibrary", "separator", "sendBackward", "bringForward", "sendToBack", "bringToFront", "separator", "flipHorizontal", "flipVertical", "separator", "toggleLinearEditor", "separator", "hyperlink", "copyElementLink", "separator", "duplicateSelection", "toggleElementLock", "separator", "deleteSelectedElements"];
  const entries = new Map((await actionManifest(context)).map(entry => [entry.name, entry]));
  const items: (Awaited<ReturnType<typeof actionManifest>>[number] | "separator")[] = [];
  for (const name of names) {
    if (name === "separator") {
      if (items.length && items.at(-1) !== "separator") items.push("separator");
      continue;
    }
    const item = entries.get(name);
    if (!item) throw new EngineError("UPSTREAM_CONTRACT_CHANGED", `Context menu action ${name} is absent from the pinned registry.`);
    if (item.available && item.enabled) items.push(item);
  }
  if (items.at(-1) === "separator") items.pop();
  return items;
}

export class NativeActionSession {
  constructor(readonly drawShape: { hasPendingGesture: () => boolean; finalize: () => void } = {
    hasPendingGesture: () => false,
    finalize: () => { throw new EngineError("NATIVE_EFFECT_REQUIRED", "Autoshape finalization needs the native gesture owner."); },
  }) {}
  readonly values: Record<string, unknown> = { renderEnvironment: renderEnvironment() };
  readonly app = strictHost(this.values, "app") as unknown as AppClassProperties;
  readonly duplicate = new AppDuplicate(this.app as unknown as ConstructorParameters<typeof AppDuplicate>[0], { getPointerCount: () => 0 });
  readonly wrap = new AppWrap(this.app as unknown as ConstructorParameters<typeof AppWrap>[0]);
  readonly text = new AppText(this.app as unknown as ConstructorParameters<typeof AppText>[0], { getContainer: () => null, getStylesPanelMode: () => "full" });
  forScene(scene: Scene, state: AppState) {
    this.values.scene = scene;
    Object.defineProperty(this.values, "state", { value: state, writable: true, enumerable: true, configurable: true });
    return this.app;
  }
  shapeActions(scene: Scene, state: AppState) {
    const map = scene.getNonDeletedElementsMap();
    const app = this.forScene(scene, state);
    const predicates = getShapeActionPredicates(state, getTargetElements(map, state), map, app);
    const opacity = getFormValue<number | null>(scene.getNonDeletedElements(), app, element => element.opacity, true, hasSelection => hasSelection ? null : state.currentItemOpacity);
    if (state.activeTool.type === "bucketfill") {
      // Source's full-panel bucket branch renders only these three controls.
      for (const key of Object.keys(predicates)) Reflect.set(predicates, key, key === "backgroundColor" || key === "fill" || key === "opacity");
    }
    const elements = scene.getNonDeletedElements();
    const props = { UIOptions: { canvasActions } } as unknown as Parameters<typeof actionGroup.predicate>[2];
    return { visible: showSelectedShapeActions(state, scene.getNonDeletedElements()), ...predicates,
      group: predicates.showExtraActions && actionGroup.predicate(elements, state, props, app),
      ungroup: predicates.showExtraActions && actionUngroup.predicate(elements, state),
      opacityValue: opacity ?? state.currentItemOpacity, opacityHasCommonValue: opacity !== null };
  }
}

const SHIFTED_DIGITS = ")!@#$%^&*(";
const shortcutTarget = parseHTML("<html><body><canvas></canvas></body></html>").document.querySelector("canvas")!;

export async function resolveShortcut(input: { elements: ExcalidrawElement[]; appState: AppState }, key: { key: string; ctrl?: boolean; shift?: boolean; alt?: boolean }) {
  const { findShapeByKey } = await import("@excalidraw/excalidraw/components/Tools");
  const app = strictHost({ state: input.appState, scene: new Scene(input.elements, { skipValidation: true }), editorInterface: { formFactor: "desktop", userAgent: { isMobileDevice: false } }, props: { UIOptions: { canvasActions: {} } } }, "shortcut app") as unknown as AppClassProperties;
  const aliases: Record<string, string> = { space: " ", left: "ArrowLeft", right: "ArrowRight", up: "ArrowUp", down: "ArrowDown", escape: "Escape", enter: "Enter", backspace: "Backspace", delete: "Delete", tab: "Tab", home: "Home", end: "End" };
  const normalizedKey = aliases[key.key.toLowerCase()] ?? key.key;
  // Source zoom shortcuts test physical Digit codes. Linux key events report Shift+1 as "!" with Shift
  // consumed, so recover the digit key from its US-layout symbol.
  const shiftedDigit = normalizedKey.length === 1 ? SHIFTED_DIGITS.indexOf(normalizedKey) : -1;
  const digit = /^\d$/.test(normalizedKey) ? normalizedKey : shiftedDigit >= 0 ? String(shiftedDigit) : null;
  const code = digit !== null ? `Digit${digit}` : normalizedKey.length === 1 ? `Key${normalizedKey.toUpperCase()}` : normalizedKey;
  const event = { key: normalizedKey, code, ctrlKey: !!key.ctrl, metaKey: false, shiftKey: !!key.shift || shiftedDigit >= 0, altKey: !!key.alt, repeat: false, target: shortcutTarget } as unknown as KeyboardEvent;
  const matches = (await registry()).filter(action => !nativeSurfaces[action.name] && action.keyTest && (!input.appState.viewModeEnabled || action.viewMode === true) && action.keyTest(event, input.appState, syncInvalidIndices(input.elements), app));
  if (matches.length === 1) return { action: matches[0]!.name };
  if (!key.ctrl && !key.alt) {
    const tool = findShapeByKey(key.key, app, !!key.shift);
    if (tool) return { tool };
  }
  return null;
}

type ActionInput = {
  elements: ExcalidrawElement[];
  appState: AppState;
  files: BinaryFiles;
  sideUi?: SideUi;
};

/** Unsupported host operations throw before the caller commits the document. */
export async function performAction(name: string, data: unknown, input: ActionInput, session = new NativeActionSession()) {
  const dataSchema = actionDataSchemas[name];
  if (dataSchema) {
    const parsed = dataSchema.safeParse(data);
    if (!parsed.success) throw new EngineError("INVALID_ACTION_DATA", `${name}: ${parsed.error.message}`);
    data = parsed.data;
  }
  return performUpstreamAction(name, data, input, session);
}

/** Only presentation adapters can request the source's noncommitting hover branch. */
export async function performFontPreview(fontFamily: z.infer<typeof fontFamilySchema>, input: ActionInput) {
  return performUpstreamAction("changeFontFamily", { currentHoveredFontFamily: fontFamily }, input, new NativeActionSession());
}

async function performUpstreamAction(name: string, data: unknown, input: ActionInput, session: NativeActionSession) {
  if (nativeSurfaces[name]) throw new EngineError("NATIVE_EFFECT_REQUIRED", `Action ${name} requires the native ${nativeSurfaces[name]}.`);
  const action = (await registry()).find(action => action.name === name);
  if (!action && name !== "changeElementType") throw new EngineError("ACTION_NOT_FOUND", `No upstream action named ${name}`);
  const scene = new Scene(input.elements, { skipValidation: true });
  let state = input.appState;
  let stateChanged = false;
  let captureRequested = false;
  const environment = renderEnvironment();
  const imageCache = new Map();
  const editorInterface = { formFactor: "desktop", userAgent: { isMobileDevice: false, isTouchScreen: false } };
  const host = strictHost({}, "app.host");
  const props = strictHost({
    UIOptions: { canvasActions, tools: { image: true } },
    onDuplicate: undefined, onThemeChange: undefined, onLinkOpen: undefined,
    ownerDocument: { fonts: nativeFontFaceSet },
  }, "app.props");
  const values = session.values;
  Object.assign(values, {
    scene, props, host, editorInterface, imageCache, fonts: nativeFonts, renderEnvironment: environment, wrap: session.wrap, duplicate: session.duplicate, text: session.text,
    dismissLinearEditor: () => {
      if (state.selectedLinearElement?.isEditing) { state = { ...state, selectedLinearElement: { ...state.selectedLinearElement, isEditing: false } }; stateChanged = true; }
    },
    files: input.files,
    viewport: strictHost({
      ...nativeViewport(state.width, input.sideUi),
      getOffsets: () => ({ offsetLeft: state.offsetLeft, offsetTop: state.offsetTop }),
      getSize: () => ({ width: state.width, height: state.height }),
    }, "app.viewport"),
    focusContainer: () => { state = { ...state, openDialog: null }; stateChanged = true; },
    excalidrawContainerValue: { container: null },
    isNavigationEnabled: () => true,
    isDefaultUIEnabled: () => true,
    requestUnfollow: () => {
      if (state.collaborators.size) throw new EngineError("NATIVE_EFFECT_REQUIRED", "Remote collaborator navigation is unavailable in the native host.");
    },
    scheduleCapture: () => { captureRequested = true; },
    setState: (update: Partial<AppState> | ((previous: AppState) => Partial<AppState> | null)) => {
      const next = typeof update === "function" ? update(state) : update;
      if (next) { state = { ...state, ...next }; stateChanged = true; }
    },
    cursor: {
      applyForTool: (tool: AppState["activeTool"]) => { state = { ...state, activeTool: tool }; stateChanged = true; },
    },
    drawShape: session.drawShape,
    getEffectiveGridSize: () => state.gridModeEnabled ? state.gridSize : null,
    isToolLocked: () => state.activeTool.locked,
    getAppState: () => state,
    getSceneElements: () => scene.getNonDeletedElements(),
    getSceneElementsIncludingDeleted: () => scene.getElementsIncludingDeleted(),
    getFiles: () => input.files,
  });
  Object.defineProperty(values, "state", { get: () => state, enumerable: true, configurable: true });
  const app = session.app;
  let result: ActionResult;
  try {
    if (name === "changeElementType") {
      const value = z.object({ type: z.enum(["rectangle", "diamond", "ellipse", "line", "sharpArrow", "curvedArrow", "elbowArrow"]) }).parse(data);
      const conversionType = getConversionTypeFromElements(scene.getSelectedElements(state));
      const applied = convertElementTypes(app as unknown as Parameters<typeof convertElementTypes>[0], { conversionType, nextType: value.type });
      result = applied ? { elements: scene.getElementsIncludingDeleted(), appState: state, captureUpdate: "IMMEDIATELY" } : false;
    } else result = await action!.perform(syncInvalidIndices(input.elements), state, data, app);
  } catch (error) {
    if (error instanceof EngineError) throw error;
    throw new EngineError("ACTION_FAILED", `${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (result === false) return { applied: false } as const;
  const elements = result.elements ? [...result.elements] : [...scene.getElementsIncludingDeleted()];
  for (const element of elements) {
    const valid = actionElementSchema.safeParse(element);
    if (!valid.success) throw new EngineError("INVALID_ACTION_RESULT", `${name} produced invalid element ${element.id}: ${valid.error.message}`);
  }
  const nextState = { ...(stateChanged ? state : input.appState), ...result.appState };
  const style = elementFieldsSchema.safeParse({ strokeColor: nextState.currentItemStrokeColor, backgroundColor: nextState.currentItemBackgroundColor, fillStyle: nextState.currentItemFillStyle, strokeStyle: nextState.currentItemStrokeStyle, roughness: nextState.currentItemRoughness, opacity: nextState.currentItemOpacity, fontSize: nextState.currentItemFontSize, fontFamily: nextState.currentItemFontFamily, textAlign: nextState.currentItemTextAlign });
  if (!style.success || !["thin", "medium", "bold"].includes(nextState.currentItemStrokeWidthKey) || !["light", "dark"].includes(nextState.theme)) throw new EngineError("INVALID_ACTION_RESULT", `${name} produced invalid editor properties`);
  structuredClone(nextState);
  if (![nextState.zoom.value, nextState.scrollX, nextState.scrollY, nextState.width, nextState.height].every(Number.isFinite) || nextState.zoom.value < 0.05 || nextState.zoom.value > 30 || nextState.width <= 0 || nextState.height <= 0) throw new EngineError("INVALID_ACTION_RESULT", `${name} produced invalid viewport coordinates`);
  return {
    applied: true, elements,
    hasElementResult: result.elements !== undefined,
    appState: nextState,
    files: result.files ? result.replaceFiles ? result.files : { ...input.files, ...result.files } : input.files,
    captureUpdate: result.captureUpdate,
    captureRequested,
  } as const;
}

function strictHost(values: Record<string, unknown>, path: string) {
  return new Proxy(values, {
    get(target, property) {
      if (typeof property === "symbol") return undefined;
      if (property in target) return target[property];
      throw new EngineError("NATIVE_EFFECT_REQUIRED", `Upstream action requires ${path}.${property}; this native host operation has not been implemented.`);
    },
  });
}
