import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { NativeActionSession, actionManifest, performAction } from "./actions";
import { loadImage } from "@napi-rs/canvas";
import { EngineError, editableDocumentPath, commandManifest, commandSchemas, tools, elementFieldsSchema, parseParams, type Method, type Params } from "./protocol";
import { exportDocument, importDocument, parseDocument, importLibrary, serializeDocument, type SceneDocument } from "./files";
import { documentBackground, renderLayers } from "./render";
import {
  Scene, convertToExcalidrawElements, newElementWith, duplicateElement,
  getCommonBounds, getDefaultAppState, alignElements, distributeElements,
  syncInvalidIndices, syncMovedIndices, updateBoundElements,
  fixBindingsAfterDeletion, fixDuplicatedBindingsAfterDuplication,
  redrawTextBoundingBox, hitElementItself, pointFrom,
  bindBindingElementToFixedPoint, isBindableElement, isArrowElement, isNonDeletedElement, isLinearElement, LinearElementEditor, transformElements, bindOrUnbindBindingElement, renderEnvironment, getTransformHandles, computeBucketFillPolygon, isRestylableFill, getElementLineSegments, convertToShape, cropElement, getUncroppedImageElement,
} from "./upstream";
import { selectGroupsForSelectedElements } from "@excalidraw/excalidraw/components/App.selection";
import { getLassoSelectedElementIds } from "@excalidraw/excalidraw/lasso/utils";
import { SnapCache, getReferenceSnapPoints, getVisibleGaps, snapDraggedElements, snapNewElement, snapResizingElements, type SnapLine } from "@excalidraw/excalidraw/snapping";
import type { AppClassProperties, NullableGridSize } from "@excalidraw/excalidraw/types";
import type { AppState, ElementUpdate, ExcalidrawElement, ExcalidrawElementSkeleton, FileId } from "./upstream";

export type EditorUi = {
  width: number; height: number; tool: string; selectedIds: string[]; zoom: number; scrollX: number; scrollY: number;
  fullscreen: boolean; commandPaletteOpen: boolean; zenMode: boolean; viewMode: boolean; statsOpen: boolean; searchOpen: boolean; shortcutsOpen: boolean; hyperlinkOpen: boolean; shapeSwitchOpen: boolean;
  theme: "light" | "dark"; gridSize: number | null; style: Record<string, unknown>;
  snapLines?: SnapLine[]; lassoPath?: [number, number][]; marquee?: [number, number, number, number]; editingTextId?: string; textSessionId?: string; textCaret?: number; textSelection?: [number, number];
};
type SavedState = { document: SceneDocument; ui: EditorUi };
type LibraryItem = { id: string; name: string; elements: ExcalidrawElement[]; created: number };
type Gesture = { before: SavedState; x: number; y: number; ids: string[]; kind: "move" | "create" | "marquee" | "erase" | "resize" | "rotate" | "vertex" | "lasso" | "bucket" | "crop"; draftId?: string; originals?: ExcalidrawElement[]; corner?: number; pointIndex?: number; handle?: Parameters<typeof transformElements>[1]; points?: [number, number][] };
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const clone = <T>(value: T): T => structuredClone(value);
const contentMethods = new Set(["create_elements", "update_elements", "delete_elements", "cut", "paste", "bucket_fill", "crop_image", "uncrop_image", "connect", "add_text", "duplicate", "group", "ungroup", "align", "distribute", "reorder", "lock", "unlock", "set_style", "library_add", "library_remove", "library_insert", "batch"]);
const validMethods = new Set(Object.keys(commandSchemas));

export class DocumentStore {
  document: SceneDocument;
  ui: EditorUi;
  revision = 0;
  filePath: string | null = null;
  dirty = false;
  persistenceError: string | null = null;
  private undoStack: SavedState[] = [];
  private redoStack: SavedState[] = [];
  private gesture: Gesture | null = null;
  private clipboard: ExcalidrawElement[] = [];
  private readonly imageSizes = new Map<string, { width: number; height: number }>();
  private textClipboard = "";
  private snappingReady = false;
  private selectionKey: string | null = null;
  private selectedElementIds: AppState["selectedElementIds"] = {};
  private diskHash: string | null = null;
  private savedHash: string;
  private rendered: { revision: number; layers: Awaited<ReturnType<typeof renderLayers>> } | null = null;
  private readonly actionSession = new NativeActionSession();
  private textSession: { id: string; elementId: string; before: SavedState } | null = null;
  constructor(document?: SceneDocument) {
    this.document = document ?? { type: "excalidraw", version: 2, source: "cutboard-native", elements: [], appState: {}, files: {} };
    this.ui = {
      width: 1280, height: 800, tool: "selection", selectedIds: [], zoom: this.document.appState.zoom?.value ?? 1, scrollX: this.document.appState.scrollX ?? 0, scrollY: this.document.appState.scrollY ?? 0,
      fullscreen: false, commandPaletteOpen: false, zenMode: !!this.document.appState.zenModeEnabled, viewMode: !!this.document.appState.viewModeEnabled, statsOpen: false, searchOpen: false, shortcutsOpen: false, hyperlinkOpen: false, shapeSwitchOpen: false,
      theme: this.document.appState.theme === "dark" ? "dark" : "light", gridSize: this.document.appState.gridModeEnabled ? this.document.appState.gridSize ?? 20 : null,
      style: { strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "hachure", strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100, fontSize: 20, fontFamily: 5, textAlign: "left" },
    };
    this.savedHash = this.documentHash();
  }
  static async open(path: string) {
    let body: string | null = null;
    try { body = await readFile(path, "utf8"); }
    catch (error) { if (!isMissing(error)) throw error; }
    const store = new DocumentStore(body === null ? undefined : await importDocument(path));
    store.filePath = editableDocumentPath(path);
    store.diskHash = body === null || store.filePath !== resolve(path) ? null : hash(body);
    return store;
  }
  private capture(): SavedState { return { document: clone(this.document), ui: clone(this.ui) }; }
  private restore(state: SavedState) { this.document = clone(state.document); this.ui = clone(state.ui); this.selectionKey = null; }
  private documentHash(document = this.document) {
    const { elements, appState, files, ...extras } = document;
    return hash(serializeDocument(elements, { ...getDefaultAppState(), ...appState }, files, extras));
  }
  private restoreHistory(state: SavedState) {
    const { zoom, scrollX, scrollY, width, height, theme, style, tool } = this.ui;
    this.restore(state);
    Object.assign(this.ui, { zoom, scrollX, scrollY, width, height, theme, style, tool });
  }
  private remember(before: SavedState) {
    this.undoStack.push(before);
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack = [];
  }
  private refreshDirty() { this.dirty = this.documentHash() !== this.savedHash; }
  private scene() { return new Scene(this.document.elements, { skipValidation: true }); }
  private appState(): AppState {
    const state = { ...getDefaultAppState(), ...this.document.appState };
    const style = elementFieldsSchema.parse(this.ui.style);
    const key = [...this.ui.selectedIds].sort().join("\0");
    if (key !== this.selectionKey) { this.selectionKey = key; this.selectedElementIds = Object.fromEntries(this.ui.selectedIds.map(id => [id, true])); }
    const groupState = selectGroupsForSelectedElements({ selectedElementIds: this.selectedElementIds, editingGroupId: state.editingGroupId }, this.document.elements.filter(isNonDeletedElement), { ...state, zoom: { value: this.ui.zoom }, width: this.ui.width, height: this.ui.height, offsetLeft: 0, offsetTop: 0, selectedElementIds: this.selectedElementIds } as AppState, null);
    this.selectedElementIds = groupState.selectedElementIds;
    const selected = this.document.elements.find(el => this.ui.selectedIds.length === 1 && el.id === this.ui.selectedIds[0]);
    const selectedLinearElement = selected && isLinearElement(selected) && isNonDeletedElement(selected) ? state.selectedLinearElement?.elementId === selected.id ? state.selectedLinearElement : new LinearElementEditor(selected, new Map(this.document.elements.map(el => [el.id, el]))) : null;
    return { ...state, width: this.ui.width, height: this.ui.height, offsetLeft: 0, offsetTop: 0, theme: this.ui.theme, activeTool: { ...state.activeTool, type: this.ui.tool }, zoom: { value: this.ui.zoom }, ...groupState, selectedLinearElement, gridSize: this.ui.gridSize ?? state.gridSize ?? 20, gridModeEnabled: this.ui.gridSize !== null,
      currentItemStrokeColor: style.strokeColor ?? state.currentItemStrokeColor, currentItemBackgroundColor: style.backgroundColor ?? state.currentItemBackgroundColor,
      currentItemFillStyle: style.fillStyle ?? state.currentItemFillStyle, currentItemStrokeWidthKey: style.strokeWidth !== undefined ? style.strokeWidth <= 1 ? "thin" : style.strokeWidth <= 2 ? "medium" : "bold" : state.currentItemStrokeWidthKey,
      currentItemRoughness: style.roughness ?? state.currentItemRoughness, currentItemOpacity: style.opacity ?? state.currentItemOpacity,
      currentItemStrokeStyle: style.strokeStyle ?? state.currentItemStrokeStyle, currentItemStartArrowhead: state.currentItemStartArrowhead,
      currentItemEndArrowhead: state.currentItemEndArrowhead,
      currentItemFontFamily: style.fontFamily ?? state.currentItemFontFamily, currentItemFontSize: style.fontSize ?? state.currentItemFontSize, currentItemTextAlign: style.textAlign ?? state.currentItemTextAlign,
      currentItemRoundness: style.roundness === "round" || style.roundness && typeof style.roundness === "object" ? "round" : "sharp",
    } as AppState;
  }
  private install(scene: Scene) { this.document.elements = [...scene.getElementsIncludingDeleted()]; }
  private selected(ids?: string[], includeBound = true) {
    const wanted = new Set(ids ?? this.ui.selectedIds);
    for (const id of wanted) if (!this.document.elements.some(el => el.id === id && !el.isDeleted)) throw new EngineError("NOT_FOUND", `Unknown element: ${id}`);
    return this.document.elements.filter(el => !el.isDeleted && (wanted.has(el.id) || includeBound && "containerId" in el && el.containerId !== null && wanted.has(el.containerId)));
  }
  private require(id: string) {
    const element = this.document.elements.find(el => el.id === id && !el.isDeleted);
    if (!element) throw new EngineError("NOT_FOUND", `Unknown element: ${id}`);
    return element;
  }
  private patch(id: string, fields: Record<string, unknown>, updateBindings = true) {
    const el = this.require(id);
    const parsed = elementFieldsSchema.safeParse(fields);
    if (!parsed.success) throw new EngineError("INVALID_PARAMS", parsed.error.message);
    if ("id" in fields || "type" in fields || "index" in fields) throw new EngineError("INVALID_PARAMS", "Element id, type, and index cannot be patched; use create or reorder.");
    if (el.type === "text" && typeof parsed.data.text === "string" && parsed.data.originalText === undefined) parsed.data.originalText = parsed.data.text;
    const scene = this.scene();
    const next = scene.mutateElement(el, parsed.data as ElementUpdate<ExcalidrawElement>);
    if (next.type === "text") {
      redrawTextBoundingBox(next, next.containerId ? scene.getNonDeletedElementsMap().get(next.containerId) ?? null : null, scene);
    }
    if (updateBindings && isNonDeletedElement(next)) updateBoundElements(next, scene);
    this.install(scene);
  }
  private create(fragments: Record<string, unknown>[]) {
    const knownIds = new Set(this.document.elements.map(el => el.id));
    const skeletons = fragments.map(fragment => {
      const { arrowType, ...style } = this.ui.style;
      const roundness = fragment.roundness !== undefined ? fragment.roundness : fragment.type === "arrow" && arrowType === "sharp" ? null : style.roundness === "round" ? { type: fragment.type === "rectangle" ? 3 : 2 } : style.roundness === "sharp" ? null : style.roundness;
      const fields = elementFieldsSchema.safeParse({ ...style, ...(roundness !== undefined ? { roundness } : {}), ...(fragment.type === "arrow" && arrowType ? { elbowed: arrowType === "elbow", roundness: arrowType === "round" ? { type: 2 } : null } : {}), ...fragment });
      if (!fields.success) throw new EngineError("INVALID_PARAMS", fields.error.message);
      if (!fields.data.type) throw new EngineError("INVALID_PARAMS", "Each element needs a type.");
      if (fields.data.type === "text" && typeof fields.data.text !== "string") throw new EngineError("INVALID_PARAMS", "Text elements need text.");
      if (fields.data.type === "image" && typeof fields.data.fileId !== "string") throw new EngineError("INVALID_PARAMS", "Image elements need a fileId. Import an image first.");
      const id = fields.data.id ?? randomUUID();
      if (knownIds.has(id)) throw new EngineError("DUPLICATE_ID", `Element id already exists: ${id}`);
      knownIds.add(id);
      return { x: 0, y: 0, ...fields.data, id };
    });
    const elements = convertToExcalidrawElements(skeletons as ExcalidrawElementSkeleton[], { regenerateIds: false });
    if (elements.length < fragments.length) throw new EngineError("INVALID_PARAMS", "Upstream could not construct every requested element.");
    for (const el of elements) {
      const raw = skeletons.find(item => item.id === el.id);
      if (raw) for (const [key, value] of Object.entries(raw)) if (!(key in el)) Reflect.set(el, key, value);
    }
    this.document.elements = [...this.document.elements, ...elements];
    syncInvalidIndices(this.document.elements);
    this.ui.selectedIds = elements.filter(el => !("containerId" in el && el.containerId)).map(el => el.id);
    return elements.map(el => el.id);
  }
  private duplicate(ids: string[] | undefined, dx: number, dy: number) {
    const originals = this.selected(ids);
    const groupMap = new Map<string, string>();
    const mapping = new Map<string, string>();
    const copies = originals.map(el => {
      const copy = duplicateElement(null, groupMap, el);
      mapping.set(el.id, copy.id);
      return newElementWith(copy, { x: copy.x + dx, y: copy.y + dy });
    });
    this.document.elements.push(...copies);
    const scene = this.scene();
    fixDuplicatedBindingsAfterDuplication(copies, mapping, scene.getNonDeletedElementsMap());
    this.install(scene);
    syncInvalidIndices(this.document.elements);
    this.ui.selectedIds = copies.filter(el => !("containerId" in el && el.containerId)).map(el => el.id);
    return this.ui.selectedIds;
  }
  private library(): LibraryItem[] {
    const items = this.document.cutboardLibrary;
    return Array.isArray(items) ? items as LibraryItem[] : [];
  }
  private async insertImage(bytes: Buffer, mimeType: string, position: { x: number; y: number; width?: number }) {
    if (bytes.length > 32 * 1024 * 1024) throw new EngineError("INVALID_PARAMS", "Image must be at most 32 MiB.");
    const image = await loadImage(bytes).catch(error => { throw new EngineError("INVALID_IMAGE", `Cannot decode image: ${error instanceof Error ? error.message : String(error)}`); });
    const before = this.capture();
    const id = createHash("sha256").update(bytes).digest("hex") as FileId;
    const width = position.width ?? Math.min(image.width, 1024);
    try {
      this.document.files = { ...this.document.files, [id]: { id, mimeType, dataURL: `data:${mimeType};base64,${bytes.toString("base64")}`, created: Date.now() } } as typeof this.document.files;
      const ids = this.create([{ type: "image", x: position.x, y: position.y, width, height: width * image.height / image.width, fileId: id, status: "saved", scale: [1, 1] }]);
      this.imageSizes.set(id, { width: image.width, height: image.height });
      this.remember(before); this.revision++; this.refreshDirty();
      return { ids, fileId: id, revision: this.revision };
    } catch (error) { this.restore(before); throw error; }
  }
  private hit(x: number, y: number) {
    const elementsMap = new Map(this.document.elements.map(el => [el.id, el]));
    return [...this.document.elements].reverse().find(el => !el.isDeleted && !el.locked && hitElementItself({ element: el, elementsMap, point: pointFrom(x, y), threshold: 8 / this.ui.zoom, overrideShouldTestInside: true }));
  }
  private snapping(p: Params<"ui.pointer">, selected: ExcalidrawElement[]) {
    const state = this.appState();
    const values: Record<string, unknown> = { state, props: { gridModeEnabled: undefined } };
    const app = new Proxy(values, { get(target, key) {
      if (typeof key === "string" && key in target) return target[key];
      throw new EngineError("UPSTREAM_HOST_CHANGED", `Snapping requires a new host property: ${String(key)}`);
    } }) as unknown as AppClassProperties;
    const event = { ctrlKey: !!p.ctrl, metaKey: !!p.ctrl, shiftKey: !!p.shift, altKey: !!p.alt };
    if (!this.snappingReady && (state.objectsSnapModeEnabled || p.ctrl)) {
      const scene = this.scene(), live = scene.getNonDeletedElements(), map = scene.getNonDeletedElementsMap();
      const targets = selected.filter(isNonDeletedElement);
      SnapCache.setReferenceSnapPoints(getReferenceSnapPoints(live, targets, state, map));
      SnapCache.setVisibleGaps(getVisibleGaps(live, targets, state, map));
      this.snappingReady = true;
    }
    return { app, event };
  }
  private selectionHandles() {
    if (this.ui.selectedIds.length !== 1) return [];
    const el = this.document.elements.find(el => el.id === this.ui.selectedIds[0] && !el.isDeleted);
    if (!el) return [];
    const map = new Map(this.document.elements.map(item => [item.id, item]));
    return Object.entries(getTransformHandles(el, this.appState().zoom, map, "mouse", {})).flatMap(([kind, bounds]) => bounds ? [{ kind: kind as Exclude<Parameters<typeof transformElements>[1], false>, x: bounds[0], y: bounds[1], width: bounds[2], height: bounds[3] }] : []);
  }
  private linearPoints() {
    if (this.ui.selectedIds.length !== 1) return [];
    const el = this.document.elements.find(el => el.id === this.ui.selectedIds[0] && !el.isDeleted);
    if (!el || !isLinearElement(el)) return [];
    const map = new Map(this.document.elements.map(item => [item.id, item]));
    return el.points.flatMap((_, index) => {
      if (!LinearElementEditor.isPointHandle(el, index)) return [];
      const point = LinearElementEditor.getPointAtIndexGlobalCoordinates(el, index, map);
      return [{ index, x: point[0], y: point[1] }];
    });
  }
  async snapshot(sinceRevision?: number, cloneDocument = true) {
    if (sinceRevision === this.revision) return { revision: this.revision, unchanged: true };
    if (!this.rendered || this.rendered.revision !== this.revision) this.rendered = { revision: this.revision, layers: await renderLayers(this.document.elements.filter(el => el.id !== this.textSession?.elementId), { ...this.document.appState, theme: this.ui.theme }, this.document.files) };
    return { enginePid: process.pid, revision: this.revision, document: cloneDocument ? clone(this.document) : this.document, ui: { ...clone(this.ui), handles: this.selectionHandles(), linearPoints: this.linearPoints(), background: documentBackground({ ...this.document.appState, theme: this.ui.theme }) }, layers: this.rendered.layers, filePath: this.filePath, dirty: this.dirty, persistenceError: this.persistenceError, canUndo: this.undoStack.length > 0, canRedo: this.redoStack.length > 0 };
  }
  async execute(methodName: string, input: unknown = {}): Promise<unknown> {
    if (!validMethods.has(methodName)) throw new EngineError("METHOD_NOT_FOUND", `Unknown command: ${methodName}`);
    const method = methodName as Method;
    const params = parseParams(method, input);
    if (params.expectedRevision !== undefined && params.expectedRevision !== this.revision) throw new EngineError("REVISION_CONFLICT", `Expected revision ${params.expectedRevision}, current revision is ${this.revision}`);
    const preserveInteraction = ["ping", "commands", "get_actions", "get_tools", "get_stats", "search", "set_interface", "subscribe", "get_state", "get_scene", "get_selection", "library_get", "export_file", "library_export", "ui.key", "ui.pointer", "set_viewport", "ui.scroll", "begin_text_edit", "update_text", "finish_text_edit"].includes(method);
    if (this.textSession && !preserveInteraction) throw new EngineError("BUSY", `Text element ${this.textSession.elementId} is being edited. Finish or cancel that text session before editing the document.`);
    if (!preserveInteraction) this.finishGesture();
    switch (method) {
      case "ping": return { ready: true, enginePid: process.pid, filePath: this.filePath, revision: this.revision };
      case "commands": return { commands: commandManifest() };
      case "get_actions": return { actions: await actionManifest({ elements: this.document.elements, appState: this.appState(), files: this.document.files }) };
      case "run_action": {
        const p = parseParams("run_action", input);
        if (p.name === "toggleFullScreen" || p.name === "commandPalette" || p.name === "elementStats") {
          if (p.name === "toggleFullScreen") this.ui.fullscreen = !this.ui.fullscreen;
          if (p.name === "commandPalette") this.ui.commandPaletteOpen = !this.ui.commandPaletteOpen;
          if (p.name === "elementStats") this.ui.statsOpen = true;
          this.revision++; return { applied: true, source: "native", revision: this.revision };
        }
        if (p.name === "copyElementLink") {
          if (!this.filePath) throw new EngineError("NEEDS_PATH", "Save the drawing before copying a deep link.");
          const { getLinkIdAndTypeFromSelection } = await import("@excalidraw/element");
          const target = getLinkIdAndTypeFromSelection(this.selected(undefined, false), this.appState());
          if (!target) throw new EngineError("INVALID_PARAMS", "Select an element or group first.");
          const link = new URL("cutboard-native://element"); link.searchParams.set("document", this.filePath); link.searchParams.set("id", target.id); link.searchParams.set("type", target.type);
          return { text: link.toString(), revision: this.revision, source: "native" };
        }
        if (p.name === "toggleShapeSwitch") {
          this.ui.shapeSwitchOpen = !this.ui.shapeSwitchOpen; this.revision++;
          return { applied: true, revision: this.revision, source: "native" };
        }
        if (p.name === "copyText") {
          const { getTextFromElements } = await import("@excalidraw/element");
          return { text: getTextFromElements(this.selected()), revision: this.revision, source: "native" };
        }
        if (["copyAsSvg", "copyAsPng"].includes(p.name)) {
          const format = p.name === "copyAsSvg" ? "svg" : "png";
          const result = await exportDocument({ elements: this.selected(), appState: this.document.appState, files: this.document.files, format });
          return { ...result, clipboard: { mimeType: result.mimeType, data: result.data, encoding: format === "png" ? "base64" : "utf8" }, revision: this.revision };
        }
        const native = ({ undo: "undo", redo: "redo", elementStats: "get_stats", copy: "copy", cut: "cut", paste: "paste", saveToActiveFile: "save", saveFileToDisk: "save", loadScene: "import_file", addToLibrary: "library_add" } as Record<string, string>)[p.name];
        if (native) return this.execute(native, p.data ?? {});
        const before = this.capture();
        try {
          const result = await performAction(p.name, p.data, { elements: this.document.elements, appState: this.appState(), files: this.document.files }, this.actionSession);
          if (!result.applied) return { applied: false, revision: this.revision };
          this.document.elements = result.elements; this.document.appState = result.appState; this.document.files = result.files;
          const state = result.appState;
          this.ui.selectedIds = this.document.elements.filter(el => !el.isDeleted && state.selectedElementIds[el.id] && !("containerId" in el && el.containerId)).map(el => el.id);
          this.selectedElementIds = state.selectedElementIds; this.selectionKey = [...this.ui.selectedIds].sort().join("\0");
          this.ui.zenMode = state.zenModeEnabled; this.ui.viewMode = state.viewModeEnabled;
          this.ui.statsOpen = !!state.stats.open; this.ui.searchOpen = state.openSidebar?.tab === "search";
          this.ui.shortcutsOpen = state.openDialog?.name === "help"; this.ui.hyperlinkOpen = state.showHyperlinkPopup === "editor";
          this.ui.theme = state.theme; this.ui.zoom = state.zoom.value; this.ui.scrollX = state.scrollX; this.ui.scrollY = state.scrollY; this.ui.gridSize = state.gridModeEnabled ? state.gridSize : null;
          this.ui.tool = state.activeTool.type;
          this.ui.style = { ...this.ui.style, strokeColor: state.currentItemStrokeColor, backgroundColor: state.currentItemBackgroundColor, fillStyle: state.currentItemFillStyle, strokeWidth: (await import("@excalidraw/common")).getStrokeWidthByKey("rectangle", state.currentItemStrokeWidthKey), strokeStyle: state.currentItemStrokeStyle, roughness: state.currentItemRoughness, opacity: state.currentItemOpacity, fontSize: state.currentItemFontSize, fontFamily: state.currentItemFontFamily, textAlign: state.currentItemTextAlign, startArrowhead: state.currentItemStartArrowhead, endArrowhead: state.currentItemEndArrowhead, arrowType: state.currentItemArrowType, roundness: state.currentItemRoundness };
          if (result.captureUpdate !== "NEVER" && this.documentHash(before.document) !== this.documentHash()) this.remember(before);
          this.revision++; this.refreshDirty();
          return { applied: true, revision: this.revision };
        } catch (error) { this.restore(before); throw error; }
      }
      case "get_stats": {
        const { documentStats } = await import("./query");
        return { ...documentStats(this.document.elements, this.document.files, parseParams("get_stats", input).ids ?? this.ui.selectedIds), revision: this.revision };
      }
      case "search": {
        const { searchDocument } = await import("./query"); const p = parseParams("search", input);
        return searchDocument(this.document.elements, p.query, p.caseSensitive);
      }
      case "get_tools": return { tools: tools.map(type => ({ type, label: type === "stickynote" ? "Sticky note" : type === "bucketfill" ? "Bucket fill" : type === "autoshape" ? "Auto shape" : type[0]!.toUpperCase() + type.slice(1) })) };
      case "subscribe": return this.snapshot();
      case "get_state": return this.snapshot(parseParams("get_state", input).sinceRevision);
      case "get_selection": return { ids: [...this.ui.selectedIds], elements: clone(this.selected()) };
      case "get_scene": {
        const p = parseParams("get_scene", input);
        return { revision: this.revision, elements: clone(this.document.elements.filter(el => (p.includeDeleted || !el.isDeleted) && (!p.ids || p.ids.includes(el.id)) && (!p.type || p.type === el.type))), appState: clone(this.document.appState), files: clone(this.document.files) };
      }
      case "begin_text_edit": {
        const p = parseParams("begin_text_edit", input);
        if (this.textSession) return { sessionId: this.textSession.id, elementId: this.textSession.elementId, text: this.textContent(this.textSession.elementId), revision: this.revision };
        const before = this.capture();
        const target = p.id ? this.require(p.id) : null;
        let id = target?.type === "text" ? target.id : target?.boundElements?.find(item => item.type === "text")?.id;
        if (!id) { const result = this.apply("add_text", { text: "", x: p.x, y: p.y, style: p.style, containerId: target?.id }) as { ids: string[] }; id = result.ids[0]!; }
        this.startTextSession(id, before); this.revision++; this.refreshDirty();
        return { sessionId: this.textSession!.id, elementId: id, text: this.textContent(id), revision: this.revision };
      }
      case "update_text": {
        const p = parseParams("update_text", input);
        if (!this.textSession || this.textSession.id !== p.sessionId) throw new EngineError("TEXT_SESSION_CONFLICT", "This text edit session has ended or changed.");
        this.patch(this.textSession.elementId, { text: p.text, originalText: p.text });
        this.revision++; this.refreshDirty();
        return { sessionId: p.sessionId, elementId: this.textSession.elementId, revision: this.revision };
      }
      case "finish_text_edit": {
        const p = parseParams("finish_text_edit", input);
        if (!this.textSession || this.textSession.id !== p.sessionId) throw new EngineError("TEXT_SESSION_CONFLICT", "This text edit session has ended or changed.");
        const elementId = this.textSession.elementId;
        if (p.cancel) { const before = this.textSession.before; this.textSession = null; this.restore(before); }
        else this.commitText();
        this.revision++; this.refreshDirty();
        return { elementId, revision: this.revision, canceled: !!p.cancel };
      }
      case "add_image": {
        const p = parseParams("add_image", input);
        const mime = ({ ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".svg": "image/svg+xml", ".avif": "image/avif" } as Record<string, string>)[extname(p.path).toLowerCase()];
        if (!mime) throw new EngineError("INVALID_PARAMS", "Unsupported image extension.");
        return this.insertImage(await readFile(p.path), mime, p);
      }
      case "paste_image": {
        const p = parseParams("paste_image", input);
        return this.insertImage(Buffer.from(p.data, "base64"), p.mimeType, p);
      }
      case "save": return this.save(parseParams("save", input));
      case "export_file": {
        const p = parseParams("export_file", input);
        const { elements, appState, files, ...extras } = this.document;
        return exportDocument({ elements: p.ids ? this.selected(p.ids) : elements, appState, files, extras, format: p.format, path: p.path });
      }
      case "import_file": {
        const p = parseParams("import_file", input);
        const next = await importDocument(p.path);
        const diskHash = hash(await readFile(p.path, "utf8"));
        this.document = next; this.filePath = editableDocumentPath(p.path); this.diskHash = this.filePath === resolve(p.path) ? diskHash : null;
        this.ui.selectedIds = []; this.undoStack = []; this.redoStack = [];
        this.savedHash = this.documentHash(); this.dirty = false; this.persistenceError = null; this.revision++;
        return { filePath: this.filePath, revision: this.revision, count: next.elements.length };
      }
      case "library_get": return { items: clone(this.library()) };
      case "library_import": {
        const p = parseParams("library_import", input);
        const imported = await importLibrary(p.path);
        const before = this.capture();
        const items = imported.map(item => ({ ...item, id: randomUUID(), name: "Imported", elements: [...item.elements] }));
        this.document.cutboardLibrary = [...this.library(), ...items]; this.remember(before); this.revision++; this.refreshDirty();
        return { count: items.length };
      }
      case "library_export": {
        const p = parseParams("library_export", input);
        await atomicWrite(resolve(p.path), JSON.stringify({ type: "excalidrawlib", version: 2, source: "cutboard-native", libraryItems: this.library().map(item => ({ ...item, status: "unpublished" })) }, null, 2));
        return { path: resolve(p.path), count: this.library().length };
      }
    }
    const before = this.capture();
    const beforeHash = this.documentHash();
    const beforeUi = JSON.stringify(this.ui);
    try {
      let result: unknown;
      if (method === "ui.pointer") {
        const croppingId = this.document.appState.croppingElementId;
        const image = croppingId ? this.document.elements.find(el => el.id === croppingId) : undefined;
        if (image?.type === "image" && image.fileId && !this.imageSizes.has(image.fileId)) {
          const file = this.document.files[image.fileId];
          if (!file) throw new EngineError("NOT_FOUND", "The image source is missing.");
          const decoded = await loadImage(file.dataURL); this.imageSizes.set(image.fileId, { width: decoded.width, height: decoded.height });
        }
        result = this.pointer(parseParams("ui.pointer", input));
      }
      else if (method === "ui.key") result = this.key(parseParams("ui.key", input));
      else if (method === "undo" || method === "redo") {
        const source = method === "undo" ? this.undoStack : this.redoStack;
        const target = method === "undo" ? this.redoStack : this.undoStack;
        const state = source.pop();
        if (state) { target.push(before); this.restoreHistory(state); }
        result = { changed: !!state };
      } else result = this.apply(method, input);
      const changed = this.documentHash() !== beforeHash;
      if (changed && (contentMethods.has(method) || method === "ui.key" && !this.textSession && !["z", "y", "escape", "enter"].includes(parseParams("ui.key", input).key.toLowerCase()))) this.remember(before);
      if (changed || JSON.stringify(this.ui) !== beforeUi) this.revision++;
      this.refreshDirty();
      return { ...(result && typeof result === "object" ? result : { value: result }), revision: this.revision };
    } catch (error) { this.restore(before); throw error; }
  }
  private apply(method: Method, input: unknown): unknown {
    switch (method) {
      case "bucket_fill": {
        const p = parseParams(method, input), scene = this.scene(), map = scene.getNonDeletedElementsMap();
        const result = computeBucketFillPolygon({ point: pointFrom(p.x, p.y), elements: scene.getNonDeletedElements(), elementsMap: map });
        if (!result.ok) return { filled: false, reason: result.reason };
        const hit = this.hit(p.x, p.y);
        const style = { ...this.ui.style, ...p.style };
        const backgroundColor = style.backgroundColor === "transparent" ? "#a5d8ff" : style.backgroundColor;
        if (hit && isRestylableFill({ hitElement: hit, scenePoints: result.scenePoints, elementsMap: map })) { this.patch(hit.id, { backgroundColor, fillStyle: style.fillStyle, opacity: style.opacity }); return { filled: true, ids: [hit.id] }; }
        const origin = result.scenePoints[0]!, owner = result.ownerId ? map.get(result.ownerId) : undefined;
        const points = result.scenePoints.map(point => [point[0] - origin[0], point[1] - origin[1]]);
        const ids = this.create([{ type: "line", x: origin[0], y: origin[1], points, polygon: true, strokeColor: "transparent", backgroundColor, strokeWidth: 1, roughness: 0, fillStyle: style.fillStyle, opacity: style.opacity, roundness: null, groupIds: owner?.groupIds ?? [], frameId: owner?.frameId ?? null }]);
        const fill = this.require(ids[0]!); this.patch(fill.id, { points });
        const remaining = this.document.elements.filter(el => el.id !== fill.id), index = remaining.findIndex(el => el.id === result.insertion.elementId);
        remaining.splice(index < 0 ? remaining.length : index + (result.insertion.placement === "above" ? 1 : 0), 0, fill);
        this.document.elements = remaining; syncMovedIndices(this.document.elements, new Map([[fill.id, fill]])); this.ui.selectedIds = [];
        return { filled: true, ids };
      }
      case "crop_image": {
        const p = parseParams(method, input), el = this.require(p.id);
        if (el.type !== "image") throw new EngineError("INVALID_PARAMS", "Crop requires an image element.");
        const map = new Map(this.document.elements.map(item => [item.id, item]));
        const updates = cropElement(el, map, p.handle, p.naturalWidth, p.naturalHeight, p.x, p.y, { shouldMaintainAspectRatio: p.maintainAspectRatio, shouldResizeFromCenter: p.fromCenter });
        this.patch(el.id, updates); return { id: el.id };
      }
      case "uncrop_image": {
        const p = parseParams(method, input), el = this.require(p.id);
        if (el.type !== "image") throw new EngineError("INVALID_PARAMS", "Uncrop requires an image element.");
        const map = new Map(this.document.elements.map(item => [item.id, item]));
        const restored = getUncroppedImageElement(el, map);
        this.patch(el.id, { x: restored.x, y: restored.y, width: restored.width, height: restored.height, crop: null }); return { id: el.id };
      }
      case "create_elements": return { ids: this.create(parseParams(method, input).elements) };
      case "update_elements": {
        const p = parseParams(method, input);
        for (const update of p.updates) this.patch(update.id, update.fields);
        return { ids: p.updates.map(item => item.id) };
      }
      case "delete_elements": {
        const p = parseParams(method, input); const removed = this.selected(p.ids);
        const ids = new Set(removed.map(el => el.id));
        this.document.elements = this.document.elements.map(el => ids.has(el.id) ? newElementWith(el, { isDeleted: true }) : el);
        fixBindingsAfterDeletion(this.document.elements, removed);
        this.ui.selectedIds = this.ui.selectedIds.filter(id => !ids.has(id));
        return { ids: [...ids] };
      }
      case "copy": case "cut": {
        const p = parseParams(method, input), elements = clone(this.selected(p.ids));
        const files = Object.fromEntries(Object.entries(this.document.files).filter(([id]) => elements.some(el => el.type === "image" && el.fileId === id)));
        const text = JSON.stringify({ type: "excalidraw/clipboard", elements, files });
        this.clipboard = elements;
        if (method === "cut") this.apply("delete_elements", { ids: elements.map(el => el.id) });
        return { text, ids: elements.map(el => el.id) };
      }
      case "paste": {
        const p = parseParams(method, input);
        let data: unknown;
        try { data = JSON.parse(p.text); } catch { return this.apply("add_text", { text: p.text, x: p.x, y: p.y }); }
        if (!data || typeof data !== "object" || !("elements" in data) || !Array.isArray(data.elements)) return this.apply("add_text", { text: p.text, x: p.x, y: p.y });
        const incoming = parseDocument({ type: "excalidraw", version: 2, source: "clipboard", elements: data.elements, files: "files" in data ? data.files : {} });
        const library = this.library();
        const item: LibraryItem = { id: randomUUID(), name: "Clipboard", elements: incoming.elements, created: Date.now() };
        this.document.files = { ...this.document.files, ...incoming.files };
        this.document.cutboardLibrary = [...library, item];
        const result = this.apply("library_insert", { id: item.id, x: p.x, y: p.y });
        this.document.cutboardLibrary = library;
        return result;
      }
      case "select": {
        const p = parseParams(method, input); this.selected(p.ids); this.ui.selectedIds = p.ids; return { ids: p.ids };
      }
      case "set_interface": {
        const p = parseParams(method, input);
        const keys = ["fullscreen", "commandPaletteOpen", "zenMode", "viewMode", "statsOpen", "searchOpen", "shortcutsOpen", "hyperlinkOpen", "shapeSwitchOpen"] as const;
        for (const key of keys) if (p[key] !== undefined) this.ui[key] = p[key];
        const state = this.appState();
        this.document.appState = { ...this.document.appState, zenModeEnabled: this.ui.zenMode, viewModeEnabled: this.ui.viewMode, stats: { ...state.stats, open: this.ui.statsOpen }, openSidebar: this.ui.searchOpen ? { name: "default", tab: "search" } : null, openDialog: this.ui.shortcutsOpen ? { name: "help" } : null, showHyperlinkPopup: this.ui.hyperlinkOpen ? "editor" : false };
        return { interface: clone(this.ui) };
      }
      case "set_tool": this.commitText(); this.ui.tool = parseParams(method, input).tool; this.ui.selectedIds = []; return { tool: this.ui.tool };
      case "set_style": {
        const style = parseParams(method, input).style;
        const parsed = elementFieldsSchema.safeParse(style);
        if (!parsed.success) throw new EngineError("INVALID_PARAMS", parsed.error.message);
        this.ui.style = { ...this.ui.style, ...parsed.data };
        for (const el of this.selected()) this.patch(el.id, parsed.data);
        return { style: this.ui.style };
      }
      case "set_viewport": {
        const p = parseParams(method, input);
        for (const key of ["width", "height", "zoom", "scrollX", "scrollY", "theme", "gridSize"] as const) {
          const value = p[key]; if (value !== undefined) Object.assign(this.ui, { [key]: value });
        }
        return { viewport: this.ui };
      }
      case "ui.scroll": {
        const p = parseParams(method, input); this.ui.scrollX -= p.deltaX / this.ui.zoom; this.ui.scrollY -= p.deltaY / this.ui.zoom; if (p.zoom) this.ui.zoom = p.zoom; return {};
      }
      case "duplicate": { const p = parseParams(method, input); return { ids: this.duplicate(p.ids, p.dx, p.dy) }; }
      case "group": {
        const p = parseParams(method, input), groupId = randomUUID();
        for (const el of this.selected(p.ids)) this.patch(el.id, { groupIds: [...el.groupIds, groupId] }, false);
        return { groupId };
      }
      case "ungroup": {
        const p = parseParams(method, input);
        for (const el of this.selected(p.ids)) this.patch(el.id, { groupIds: el.groupIds.slice(0, -1) }, false);
        return {};
      }
      case "lock": case "unlock": {
        const p = parseParams(method, input); for (const el of this.selected(p.ids)) this.patch(el.id, { locked: method === "lock" }, false); return {};
      }
      case "align": {
        const p = parseParams(method, input), scene = this.scene();
        alignElements(this.selected(p.ids).filter(el => !el.isDeleted) as Parameters<typeof alignElements>[0], { axis: p.axis, position: p.position }, scene, this.appState());
        this.install(scene); return {};
      }
      case "distribute": {
        const p = parseParams(method, input), scene = this.scene();
        if (this.selected(p.ids).length < 3) throw new EngineError("INVALID_PARAMS", "Distribution requires at least three elements.");
        distributeElements(this.selected(p.ids) as Parameters<typeof distributeElements>[0], scene.getElementsMapIncludingDeleted(), { axis: p.axis, space: "between" }, this.appState(), scene);
        this.install(scene); return {};
      }
      case "reorder": {
        const p = parseParams(method, input), moved = this.selected(p.ids), selected = new Set(moved.map(el => el.id));
        const elements = [...this.document.elements];
        if (p.position === "front" || p.position === "back") {
          const rest = elements.filter(el => !selected.has(el.id)); this.document.elements = p.position === "front" ? [...rest, ...moved] : [...moved, ...rest];
        } else {
          const start = p.position === "forward" ? elements.length - 2 : 1;
          const step = p.position === "forward" ? -1 : 1;
          for (let i = start; i >= 0 && i < elements.length; i += step) {
            const j = i + (p.position === "forward" ? 1 : -1);
            if (j >= 0 && j < elements.length && selected.has(elements[i]!.id) && !selected.has(elements[j]!.id)) [elements[i], elements[j]] = [elements[j]!, elements[i]!];
          }
          this.document.elements = elements;
        }
        syncMovedIndices(this.document.elements, new Map(moved.map(el => [el.id, el]))); return {};
      }
      case "add_text": {
        const p = parseParams(method, input);
        const ids = this.create([{ type: "text", x: p.x ?? 0, y: p.y ?? 0, text: p.text, ...p.style }]);
        if (p.containerId) {
          const container = this.require(p.containerId), text = this.require(ids[0]!);
          if (text.type !== "text") throw new EngineError("INVALID_PARAMS", "Expected text.");
          this.patch(text.id, { containerId: container.id, textAlign: "center", verticalAlign: "middle" }, false);
          this.patch(container.id, { boundElements: [...(container.boundElements ?? []).filter(item => item.type !== "text"), { id: text.id, type: "text" }] }, false);
          const scene = this.scene(), bound = scene.getNonDeletedElementsMap().get(text.id);
          if (bound?.type === "text") redrawTextBoundingBox(bound, scene.getNonDeletedElementsMap().get(container.id) ?? null, scene);
          this.install(scene);
        }
        return { ids };
      }
      case "connect": {
        const p = parseParams(method, input), from = this.require(p.fromId), to = this.require(p.toId);
        if (!isBindableElement(from) || !isBindableElement(to)) throw new EngineError("INVALID_PARAMS", "Connections require bindable shapes.");
        const x = from.x + from.width / 2, y = from.y + from.height / 2;
        const ids = this.create([{ ...p.style, type: "arrow", x, y, points: [[0, 0], [to.x + to.width / 2 - x, to.y + to.height / 2 - y]], endArrowhead: "arrow", elbowed: p.elbowed ?? false }]);
        const scene = this.scene(), arrow = scene.getNonDeletedElementsMap().get(ids[0]!);
        const source = scene.getNonDeletedElementsMap().get(from.id), target = scene.getNonDeletedElementsMap().get(to.id);
        if (!arrow || !isArrowElement(arrow) || !source || !target || !isBindableElement(source) || !isBindableElement(target)) throw new EngineError("INVALID_PARAMS", "Cannot bind arrow.");
        const horizontal = Math.abs(target.x - source.x) >= Math.abs(target.y - source.y);
        const positive = horizontal ? target.x >= source.x : target.y >= source.y;
        bindBindingElementToFixedPoint(arrow, source, "start", horizontal ? [positive ? 1 : 0, 0.5] : [0.5, positive ? 1 : 0], scene);
        bindBindingElementToFixedPoint(arrow, target, "end", horizontal ? [positive ? 0 : 1, 0.5] : [0.5, positive ? 0 : 1], scene);
        updateBoundElements(source, scene); updateBoundElements(target, scene); this.install(scene);
        if (p.label) this.apply("add_text", { text: p.label, containerId: arrow.id });
        return { ids, arrowId: arrow.id };
      }
      case "batch": {
        const p = parseParams(method, input);
        return { results: p.commands.map(item => {
          if (!contentMethods.has(item.method) || item.method === "batch") throw new EngineError("INVALID_PARAMS", `Command ${item.method} is not a document mutation allowed inside a batch.`);
          return this.apply(item.method as Method, item.params ?? {});
        }) };
      }
      case "library_add": {
        const p = parseParams(method, input); const item: LibraryItem = { id: randomUUID(), name: p.name ?? "Untitled", elements: clone(this.selected(p.ids)), created: Date.now() };
        this.document.cutboardLibrary = [...this.library(), item]; return { id: item.id };
      }
      case "library_remove": {
        const p = parseParams(method, input); if (!this.library().some(item => item.id === p.id)) throw new EngineError("NOT_FOUND", "Unknown library item.");
        this.document.cutboardLibrary = this.library().filter(item => item.id !== p.id); return {};
      }
      case "library_insert": {
        const p = parseParams(method, input), item = this.library().find(item => item.id === p.id); if (!item) throw new EngineError("NOT_FOUND", "Unknown library item.");
        const map = new Map<string, string>(), groups = new Map<string, string>();
        const bounds = getCommonBounds(item.elements);
        const copies = item.elements.map(el => { const next = duplicateElement(null, groups, el); map.set(el.id, next.id); return newElementWith(next, { x: el.x - bounds[0] + p.x, y: el.y - bounds[1] + p.y }); });
        this.document.elements.push(...copies); const scene = this.scene(); fixDuplicatedBindingsAfterDuplication(copies, map, scene.getNonDeletedElementsMap()); this.install(scene); syncInvalidIndices(this.document.elements);
        return { ids: copies.map(el => el.id) };
      }
      default: throw new EngineError("METHOD_NOT_FOUND", `Cannot mutate with ${method}`);
    }
  }
  private finishGesture() {
    if (!this.gesture) return;
    if (this.documentHash(this.gesture.before.document) !== this.documentHash()) this.remember(this.gesture.before);
    this.gesture = null; SnapCache.destroy(); this.snappingReady = false;
    delete this.ui.snapLines; delete this.ui.marquee; delete this.ui.lassoPath;
  }
  private textContent(id: string) {
    const el = this.require(id);
    if (el.type !== "text") throw new EngineError("INVALID_PARAMS", "Text editing requires a text element.");
    return el.originalText;
  }
  private startTextSession(id: string, before: SavedState) {
    this.textSession = { id: randomUUID(), elementId: id, before };
    this.ui.editingTextId = id; this.ui.textSessionId = this.textSession.id; this.ui.textCaret = this.textContent(id).length;
    this.ui.selectedIds = [id]; this.ui.tool = "selection";
  }
  private commitText() {
    if (!this.textSession) return;
    const session = this.textSession; this.textSession = null;
    delete this.ui.editingTextId; delete this.ui.textSessionId; delete this.ui.textCaret; delete this.ui.textSelection;
    if (this.documentHash(session.before.document) !== this.documentHash()) this.remember(session.before);
  }
  private pointer(p: Params<"ui.pointer">) {
    if (this.document.appState.viewModeEnabled) return {};
    if (p.button && p.button !== 0) return {};
    const snap = (v: number) => this.ui.gridSize ? Math.round(v / this.ui.gridSize) * this.ui.gridSize : v;
    const x = snap(p.x), y = snap(p.y);
    if (p.phase === "down") {
      this.commitText(); SnapCache.destroy(); this.snappingReady = false;
      const before = this.capture();
      const hit = this.hit(x, y);
      if (p.clickCount === 2 && hit?.type === "image") { this.document.appState = { ...this.document.appState, croppingElementId: hit.id }; this.ui.selectedIds = [hit.id]; return {}; }
      if (this.ui.tool === "text" || p.clickCount === 2 && hit && !isLinearElement(hit)) {
        let textId = hit?.type === "text" ? hit.id : hit?.boundElements?.find(item => item.type === "text")?.id;
        if (!textId) {
          const result = this.apply("add_text", { text: "", x, y, containerId: hit?.type !== "text" && p.clickCount === 2 ? hit?.id : undefined }) as { ids: string[] };
          textId = result.ids[0]!;
        }
        this.startTextSession(textId, before); return {};
      }
      if (this.ui.tool === "lasso") { this.ui.lassoPath = [[x, y]]; this.gesture = { before, x, y, ids: p.shift ? [...this.ui.selectedIds] : [], kind: "lasso", points: [[x, y]] }; return {}; }
      if (this.ui.tool === "bucketfill") { this.gesture = { before, x, y, ids: [], kind: "bucket" }; return {}; }
      if (this.ui.tool === "selection") {
        if (this.ui.selectedIds.length === 1) {
          const el = this.require(this.ui.selectedIds[0]!);
          if (isLinearElement(el)) {
            const map = new Map(this.document.elements.map(item => [item.id, item]));
            const pointIndex = el.points.findIndex((_, index) => {
              if (!LinearElementEditor.isPointHandle(el, index)) return false;
              const point = LinearElementEditor.getPointAtIndexGlobalCoordinates(el, index, map);
              return Math.hypot(x - point[0], y - point[1]) < 10 / this.ui.zoom;
            });
            if (pointIndex >= 0) { this.gesture = { before, x, y, ids: [el.id], kind: "vertex", pointIndex }; return {}; }
          }
          const handle = this.selectionHandles().find(handle => x >= handle.x && x <= handle.x + handle.width && y >= handle.y && y <= handle.y + handle.height);
          if (handle) { this.gesture = { before, x, y, ids: [...this.ui.selectedIds], kind: handle.kind === "rotation" ? "rotate" : this.document.appState.croppingElementId === el.id ? "crop" : "resize", handle: handle.kind }; return {}; }
        }
        if (hit) {
          const group = hit.groupIds.at(-1);
          const picked = group ? this.document.elements.filter(el => !el.isDeleted && el.groupIds.includes(group)).map(el => el.id) : [hit.id];
          if (p.shift) this.ui.selectedIds = this.ui.selectedIds.includes(hit.id) ? this.ui.selectedIds.filter(id => !picked.includes(id)) : [...new Set([...this.ui.selectedIds, ...picked])];
          else if (!this.ui.selectedIds.includes(hit.id)) this.ui.selectedIds = picked;
          if (p.alt) this.duplicate(this.ui.selectedIds, 0, 0);
          this.gesture = { before, x, y, ids: [...this.ui.selectedIds], originals: p.alt ? clone(this.document.elements) : before.document.elements, kind: "move" };
        } else { if (!p.shift) this.ui.selectedIds = []; this.ui.marquee = [x, y, x, y]; this.gesture = { before, x, y, ids: [...this.ui.selectedIds], kind: "marquee" }; }
        return {};
      }
      if (this.ui.tool === "eraser") { if (hit) this.apply("delete_elements", { ids: [hit.id] }); this.gesture = { before, x, y, ids: [], kind: "erase" }; return {}; }
      if (["hand", "laser"].includes(this.ui.tool)) return {};
      if (this.ui.tool === "image") throw new EngineError("NEEDS_FILE", "Use import_file with an image path to add an image.");
      const type = this.ui.tool === "autoshape" ? "freedraw" : this.ui.tool;
      const ids = this.create([{ type, x, y, width: 1, height: 1, ...(type === "arrow" ? { endArrowhead: this.ui.style.endArrowhead ?? "arrow" } : {}), ...(type === "frame" ? { children: [] } : {}), ...(["arrow", "line", "freedraw"].includes(type) ? { points: [[0, 0], [1, 1]], pressures: [p.pressure ?? 0.5, p.pressure ?? 0.5], simulatePressure: p.pressure === undefined } : {}) }]);
      this.gesture = { before, x, y, ids, draftId: ids[0], kind: "create", points: [[0, 0]] };
      return {};
    }
    const gesture = this.gesture;
    if (!gesture) return {};
    const dx = x - gesture.x, dy = y - gesture.y;
    if (gesture.kind === "move") {
      const selected = new Set(gesture.ids), originals = gesture.originals ?? gesture.before.document.elements;
      const targets = originals.filter(el => selected.has(el.id)), { app, event } = this.snapping(p, targets);
      const snapped = snapDraggedElements(originals, { x: dx, y: dy }, app, event, new Map(this.document.elements.map(el => [el.id, el])));
      this.ui.snapLines = snapped.snapLines;
      for (const el of originals) if (selected.has(el.id) && !el.locked) this.patch(el.id, { x: el.x + dx + snapped.snapOffset.x, y: el.y + dy + snapped.snapOffset.y });
    }
    if (gesture.kind === "create" && gesture.draftId) {
      const el = this.require(gesture.draftId);
      if (el.type === "freedraw") {
        gesture.points!.push([dx, dy]); this.patch(el.id, { points: gesture.points, pressures: [...el.pressures, p.pressure ?? 0.5].slice(-gesture.points!.length), simulatePressure: p.pressure === undefined, width: Math.max(1, Math.abs(dx)), height: Math.max(1, Math.abs(dy)) }, false);
      } else if (el.type === "arrow" || el.type === "line") {
        const nextY = p.shift ? Math.abs(dx) > Math.abs(dy) ? 0 : dy : dy;
        const nextX = p.shift && Math.abs(dy) > Math.abs(dx) ? 0 : dx;
        this.patch(el.id, { points: [[0, 0], [nextX, nextY]], width: Math.abs(nextX), height: Math.abs(nextY) }, false);
      } else {
        const { app, event } = this.snapping(p, [el]);
        const snapped = snapNewElement(el as Parameters<typeof snapNewElement>[0], app, event, { x: gesture.x, y: gesture.y }, { x: dx, y: dy }, new Map(this.document.elements.map(item => [item.id, item])));
        this.ui.snapLines = snapped.snapLines;
        const offsetX = dx + snapped.snapOffset.x, offsetY = dy + snapped.snapOffset.y;
        const width = p.shift ? Math.max(Math.abs(offsetX), Math.abs(offsetY)) : Math.abs(offsetX), height = p.shift ? width : Math.abs(offsetY);
        this.patch(el.id, { x: offsetX < 0 ? gesture.x - width : gesture.x, y: offsetY < 0 ? gesture.y - height : gesture.y, width: Math.max(1, width), height: Math.max(1, height) });
      }
    }
    if (gesture.kind === "crop") {
      const el = gesture.before.document.elements.find(el => el.id === gesture.ids[0]);
      const dimensions = el?.type === "image" && el.fileId ? this.imageSizes.get(el.fileId) : null;
      if (el?.type === "image" && dimensions && gesture.handle && gesture.handle !== "rotation") {
        const map = new Map(this.document.elements.map(item => [item.id, item]));
        this.patch(el.id, cropElement(el, map, gesture.handle, dimensions.width, dimensions.height, x, y, { shouldMaintainAspectRatio: !!p.shift, shouldResizeFromCenter: !!p.alt }));
      }
    }
    if (gesture.kind === "resize" || gesture.kind === "rotate") {
      const scene = this.scene();
      const selected = scene.getNonDeletedElements().filter(el => gesture.ids.includes(el.id));
      const original = new Map(gesture.before.document.elements.filter(isNonDeletedElement).map(el => [el.id, el]));
      const bounds = getCommonBounds(selected);
      const { app, event } = this.snapping(p, selected);
      const snapped = gesture.kind === "resize" ? snapResizingElements(selected, [...original.values()].filter(el => gesture.ids.includes(el.id)), app, event, { x: dx, y: dy }, gesture.handle ?? false) : { snapOffset: { x: 0, y: 0 }, snapLines: [] };
      this.ui.snapLines = snapped.snapLines;
      transformElements(original, gesture.handle ?? (gesture.kind === "rotate" ? "rotation" : "se"), selected, scene, !!p.shift, !!p.alt, !!p.shift, x + snapped.snapOffset.x, y + snapped.snapOffset.y, (bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2, renderEnvironment());
      this.install(scene);
    }
    if (gesture.kind === "vertex") {
      const scene = this.scene(), el = scene.getNonDeletedElementsMap().get(gesture.ids[0]!);
      if (el && isLinearElement(el)) {
        const point = LinearElementEditor.pointFromAbsoluteCoords(el, pointFrom(x, y), scene.getNonDeletedElementsMap());
        const updates = new Map([[gesture.pointIndex!, { point, isDragging: p.phase !== "up" }]]);
        LinearElementEditor.movePoints(el, scene, updates);
        if (p.phase === "up" && isArrowElement(el)) bindOrUnbindBindingElement(el, updates, x, y, scene, this.appState(), { altKey: !!p.alt, gridSize: this.ui.gridSize as NullableGridSize });
        this.install(scene);
      }
    }
    if (gesture.kind === "marquee") {
      this.ui.marquee = [gesture.x, gesture.y, x, y];
      const [x0, x1] = [Math.min(x, gesture.x), Math.max(x, gesture.x)], [y0, y1] = [Math.min(y, gesture.y), Math.max(y, gesture.y)];
      this.ui.selectedIds = [...new Set([...gesture.ids, ...this.document.elements.filter(el => !el.isDeleted && !el.locked && el.x >= x0 && el.y >= y0 && el.x + el.width <= x1 && el.y + el.height <= y1).map(el => el.id)])];
    }
    if (gesture.kind === "lasso") {
      gesture.points!.push([x, y]); this.ui.lassoPath = gesture.points;
      if (gesture.points!.length >= 3) {
        const scene = this.scene(), map = scene.getNonDeletedElementsMap();
        const elements = scene.getNonDeletedElements();
        const segments = new Map(elements.map(el => [el.id, getElementLineSegments(el, map)]));
        const selected = getLassoSelectedElementIds({ lassoPath: gesture.points!.map(point => pointFrom(point[0], point[1])), elements, elementsMap: map, elementsSegments: segments, intersectedElements: new Set(), enclosedElements: new Set(), mode: "contain" });
        this.ui.selectedIds = [...new Set([...gesture.ids, ...selected.selectedElementIds])];
      }
    }
    if (gesture.kind === "bucket" && p.phase === "up") this.apply("bucket_fill", { x: gesture.x, y: gesture.y });
    if (gesture.kind === "erase") { const hit = this.hit(x, y); if (hit) this.apply("delete_elements", { ids: [hit.id] }); }
    if (p.phase === "up") {
      if (gesture.kind === "create" && gesture.draftId) {
        const scene = this.scene(), el = scene.getNonDeletedElementsMap().get(gesture.draftId);
        if (el && isArrowElement(el)) {
          const updates = new Map([[0, { point: el.points[0]!, isDragging: false }], [el.points.length - 1, { point: el.points.at(-1)!, isDragging: false }]]);
          bindOrUnbindBindingElement(el, updates, x, y, scene, this.appState(), { newArrow: true, altKey: !!p.alt, gridSize: this.ui.gridSize as NullableGridSize });
          this.install(scene);
        }
      }
      if (gesture.kind === "create" && gesture.draftId && this.ui.tool === "autoshape") {
        const scene = this.scene();
        const recognized = convertToShape(gesture.points!.map(point => pointFrom(gesture.x + point[0], gesture.y + point[1])), this.appState(), scene.getNonDeletedElementsMap(), null);
        if (recognized) this.document.elements = this.document.elements.map(el => el.id === gesture.draftId ? { ...recognized, id: el.id, index: el.index } : el);
      }
      this.finishGesture();
    }
    return {};
  }
  private key(p: Params<"ui.key">): Record<string, never> {
    const key = p.key.toLowerCase();
    if (this.document.appState.viewModeEnabled && !["escape"].includes(key) && !(p.ctrl && key === "c")) return {};
    if (this.ui.editingTextId) {
      const el = this.require(this.ui.editingTextId);
      if (el.type !== "text") return {};
      if (key === "escape" || p.ctrl && key === "enter") { this.commitText(); return {}; }
      if (p.ctrl && ["z", "y"].includes(key)) { this.commitText(); return this.key(p); }
      const original = el.originalText;
      const caret = this.ui.textCaret ?? original.length;
      const selection = this.ui.textSelection ?? [caret, caret];
      const [start, end] = [Math.min(...selection), Math.max(...selection)];
      const boundaries = [0, ...Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(original), part => part.index + part.segment.length)];
      const previous = boundaries.filter(index => index < caret).at(-1) ?? 0;
      const next = boundaries.find(index => index > caret) ?? original.length;
      if (p.ctrl && key === "a") { this.ui.textSelection = [0, original.length]; this.ui.textCaret = original.length; return {}; }
      if (p.ctrl && ["c", "x"].includes(key)) {
        this.textClipboard = original.slice(start, end);
        if (key === "c") return {};
      }
      if (["arrowleft", "arrowright", "left", "right", "home", "end", "arrowup", "arrowdown", "up", "down"].includes(key)) {
        let position = caret;
        if (key.endsWith("left")) position = !p.shift && start !== end ? start : previous;
        else if (key.endsWith("right")) position = !p.shift && start !== end ? end : next;
        else if (key === "home") position = p.ctrl ? 0 : original.lastIndexOf("\n", Math.max(0, caret - 1)) + 1;
        else if (key === "end") { const newline = original.indexOf("\n", caret); position = p.ctrl || newline < 0 ? original.length : newline; }
        else {
          const lineStart = original.lastIndexOf("\n", Math.max(0, caret - 1)) + 1, column = caret - lineStart;
          if (key.endsWith("up")) { const prevEnd = lineStart - 1, prevStart = original.lastIndexOf("\n", Math.max(0, prevEnd - 1)) + 1; position = Math.max(0, Math.min(prevEnd, prevStart + column)); }
          else { const nextStart = original.indexOf("\n", caret) + 1; const nextEnd = original.indexOf("\n", nextStart); position = nextStart ? Math.min(nextEnd < 0 ? original.length : nextEnd, nextStart + column) : original.length; }
        }
        this.ui.textCaret = position; this.ui.textSelection = p.shift ? [selection[0], position] : [position, position]; return {};
      }
      let from = start, to = end, inserted = "";
      if (key === "backspace" && start === end) from = previous;
      else if (key === "delete" && start === end) to = next;
      else if (key === "enter") inserted = "\n";
      else if (p.ctrl && key === "v") inserted = p.text ?? this.textClipboard;
      else if (p.ctrl && key === "x") inserted = "";
      else if (key !== "backspace" && key !== "delete") {
        if (p.ctrl || p.alt) return {};
        inserted = p.text ?? (p.key === "space" ? " " : Array.from(p.key).length === 1 ? p.key : "");
        if (!inserted) return {};
      }
      const text = original.slice(0, from) + inserted + original.slice(to);
      this.ui.textCaret = from + inserted.length; this.ui.textSelection = [this.ui.textCaret, this.ui.textCaret];
      this.patch(el.id, { text, originalText: text }); return {};
    }
    if (p.ctrl) {
      if (key === "a") this.ui.selectedIds = this.document.elements.filter(el => !el.isDeleted && !el.locked).map(el => el.id);
      else if (key === "c" || key === "x") { this.clipboard = clone(this.selected()); if (key === "x") this.apply("delete_elements", {}); }
      else if (key === "v" && this.clipboard.length) {
        const item: LibraryItem = { id: "clipboard", name: "Clipboard", elements: this.clipboard, created: Date.now() };
        const previous = this.library(); this.document.cutboardLibrary = [...previous, item]; this.apply("library_insert", { id: item.id, x: this.clipboard[0]!.x + 20, y: this.clipboard[0]!.y + 20 }); this.document.cutboardLibrary = previous;
      }
      else if (key === "d") this.apply("duplicate", {});
      else if (key === "g") this.apply(p.shift ? "ungroup" : "group", {});
      else if (key === "]" || key === "[") this.apply("reorder", { position: key === "]" ? p.shift ? "front" : "forward" : p.shift ? "back" : "backward" });
      else if (key === "z" || key === "y") {
        const redo = key === "y" || p.shift, source = redo ? this.redoStack : this.undoStack, target = redo ? this.undoStack : this.redoStack;
        const state = source.pop(); if (state) { target.push(this.capture()); this.restoreHistory(state); }
        return {};
      }
    } else if (key === "delete" || key === "backspace") this.apply("delete_elements", {});
    else if (key === "escape") { this.document.appState = { ...this.document.appState, croppingElementId: null }; this.ui.selectedIds = []; this.ui.tool = "selection"; }
    else if (["arrowleft", "arrowright", "arrowup", "arrowdown", "left", "right", "up", "down"].includes(key)) {
      const amount = p.shift ? 10 : 1;
      for (const el of this.selected()) this.patch(el.id, { x: el.x + (key.endsWith("left") ? -amount : key.endsWith("right") ? amount : 0), y: el.y + (key.endsWith("up") ? -amount : key.endsWith("down") ? amount : 0) });
    } else {
      const keys: Record<string, string> = { v: "selection", "1": "selection", h: "hand", r: "rectangle", "2": "rectangle", d: "diamond", "3": "diamond", o: "ellipse", "4": "ellipse", a: "arrow", "5": "arrow", l: "line", "6": "line", x: "freedraw", "7": "freedraw", t: "text", "8": "text", "9": "image", e: "eraser", f: "frame", k: "laser", s: "stickynote" };
      if (keys[key]) { this.ui.tool = keys[key]!; this.ui.selectedIds = []; }
    }
    return {};
  }
  async save(p: Params<"save">) {
    const path = p.path ? resolve(p.path) : this.filePath;
    if (!path) throw new EngineError("NEEDS_PATH", "No file is open. Provide a save path.");
    let current: string | null = null;
    try { current = hash(await readFile(path, "utf8")); } catch (error) { if (!isMissing(error)) throw error; }
    if (!p.force && (path === this.filePath ? current !== this.diskHash : current !== null)) throw new EngineError("FILE_CONFLICT", `File changed outside Cutboard: ${path}. Save to another path or explicitly force.`);
    const { elements, appState, files, ...extras } = this.document;
    const data = serializeDocument(elements, appState, files, extras);
    await atomicWrite(path, data);
    this.filePath = path; this.diskHash = hash(data); this.savedHash = this.documentHash(); this.dirty = false; this.persistenceError = null; this.revision++;
    return { path, revision: this.revision };
  }
}
function isMissing(error: unknown) { return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT"; }
export async function atomicWrite(path: string, data: string | Uint8Array) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try { await writeFile(temporary, data, { mode: 0o600, flag: "wx" }); await rename(temporary, path); }
  finally { await unlink(temporary).catch(error => { if (!isMissing(error)) throw error; }); }
}

