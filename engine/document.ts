import { createHash, randomUUID } from "node:crypto";
import { runtimeIdentity } from "./runtime-identity";
import { executionOrigin } from "./runtime-origin";
import { chmod, mkdir, open as openFile, readFile, rename, unlink } from "node:fs/promises";
import { dirname, extname, resolve } from "node:path";
import { NativeActionSession, actionManifest, contextMenuActions, performAction, resolveShortcut } from "./actions";
import { bindTextToContainer } from "@excalidraw/excalidraw/actions/actionBoundText";
import { EngineError, assertElementMetadata, canonicalFilePath, editableDocumentPath, recoveryJournalPath, recoveryJournalSchema, commandManifest, commandSchemas, tools, elementFieldsSchema, fontFamilySchema, frameChildrenSchema, parseParams, type Method, type Params } from "./protocol";
import { NativeLaser } from "./laser";
import { NativeEraser, eraseElements } from "./eraser";
import { NativeDrawShape } from "./draw-shape";
import { NativeFreehand } from "./freehand";
import type { FreehandEvent } from "./freehand";
import { NativeTouch } from "./touch";
import type { ContactEvent } from "./touch";
import { allowsTouchTool } from "./touch-lifecycle.generated";
import { detectPen } from "./freehand-lifecycle.generated";
import { NativeCursorHints } from "./cursor-hints";
import { NativeTextTool, resolveTextHover, textAutoResizeRequest } from "./text-tool";
import { layoutFrameLabel } from "./frame-labels";
import { renderTextFeedback } from "./text-feedback";
import { renderLinearFeedback } from "./linear-feedback";
import { createFontPreview } from "./font-preview";
import { createOpacityPreview } from "./opacity-preview";
import { defaultFontTopPicks, fontPicker, fontTopPicksState, restoreFontTopPicks } from "./font-picker";
import { DocumentHistory, SemanticDocumentHash } from "./history";
import { layoutClipboardText, prepareClipboardPaste, type PreparedClipboardPaste } from "./clipboard";
import { SceneHitTest } from "./hit";
import { layoutEmbeds } from "./embed-layout";
import { EmbedGenerationCache } from "./embed-generation";
import { GenerationController } from "./generation";
import { gridDisplayList } from "./grid";
import { resolveEmbed } from "./embeds";
import { isTextFormattingAction, parseTextFormattingAction, textFormattingState, textStyleActions, type TextFormattingAction } from "./text-format";
import { nativeViewport, type SideUi } from "./viewport";
import { renderChart, type Spreadsheet } from "./charts";
import { layoutPastedImages } from "./image-paste";
import { prepareImageFile, prepareImagePath } from "./image-normalization";
import { sharedAssetStore } from "./assets";
import { InspectorPosition, setPosition } from "./position";
import { setDimension } from "./dimension";
import { parseLibraryDocument, prepareLibrarySelection, type LibraryStore, type StoredLibraryItem } from "./library";
import type { LocaleStore } from "./locale";
import { appPreferences, changedPreferences, type AppPreferences, type PreferencesStore } from "./preferences";
import { searchAssets, cancelAssetSearch } from "./asset-search";
import { assertNoRecovery, claimDocument, claimFile } from "./ownership";
import { nativeHints } from "./hints";
import tinycolor from "tinycolor2";
import { exportDocument, importDocument, parseDocument, serializeDocument, type SceneDocument } from "./files";
import { documentBackground, renderLayers, renderDocumentSvg, renderEditingLayer, renderEditingTextLayer, renderDrawShapePreview, frameLabelLayerId } from "./render";
import {
  Scene, BoundElement, isFlowchartNodeElement, getFrameChildrenInsertionIndex, convertToExcalidrawElements, newElement, newElementWith, newTextElement, newEmbeddableElement, newIframeElement, newMagicFrameElement, isMagicFrameElement, isUsingAdaptiveRadius, canChangeRoundness, dragNewElement, duplicateElement, duplicateElements, getElbowDragEnclosingIds, nativeFonts,
  getCommonBounds, getElementAbsoluteCoords, getResizeOffsetXY, getDefaultAppState, alignElements, distributeElements, isInvisiblySmallElement, isElementInViewport,
  syncInvalidIndices, syncMovedIndices, updateBoundElements, getFrameArrowIdsToReattach, isBoundToElementNotIn, moveFrameArrows, removeArrowsWithoutEndInFrame,
  fixBindingsAfterDeletion, fixDuplicatedBindingsAfterDuplication,
  redrawTextBoundingBox, pointFrom, loadHTMLImageElement,
  bindBindingElementToFixedPoint, isBindableElement, isBindingElement, isArrowElement, isSimpleArrow, isNonDeletedElement, isLinearElement, isLinearElementType, LinearElementEditor, transformElements, bindOrUnbindBindingElement, bindOrUnbindBindingElements, calculateFixedPointForNonElbowArrowBinding, renderEnvironment, getTransformHandles, computeBucketFillPolygon, isRestylableFill, getElementLineSegments, cropElement, getUncroppedImageElement,
  getContainerElement, getBoundTextElement, getTextElementAngle, computeBoundTextPosition, getBoundTextMaxWidth, isBoundToContainer, getSelectedGroupIdForElement, getContainerCenter, isValidTextContainer, isFrameLikeElement, isPathALoop, isElbowArrow, isTextBindableContainer, canCreateLinkFromElements, getLinkIdAndTypeFromSelection, getFrameChildren, getElementsInNewFrame, getElementsInResizingFrame, replaceAllElementsInFrame, addElementsToFrame, isCursorInFrame, isElementInFrame, updateFrameMembershipOfSelectedElements, getStickyNoteMinSize, getTransformHandlesFromCoords, getOmitSidesForEditorInterface, getSceneVersion,
} from "./upstream";
import { ARROW_TYPE, DEFAULT_FONT_FAMILY, DEFAULT_STICKY_NOTE_SIZE, DEFAULT_TRANSFORM_HANDLE_SPACING, FRAME_STYLE, capitalizeString, DRAGGING_THRESHOLD, MINIMUM_ARROW_SIZE, LINE_CONFIRM_THRESHOLD, ELEMENT_TRANSLATE_AMOUNT, ELEMENT_SHIFT_TRANSLATE_AMOUNT, COLOR_PALETTE, DEFAULT_ELEMENT_BACKGROUND_COLOR_INDEX, applyDarkModeFilter, normalizeLink, getStrokeWidthByKey, getGridPoint, sceneCoordsToViewportCoords, viewportCoordsToSceneCoords, ROUNDNESS, type EditorInterface } from "@excalidraw/common";
import { DEFAULT_UI_OPTIONS, DEFAULT_IMAGE_OPTIONS, isSelectionLikeTool, updateActiveTool } from "@excalidraw/excalidraw/appState";
import { TOGGLE_TOOLS } from "@excalidraw/excalidraw/components/Tools";
import { AppBucketFill } from "@excalidraw/excalidraw/components/App.bucketFill";
import { AppFlowchart } from "@excalidraw/excalidraw/components/App.flowchart";
import { AppSelectionTool } from "@excalidraw/excalidraw/components/App.selectionTool";
import { AppArrowText } from "@excalidraw/excalidraw/components/App.arrowText";
import { AppModifiers } from "@excalidraw/excalidraw/components/App.modifiers";
import { AppDuplicate } from "@excalidraw/excalidraw/components/App.duplicate";
import { actionDeleteSelected } from "@excalidraw/excalidraw/actions/actionDeleteSelected";
import { actionFinalize } from "@excalidraw/excalidraw/actions/actionFinalize";
import { isTextAutoResizeShortcut } from "@excalidraw/excalidraw/actions/actionTextAutoResize";
import { zoomToFitBounds } from "@excalidraw/excalidraw/viewport";
import { isElementCompletelyInViewport } from "@excalidraw/element/viewport";
import { AppSelection, selectGroupsForSelectedElements, getSelectionStateForElements, getSelectionStateAddingElements, getSelectionStateRemovingElements } from "@excalidraw/excalidraw/components/App.selection";
import { getLassoSelectedElementIds } from "@excalidraw/excalidraw/lasso/utils";
import { SnapCache, isSnappingEnabled, getReferenceSnapPoints, getVisibleGaps, snapNewElement, snapResizingElements, type SnapLine } from "@excalidraw/excalidraw/snapping";
import type { AppClassProperties, AppProps, NullableGridSize, PointerDownState } from "@excalidraw/excalidraw/types";
import type { AppState, BinaryFiles, CaptureUpdateActionType, LocalPoint, GlobalPoint, ElementUpdate, ElementsMap, ExcalidrawElement, ExcalidrawTextElement, ExcalidrawElementSkeleton, FileId } from "./upstream";

export type EditorUi = {
  width: number; height: number; scale: number; tool: string; toolLocked: boolean; selectedIds: string[]; zoom: number; scrollX: number; scrollY: number; assetCatalogRevision: string; libraryRevision: string; localeRevision: string;
  fullscreen: boolean; commandPaletteOpen: boolean; zenMode: boolean; viewMode: boolean; statsOpen: boolean; searchOpen: boolean; shortcutsOpen: boolean; hyperlinkOpen: boolean; shapeSwitchOpen: boolean; inspectorOpen: boolean;
  theme: "light" | "dark"; gridSize: number | null; style: Record<string, unknown>; lassoFromSelection?: boolean;
  snapLines?: SnapLine[]; lassoPath?: [number, number][]; marquee?: [number, number, number, number]; editingTextId?: string; textSessionId?: string; textSessionRevision?: number; textCaret?: number; textSelection?: [number, number];
  textToolHover?: AppState["textToolHover"]; textSizing?: { id: string; x: number; y: number; width: number; height: number } | null;
  laserActive?: boolean; laserOutlines?: [number, number][][];
  eraserActive: boolean; eraserOutlines: [number, number][][]; erasurePendingIds: string[];
  drawShapeActive?: boolean; drawShapeVersion?: number;
  cursorHint?: ReturnType<NativeCursorHints["snapshot"]>;
  fontTopPicks: ReturnType<typeof fontTopPicksState>;
  arrowLabelDrag: { arrowId: string; textId: string; x: number; y: number; width: number; height: number; cursor: "grab" | "grabbing" | null } | null;
  activeEmbedId: string | null;
  pendingEmbedActivation: { id: string; token: string; readyAt: number } | null;
  editingGroupId?: string | null; selectedGroupIds?: Record<string, boolean>; linearEditing?: boolean; selectedPointIndices?: readonly number[]; multiElementId?: string; flowchartActive?: boolean; flowchartPendingIds?: string[];
  elementLink?: { sourceId: string; sourceVersion: number; link: string | null; targetIds: string[]; title: string; description: string };
  chartDialog?: { id: string; rawText: string; data: Spreadsheet; chartTypes: { type: "bar" | "line" | "radar"; label: string }[]; colorSeed: number };
};
type SavedState = { document: SceneDocument; ui: EditorUi; contentHash: string };
type ToolActivation = { toggle: boolean; arrowType?: AppState["currentItemArrowType"]; bucketColorCycle?: true };
type DraggedSelectionState = Pick<PointerDownState, "originalElements" | "hit" | "drag" | "withCmdOrCtrl">;
type SelectionBox = { element: NonNullable<AppState["selectionElement"]>; pointer: Pick<PointerDownState, "boxSelection" | "withCmdOrCtrl"> & { hit: Pick<PointerDownState["hit"], "element"> } };
type Gesture = { before: SavedState; x: number; y: number; ids: string[]; kind: "move" | "create" | "freehand" | "draw-shape" | "marquee" | "erase" | "resize" | "rotate" | "vertex" | "midpoint" | "label" | "lasso" | "bucket" | "crop" | "text"; owner?: string; pointerId?: number; pointerType?: "mouse" | "pen" | "touch"; draftId?: string; corner?: number; pointIndex?: number; moved?: boolean; handle?: Parameters<typeof transformElements>[1]; resizeOffset?: readonly [number, number]; pointerOrigin?: { x: number; y: number }; points?: [number, number][]; cycleTargetId?: string; selectionPointer?: DraggedSelectionState; selectionBox?: SelectionBox; labelPointer?: Pick<PointerDownState, "origin"> & { hit: Pick<PointerDownState["hit"], "arrowLabel">; drag: Pick<PointerDownState["drag"], "hasOccurred"> } };
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const clone = <T>(value: T): T => structuredClone(value);
const contentMethods = new Set(["create_elements", "update_elements", "set_position", "set_dimension", "delete_elements", "cut", "paste", "chart_insert", "bucket_fill", "crop_image", "uncrop_image", "uncrop_images", "connect", "add_text", "add_points", "delete_points", "duplicate", "group", "ungroup", "align", "distribute", "reorder", "lock", "unlock", "set_style", "library_insert", "batch"]);
const validMethods = new Set(Object.keys(commandSchemas));
function assertMutableElementFields(fields: Record<string, unknown>) {
  if (["id", "type", "index", "version", "versionNonce", "updated"].some(key => key in fields)) throw new EngineError("INVALID_PARAMS", "Element identity, ordering, and version fields are managed by the engine; use create or reorder.");
}
function clearTextUi(ui: EditorUi) {
  delete ui.editingTextId; delete ui.textSessionId; delete ui.textSessionRevision; delete ui.textCaret; delete ui.textSelection;
}

export class DocumentStore {
  document: SceneDocument;
  ui: EditorUi;
  revision = 0;
  filePath: string | null = null;
  dirty = false;
  persistenceError: string | null = null;
  recovery: { path: string; recovered: boolean; diskConflict: boolean; updatedAt: number } | null = null;
  private readonly history: DocumentHistory;
  private readonly semanticHash = new SemanticDocumentHash();
  private readonly inspectorPosition = new InspectorPosition();
  private gesture: Gesture | null = null;
  private freehand: NativeFreehand | null = null;
  private touch: NativeTouch | null = null;
  private contactOwner: string | null = null;
  private laserContactId: number | null = null;
  private spaceOwner: string | null = null;
  private readonly contacts = new Map<number, { down: ContactEvent; latest: ContactEvent }>();
  private isTouchScreen = false;
  private readonly lastContactIds = new Map<string, number>();
  private textToolGesture: NativeTextTool | null = null;
  private lastPointer: { x: number; y: number } | null = null;
  private embedPress: (Params<"ui.pointer"> & { owner: string; timeStamp: number }) | null = null;
  private browserCapture: { id: string; owner: string } | null = null;
  private pendingEmbedVersion: string | null = null;
  private readonly embedGenerations = new EmbedGenerationCache();
  private readonly generations = new GenerationController({
    scene: () => this.scene(),
    insertIframe: ({ sceneX, sceneY, width, height }) => {
      const scene = this.scene(), state = this.appState();
      const [x, y] = getGridPoint(sceneX, sceneY, this.modifiers.get().ctrlOrCmd ? null : this.ui.gridSize as NullableGridSize);
      const element = newIframeElement({ type: "iframe", x, y, width, height,
        strokeColor: "transparent", backgroundColor: "transparent", fillStyle: state.currentItemFillStyle,
        strokeWidth: getStrokeWidthByKey("iframe", state.currentItemStrokeWidthKey), strokeStyle: state.currentItemStrokeStyle,
        roughness: state.currentItemRoughness, opacity: state.currentItemOpacity, locked: false,
        roundness: state.currentItemRoundness === "round" ? { type: isUsingAdaptiveRadius("iframe") ? ROUNDNESS.ADAPTIVE_RADIUS : ROUNDNESS.PROPORTIONAL_RADIUS } : null,
      });
      scene.insertElementsAtIndex([element], null); this.install(scene);
      return element;
    },
    updateGeneration: (id, data) => {
      const element = this.require(id);
      const next = newElementWith(element, { customData: { ...element.customData, generationData: data.status === "pending" ? undefined : structuredClone(data) } });
      const elements = this.document.elements.map(current => current.id === id ? next : current);
      assertElementMetadata(elements);
      this.document.elements = elements;
    },
    selectIframe: id => { this.ui.selectedIds = [id]; },
  });
  private hoverPointer: Pick<PointerEvent, "clientX" | "clientY" | "pointerType"> | null = null;
  private fontPreview: (Awaited<ReturnType<typeof createFontPreview>> & { owner: string }) | null = null;
  private opacityPreview: { owner: string; previewId: string; opacity: number; revision: number; elements: ExcalidrawElement[] } | null = null;
  private clipboard: ExcalidrawElement[] = [];
  private readonly imageSizes = new WeakMap<BinaryFiles[string], Pick<BinaryFiles[string], "dataURL" | "mimeType"> & { width: number; height: number }>();
  private readonly libraryPreviews = new Map<string, { signature: string; preview: { svg: string; width: number; height: number } }>();
  private readonly libraryStore: LibraryStore | undefined;
  private readonly localeStore: LocaleStore | undefined;
  private readonly preferencesStore: PreferencesStore | undefined;
  private preferencesRevision = "";
  private pendingPreferences: AppPreferences = {};
  private preferencesError: string | null = null;
  private language = "en";
  private memoryLibrary: StoredLibraryItem[] = [];
  private readonly memoryLibraryMigrations = new Set<string>();
  private libraryReady = false;
  private textClipboard = "";
  private sideUi: SideUi = [];
  private snappingReady = false;
  private readonly modifiers = new AppModifiers();
  private selectionKey: string | null = null;
  private selectedElementIds: AppState["selectedElementIds"] = {};
  private diskHash: string | null = null;
  private savedHash: string;
  private rendered: { revision: number; layers: Awaited<ReturnType<typeof renderLayers>> } | null = null;
  private readonly actionSession = new NativeActionSession({
    hasPendingGesture: () => !!this.drawShape?.pending,
    finalize: () => this.finishGesture(),
  });
  private readonly laser = new NativeLaser();
  private eraser: NativeEraser | null = null;
  private drawShape: NativeDrawShape | null = null;
  private cursorHints: NativeCursorHints | null = null;
  private cursorHintsReady: Promise<NativeCursorHints> | null = null;
  private cursorHintListener: (() => void) | null = null;
  private cursorHintDirty = false;
  private cursorPosition: { x: number; y: number } | null = null;
  private viewportMeasured = false;
  private disposed = false;
  private flowchartSession: { before: SavedState; scene: Scene; owner: string } | null = null;
  private readonly flowchart = new AppFlowchart(this.flowchartHost());
  private recoveryHash: string | null = null;
  private checkpointNeeded = true;
  private textSession: { id: string; elementId: string; before: SavedState; beforeHash: string; owner: string } | null = null;
  constructor(document?: SceneDocument, options: { library?: LibraryStore; locale?: LocaleStore; preferences?: PreferencesStore } = {}) {
    this.libraryStore = options.library; this.localeStore = options.locale; this.preferencesStore = options.preferences;
    this.document = document ?? { type: "excalidraw", version: 2, source: "cutboard-native", elements: [], appState: {}, files: {} };
    assertElementMetadata(this.document.elements);
    this.ui = {
      width: 1280, height: 800, scale: 1, tool: "selection", toolLocked: this.document.appState.activeTool?.locked ?? false, selectedIds: [], zoom: this.document.appState.zoom?.value ?? 1, scrollX: this.document.appState.scrollX ?? 0, scrollY: this.document.appState.scrollY ?? 0, assetCatalogRevision: "", libraryRevision: "", localeRevision: "",
      fullscreen: false, commandPaletteOpen: false, zenMode: !!this.document.appState.zenModeEnabled, viewMode: !!this.document.appState.viewModeEnabled, statsOpen: false, searchOpen: false, shortcutsOpen: false, hyperlinkOpen: false, shapeSwitchOpen: false, inspectorOpen: false,
      theme: this.document.appState.theme === "dark" ? "dark" : "light", gridSize: this.document.appState.gridModeEnabled ? this.document.appState.gridSize ?? 20 : null,
      eraserActive: false, eraserOutlines: [], erasurePendingIds: [], activeEmbedId: null, pendingEmbedActivation: null, cursorHint: null, arrowLabelDrag: null, fontTopPicks: fontTopPicksState(restoreFontTopPicks(this.document.appState.fontTopPicks)),
      style: { strokeColor: "#1e1e1e", backgroundColor: "transparent", fillStyle: "hachure", strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100, fontSize: 20, fontFamily: 5, textAlign: "left" },
    };
    this.history = new DocumentHistory(this.document);
    this.savedHash = this.documentHash();
  }
  static async open(path: string, options: { library?: LibraryStore; locale?: LocaleStore; preferences?: PreferencesStore } = {}) {
    const locale = options.locale ? await options.locale.activate() : undefined;
    let body: string | null = null;
    try { body = await readFile(path, "utf8"); }
    catch (error) { if (!isMissing(error)) throw error; }
    const editablePath = editableDocumentPath(path);
    let journal: ReturnType<typeof recoveryJournalSchema.parse> | null = null;
    try { journal = recoveryJournalSchema.parse(JSON.parse(await readFile(recoveryJournalPath(path), "utf8"))); }
    catch (error) { if (!isMissing(error)) throw new EngineError("RECOVERY_INVALID", `Cannot read recovery journal for ${editablePath}: ${error instanceof Error ? error.message : String(error)}`); }
    if (journal && journal.filePath !== editablePath) throw new EngineError("RECOVERY_INVALID", "Recovery journal document identity does not match the requested file.");
    const recoveredDocument = journal ? parseDocument(journal.document) : undefined;
    let diskDocument: SceneDocument | undefined;
    if (body !== null) {
      try { diskDocument = await importDocument(path); }
      catch (error) { if (!recoveredDocument) throw error; }
    }
    const store = new DocumentStore(recoveredDocument ?? diskDocument, options);
    store.filePath = editableDocumentPath(path);
    store.diskHash = body === null || [".png", ".svg"].includes(extname(path).toLowerCase()) ? null : hash(body);
    if (journal && recoveredDocument) {
      if (diskDocument && store.documentHash(diskDocument) === store.documentHash(recoveredDocument)) {
        await unlink(recoveryJournalPath(path));
      } else {
        const diskConflict = store.diskHash !== journal.diskHash;
        store.diskHash = journal.diskHash; store.savedHash = !diskConflict && diskDocument ? store.documentHash(diskDocument) : journal.savedHash; store.refreshDirty();
        store.recovery = { path: recoveryJournalPath(path), recovered: true, diskConflict, updatedAt: journal.updatedAt };
        if (journal.textEdit) {
          const before = new Map(journal.textEdit.beforeElements.map(el => [el.id, el]));
          const created = new Set(journal.textEdit.createdIds);
          const elements = recoveredDocument.elements.filter(el => !created.has(el.id)).map(el => before.get(el.id) ?? el);
          const document = parseDocument({ ...recoveredDocument, elements });
          store.history.reset(document);
          store.document = store.history.capture(recoveredDocument, { replacement: true, appState: store.appState() }).document;
        }
      }
    }
    await store.ensureLibrary();
    if (locale) store.setLocaleRevision(locale.localeRevision);
    await store.refreshPreferences();
    return store;
  }
  async persistRecovery(): Promise<void> {
    if (!this.filePath || !this.checkpointNeeded) return;
    const path = recoveryJournalPath(this.filePath);
    const document = this.gesture?.before.document ?? this.document;
    const documentHash = this.gesture?.before.contentHash ?? this.documentHash(document);
    try {
      if (documentHash === this.savedHash) {
        await unlink(path).catch(error => { if (!isMissing(error)) throw error; });
        this.recoveryHash = null;
        this.checkpointNeeded = false;
        return;
      }
      const signature = hash(`${this.filePath}:${this.diskHash}:${this.savedHash}:${documentHash}:${this.textSession?.beforeHash ?? ""}`);
      if (this.recoveryHash === signature) { this.checkpointNeeded = false; return; }
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await chmod(dirname(path), 0o700);
      const { elements, appState, files, ...extras } = document;
      const current = new Map(elements.map(el => [el.id, el]));
      const original = this.textSession?.before.document.elements;
      const originalIds = new Set(original?.map(el => el.id));
      const textEdit = original ? { beforeElements: original.filter(el => current.get(el.id)?.version !== el.version), createdIds: elements.filter(el => !originalIds.has(el.id)).map(el => el.id), selectedIds: this.textSession!.before.ui.selectedIds } : undefined;
      await atomicWrite(path, JSON.stringify({ version: 1, filePath: this.filePath, diskHash: this.diskHash, savedHash: this.savedHash, document: JSON.parse(serializeDocument(elements, appState, files, extras)), ...(textEdit ? { textEdit } : {}), updatedAt: Date.now() }));
      this.recoveryHash = signature;
      this.checkpointNeeded = false;
      if (this.persistenceError?.startsWith("Recovery checkpoint failed:")) { this.persistenceError = null; this.revision++; }
    } catch (error) {
      const message = `Recovery checkpoint failed: ${error instanceof Error ? error.message : String(error)}`;
      if (this.persistenceError !== message) { this.persistenceError = message; this.revision++; }
    }
  }
  async releaseClient(clientId: string): Promise<boolean> {
    let failure: unknown;
    const jobs = this.generations.list(clientId).filter(job => job.owned);
    let changed = jobs.length > 0;
    for (const job of jobs) {
      try {
        const result = await this.generations.cancel(job.jobId, clientId);
        if (result.data) this.captureGenerationResult([result.iframeId]);
      } catch (error) { failure ??= error; }
    }
    if (changed) this.revision++;
    const browserReleased = this.browserCapture?.owner === clientId;
    if (browserReleased) { this.deactivateEmbed(); this.revision++; }
    if (this.embedPress?.owner === clientId) this.embedPress = null;
    const previewCleared = this.fontPreview?.owner === clientId && this.clearFontPreview();
    if (previewCleared) this.revision++;
    const opacityCleared = this.opacityPreview?.owner === clientId && this.clearOpacityPreview();
    if (opacityCleared) this.revision++;
    changed ||= !!previewCleared || !!opacityCleared || browserReleased;
    if (this.flowchartSession?.owner === clientId) { this.clearFlowchart(); this.revision++; changed = true; }
    if (this.gesture?.owner === clientId) {
      try {
        if (this.gesture.kind === "erase") this.commitErasure();
        if (this.ui.multiElementId) await this.execute("finalize", {}, { clientId }); else this.finishGesture();
        this.revision++; changed = true;
      } finally { if (this.contactOwner === clientId) this.retireContacts(); }
    }
    if (this.contactOwner === clientId) { this.retireContacts(); changed = true; }
    if (this.spaceOwner === clientId) { this.touch?.pan.setSpaceHeld(false); this.spaceOwner = null; }
    if (this.textSession?.owner === clientId) { this.commitText(); this.revision++; changed = true; }
    if (this.expireOpacityPreview()) changed = true;
    if (changed) { this.refreshDirty(); await this.persistRecovery(); }
    if (failure) throw failure;
    return changed;
  }
  private capture({ appStateOnly = false } = {}): SavedState {
    if (!this.gesture && !this.textSession) this.history.observeAppState(this.appState());
    // Navigation and idle hover outside the linear editor only write UI and app state.
    // Source element mutators still require a full scene rollback copy.
    const document = appStateOnly ? { ...this.document, appState: clone(this.document.appState) } : clone(this.document);
    return { document, ui: clone(this.ui), contentHash: this.documentHash() };
  }
  setAssetCatalogRevision(revision: string) {
    if (this.ui.assetCatalogRevision === revision) return false;
    this.ui.assetCatalogRevision = revision; this.revision++;
    if (this.rendered?.revision === this.revision - 1) this.rendered.revision = this.revision;
    return true;
  }
  setLibraryRevision(revision: string) {
    if (this.ui.libraryRevision === revision) return false;
    this.ui.libraryRevision = revision; this.revision++;
    if (this.rendered?.revision === this.revision - 1) this.rendered.revision = this.revision;
    return true;
  }
  setLocaleRevision(revision: string) {
    if (this.ui.localeRevision === revision) return false;
    this.ui.localeRevision = revision; this.revision++;
    this.rendered = null;
    return true;
  }
  preferencesFailed(error: unknown) {
    const message = `Drawing preferences could not be saved or loaded: ${error instanceof Error ? error.message : String(error)}`;
    if (this.preferencesError === message) return false;
    this.preferencesError = message; this.revision++;
    if (this.rendered?.revision === this.revision - 1) this.rendered.revision = this.revision;
    return true;
  }
  private syncFontTopPicks() {
    const next = fontTopPicksState(this.document.appState.fontTopPicks);
    if (JSON.stringify(this.ui.fontTopPicks) !== JSON.stringify(next)) this.ui.fontTopPicks = next;
  }
  private applyPreferences(saved: Awaited<ReturnType<PreferencesStore["get"]>>) {
    const before = JSON.stringify([this.ui.theme, this.ui.style, appPreferences(this.document.appState)]), theme = this.ui.theme;
    this.preferencesRevision = saved.revision;
    this.document.appState = { ...this.document.appState, ...saved.appState, ...this.pendingPreferences };
    const state = { ...getDefaultAppState(), ...this.document.appState } as AppState;
    this.ui.theme = state.theme; this.syncStyle(state); this.syncFontTopPicks();
    const clearedError = !Object.keys(this.pendingPreferences).length && this.preferencesError !== null;
    if (clearedError) this.preferencesError = null;
    if (this.persistenceError?.startsWith("PREFERENCES_FAILED:")) this.persistenceError = null;
    const changed = before !== JSON.stringify([this.ui.theme, this.ui.style, appPreferences(this.document.appState)]) || clearedError;
    if (changed) {
      this.revision++;
      if (theme === this.ui.theme && this.rendered?.revision === this.revision - 1) this.rendered.revision = this.revision;
    }
    return changed;
  }
  async refreshPreferences(revision?: string) {
    if (!this.preferencesStore || revision !== undefined && revision === this.preferencesRevision && !this.preferencesError) return false;
    try { return this.applyPreferences(await this.preferencesStore.get()); }
    catch (error) { return this.preferencesFailed(error); }
  }
  private async persistPreferences(before: AppPreferences) {
    if (!this.preferencesStore) return;
    this.pendingPreferences = { ...this.pendingPreferences, ...changedPreferences(before, appPreferences(this.appState())) };
    if (!Object.keys(this.pendingPreferences).length) return;
    try {
      const saved = await this.preferencesStore.update(this.pendingPreferences);
      this.pendingPreferences = {}; this.applyPreferences(saved);
    } catch (error) { this.preferencesFailed(error); }
  }
  private async readLocale(code?: string) {
    const { loadLocale } = await import("./locale");
    const data = this.localeStore ? code === undefined ? await this.localeStore.activate() : await this.localeStore.set(code) : { ...await loadLocale(code ?? this.language), localeRevision: hash(code ?? this.language), warnings: [] };
    this.language = data.language.code; this.setLocaleRevision(data.localeRevision);
    return { ...data, revision: this.revision };
  }
  private restore(state: SavedState, { preserveFontTopPicks = false } = {}) {
    const { assetCatalogRevision, libraryRevision, localeRevision, activeEmbedId, pendingEmbedActivation, cursorHint } = this.ui;
    const currentAppState = this.document.appState;
    this.document = clone(state.document);
    this.ui = { ...clone(state.ui), assetCatalogRevision, libraryRevision, localeRevision, activeEmbedId, pendingEmbedActivation, cursorHint };
    if (preserveFontTopPicks) {
      if (Object.hasOwn(currentAppState, "fontTopPicks")) this.document.appState.fontTopPicks = currentAppState.fontTopPicks;
      else delete this.document.appState.fontTopPicks;
      this.syncFontTopPicks();
    }
    this.selectionKey = null;
  }
  private documentHash(document = this.document) {
    return this.semanticHash.hash(document);
  }
  private restoreHistory(state: SavedState) {
    const { zoom, scrollX, scrollY, width, height, scale, theme, style, tool, lassoFromSelection } = this.ui;
    this.restore(state, { preserveFontTopPicks: true });
    Object.assign(this.ui, { zoom, scrollX, scrollY, width, height, scale, theme, style, tool, lassoFromSelection });
    delete this.ui.elementLink;
    if (this.document.appState.openDialog?.name === "elementLinkSelector") this.document.appState = { ...this.document.appState, openDialog: null };
  }
  private remember() {
    assertElementMetadata(this.document.elements);
    const capture = this.history.capture(this.document, { appState: this.appState() });
    this.document = capture.document;
    return capture.recorded;
  }
  private captureGenerationResult(ids: string[]) {
    for (const id of ids) {
      const data = this.require(id).customData?.generationData;
      this.history.rebaseCustomData(id, { generationData: data });
      const rebaseElements = (elements: readonly ExcalidrawElement[]) => elements.map(element => element.id === id && !element.isDeleted
        ? newElementWith(element, { customData: { ...element.customData, generationData: structuredClone(data) } }) : element);
      const rebase = (saved: SavedState) => {
        saved.document.elements = rebaseElements(saved.document.elements);
        saved.contentHash = this.documentHash(saved.document);
      };
      if (this.gesture) rebase(this.gesture.before);
      if (this.textSession) { rebase(this.textSession.before); this.textSession.beforeHash = this.textSession.before.contentHash; }
      if (this.flowchartSession) rebase(this.flowchartSession.before);
      for (const scene of [this.textToolGesture?.scene, this.flowchartSession?.scene]) {
        if (scene) scene.replaceAllElements(rebaseElements(scene.getElementsIncludingDeleted()), { skipValidation: true });
      }
    }
    this.checkpointNeeded = true;
  }
  private performHistory(redo: boolean) {
    const document = redo ? this.history.redo(this.document, this.appState()) : this.history.undo(this.document, this.appState());
    if (!document) return false;
    this.document = document;
    const state = { ...getDefaultAppState(), ...document.appState } as AppState;
    this.ui.gridSize = state.gridModeEnabled ? state.gridSize : null;
    this.setSelection(state);
    delete this.ui.elementLink;
    if (this.document.appState.openDialog?.name === "elementLinkSelector") this.document.appState = { ...this.document.appState, openDialog: null };
    return true;
  }
  private refreshDirty(contentHash = this.documentHash()) { this.dirty = contentHash !== this.savedHash; }
  get hasPendingGesture() { return !!this.gesture || !!this.ui.multiElementId || !!this.flowchartSession; }
  setCursorHintListener(listener: (() => void) | null) { this.cursorHintListener = listener; }
  flushCursorHint() {
    if (!this.cursorHintDirty || this.disposed) return false;
    this.cursorHintDirty = false;
    const hint = this.cursorHints?.snapshot() ?? null;
    if (JSON.stringify(this.ui.cursorHint ?? null) === JSON.stringify(hint)) return false;
    this.ui.cursorHint = hint;
    const previous = this.revision++;
    if (this.rendered?.revision === previous) this.rendered.revision = this.revision;
    return true;
  }
  private async getCursorHints() {
    this.cursorHintsReady ??= NativeCursorHints.create(() => {
      if (this.disposed) return;
      this.cursorHintDirty = true;
      this.cursorHintListener?.();
    }).then(hints => {
      if (this.disposed) { hints.dispose(); throw new EngineError("ENGINE_CLOSED", "The drawing engine has closed."); }
      this.cursorHints = hints;
      if (this.viewportMeasured) hints.setViewport({ left: 0, top: 0, width: this.ui.width, height: this.ui.height }, { width: 28, height: 28 });
      if (this.cursorPosition) hints.pointerMove(this.cursorPosition);
      return hints;
    });
    return this.cursorHintsReady;
  }
  private moveCursorHint(point: { x: number; y: number }) {
    this.cursorPosition = point;
    this.cursorHints?.pointerMove(point);
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true; this.cursorHintListener = null;
    this.cursorHints?.dispose(); this.ui.cursorHint = null;
    this.freehand?.dispose(); this.touch?.dispose();
    this.clearOpacityPreview();
  }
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
    const editingText = this.document.elements.find(el => el.id === this.textSession?.elementId);
    return { ...state, width: this.ui.width, height: this.ui.height, offsetLeft: 0, offsetTop: 0, scrollX: this.ui.scrollX, scrollY: this.ui.scrollY, theme: this.ui.theme, activeTool: { ...state.activeTool, type: this.ui.tool, locked: this.ui.toolLocked, fromSelection: this.ui.tool === "lasso" && !!this.ui.lassoFromSelection }, newElement: this.drawShape?.pending ? this.drawShape.preview : state.newElement, zoom: { value: this.ui.zoom }, ...groupState, selectedLinearElement, editingTextElement: editingText?.type === "text" && isNonDeletedElement(editingText) ? editingText : this.textToolGesture?.state.editingTextElement ?? null, gridSize: this.ui.gridSize ?? state.gridSize ?? 20, gridModeEnabled: this.ui.gridSize !== null,
      currentItemStrokeColor: style.strokeColor ?? state.currentItemStrokeColor, currentItemBackgroundColor: style.backgroundColor ?? state.currentItemBackgroundColor,
      currentItemFillStyle: style.fillStyle ?? state.currentItemFillStyle, currentItemStrokeWidthKey: style.strokeWidth !== undefined ? style.strokeWidth <= 1 ? "thin" : style.strokeWidth <= 2 ? "medium" : "bold" : state.currentItemStrokeWidthKey,
      currentItemRoughness: style.roughness ?? state.currentItemRoughness, currentItemOpacity: style.opacity ?? state.currentItemOpacity,
      currentItemStrokeStyle: style.strokeStyle ?? state.currentItemStrokeStyle, currentItemStartArrowhead: style.startArrowhead !== undefined ? style.startArrowhead : state.currentItemStartArrowhead,
      currentItemEndArrowhead: style.endArrowhead !== undefined ? style.endArrowhead : state.currentItemEndArrowhead, currentItemArrowType: style.arrowType ?? state.currentItemArrowType,
      currentItemFontFamily: style.fontFamily ?? state.currentItemFontFamily, currentItemFontSize: style.fontSize ?? state.currentItemFontSize, currentItemTextAlign: style.textAlign ?? state.currentItemTextAlign,
      currentItemRoundness: style.roundness === undefined ? state.currentItemRoundness : style.roundness === "round" || style.roundness && typeof style.roundness === "object" ? "round" : "sharp",
    } as AppState;
  }
  private syncStyle(state: AppState) {
    const fontFamily = fontFamilySchema.safeParse(state.currentItemFontFamily).data ?? DEFAULT_FONT_FAMILY;
    this.ui.style = { ...this.ui.style, strokeColor: state.currentItemStrokeColor, backgroundColor: state.currentItemBackgroundColor, fillStyle: state.currentItemFillStyle, strokeWidth: getStrokeWidthByKey("rectangle", state.currentItemStrokeWidthKey), strokeStyle: state.currentItemStrokeStyle, roughness: state.currentItemRoughness, opacity: state.currentItemOpacity, fontSize: state.currentItemFontSize, fontFamily, textAlign: state.currentItemTextAlign, startArrowhead: state.currentItemStartArrowhead, endArrowhead: state.currentItemEndArrowhead, arrowType: state.currentItemArrowType, roundness: state.currentItemRoundness };
  }
  async getEmbedElement(id: string, mode: "display" | "interaction" = "interaction") {
    const element = this.document.elements.find(element => element.id === id && !element.isDeleted && !element.locked);
    if (!element) return null;
    if (element.type === "iframe") {
      const prepared = await this.embedGenerations.prepare(element, this.ui.theme, { localeRevision: this.ui.localeRevision, generation: this.generations.runtime.get(id) });
      return prepared && (mode === "display" || prepared.interactive) ? element : null;
    }
    return resolveEmbed(element, this.ui.theme).status === "ready" ? element : null;
  }
  private async embedPlans(elements = this.document.elements, state = this.appState()) {
    this.embedGenerations.retain(elements);
    const prepared = await Promise.all(elements.filter(element => element.type === "iframe" && !element.isDeleted).map(element =>
      this.embedGenerations.prepare(element, state.theme, { localeRevision: this.ui.localeRevision, generation: this.generations.runtime.get(element.id) })));
    return layoutEmbeds(elements, state, { elementsPendingErasure: new Set(this.ui.erasurePendingIds),
      preparedGenerations: new Map(prepared.flatMap(display => display ? [[display.id, display] as const] : [])),
      generationStreams: new Map(elements.flatMap(element => {
        const stream = this.generations.stream(element.id);
        return stream ? [[element.id, stream] as const] : [];
      })) });
  }
  private deactivateEmbed() {
    const changed = !!this.ui.activeEmbedId || !!this.ui.pendingEmbedActivation;
    this.ui.activeEmbedId = null; this.ui.pendingEmbedActivation = null;
    this.pendingEmbedVersion = null; this.browserCapture = null; this.embedPress = null;
    return changed;
  }
  private async validateEmbedActivation() {
    if (this.ui.activeEmbedId && !await this.getEmbedElement(this.ui.activeEmbedId)) return this.deactivateEmbed();
    const pending = this.ui.pendingEmbedActivation;
    if (!pending) return false;
    const element = await this.getEmbedElement(pending.id);
    if (element && `${element.version}:${element.versionNonce}` === this.pendingEmbedVersion) return false;
    this.ui.pendingEmbedActivation = null; this.pendingEmbedVersion = null;
    return true;
  }
  private async activateEmbed(id: string) {
    if (!await this.getEmbedElement(id)) throw new EngineError("EMBED_UNAVAILABLE", "Choose an unlocked embed with interactive, approved content.");
    this.deactivateEmbed(); this.ui.activeEmbedId = id; this.ui.selectedIds = [id];
    this.document.appState = { ...this.document.appState, newElement: null, selectionElement: null };
  }
  private browserPointer(p: Params<"ui.pointer">, id: string) {
    const point = sceneCoordsToViewportCoords({ sceneX: p.x, sceneY: p.y }, this.appState());
    return { embedId: id, browserPointer: { phase: p.phase, x: point.x, y: point.y, button: p.button === 1 ? "middle" : p.button === 2 ? "right" : "left", ...(p.clickCount !== undefined ? { clickCount: p.clickCount } : {}), shift: !!p.shift, ctrl: !!p.ctrl, alt: !!p.alt }, pointerPhase: p.phase, pointerMode: "samples", revision: this.revision };
  }
  /** Canvas receives activation clicks; only later presses enter the browser. */
  private async routeEmbedPointer(p: Params<"ui.pointer">, owner: string): Promise<Record<string, unknown> | null> {
    const capture = this.browserCapture;
    if (capture && p.phase !== "down") {
      if (capture.owner !== owner) throw new EngineError("BUSY", "This browser pointer belongs to another connected client.");
      if (!await this.getEmbedElement(capture.id)) { this.deactivateEmbed(); this.revision++; return { handled: true, pointerPhase: p.phase, revision: this.revision }; }
      const result = this.browserPointer(p, capture.id);
      if (p.phase === "up") this.browserCapture = null;
      return result;
    }
    if (p.phase === "down") {
      if (capture && capture.owner !== owner) throw new EngineError("BUSY", "This browser pointer belongs to another connected client.");
      const hit = this.hitTest().getElementAtPosition(p.x, p.y);
      const ready = hit && await this.getEmbedElement(hit.id);
      if (ready && ready.id === this.ui.activeEmbedId) {
        this.embedPress = null; this.browserCapture = { id: ready.id, owner };
        return this.browserPointer(p, ready.id);
      }
      const changed = this.deactivateEmbed();
      if (changed) this.revision++;
      this.embedPress = { ...p, owner, timeStamp: p.timeStamp ?? Date.now() };
      return null;
    }
    if (p.phase !== "up") return null;
    const press = this.embedPress;
    if (press?.owner !== owner) return null;
    this.embedPress = null;
    if (press.button || !["selection", "lasso", "laser"].includes(this.ui.tool) || this.ui.elementLink) return null;
    const elapsed = (p.timeStamp ?? Date.now()) - press.timeStamp;
    if (elapsed < 0 || elapsed > 300 || Math.hypot(p.x - press.x, p.y - press.y) > DRAGGING_THRESHOLD) return null;
    const hit = this.hitTest().getElementAtPosition(press.x, press.y), element = hit && await this.getEmbedElement(hit.id);
    if (!element) return null;
    const center = !p.alt && !p.shift && !p.ctrl && p.x >= element.x + element.width / 3 && p.x <= element.x + 2 * element.width / 3 && p.y >= element.y + element.height / 3 && p.y <= element.y + 2 * element.height / 3;
    if (!this.ui.viewMode && this.ui.tool !== "laser" && !center) return null;
    // A qualifying click has no canvas edit; leave activation selection to the delayed acknowledgement.
    if (this.gesture) this.cancelGesture();
    if (this.ui.tool === "laser") this.laser.end();
    const token = randomUUID(), readyAt = Date.now() + 100;
    this.ui.pendingEmbedActivation = { id: element.id, token, readyAt };
    const accepted = element;
    this.pendingEmbedVersion = `${accepted.version}:${accepted.versionNonce}`;
    this.revision++; this.refreshDirty();
    return { embedId: element.id, embedActivationDelay: 100, embedActivationToken: token, pointerPhase: p.phase, revision: this.revision };
  }
  private install(scene: Scene) { this.document.elements = [...scene.getElementsIncludingDeleted()]; }
  private selected(ids?: string[], includeBound = true) {
    const wanted = new Set(ids ?? this.ui.selectedIds);
    const missing = new Set(wanted);
    const elements = this.document.elements.filter(el => {
      if (el.isDeleted) return false;
      missing.delete(el.id);
      return wanted.has(el.id) || includeBound && "containerId" in el && el.containerId !== null && wanted.has(el.containerId);
    });
    if (missing.size) throw new EngineError("NOT_FOUND", `Unknown element: ${missing.values().next().value}`);
    return elements;
  }
  private movingElements() {
    return [...new Map(this.selected().flatMap(el => isFrameLikeElement(el) ? [el, ...getFrameChildren(this.document.elements, el.id)] : [el]).map(el => [el.id, el])).values()];
  }
  private require(id: string) {
    const element = this.document.elements.find(el => el.id === id && !el.isDeleted);
    if (!element) throw new EngineError("NOT_FOUND", `Unknown element: ${id}`);
    return element;
  }
  private patch(id: string, fields: Record<string, unknown>, updateBindings = true, sharedScene?: Scene) {
    const scene = sharedScene ?? this.scene(), el = scene.getNonDeletedElementsMap().get(id);
    if (!el) throw new EngineError("NOT_FOUND", `Unknown element: ${id}`);
    const parsed = elementFieldsSchema.safeParse(fields);
    if (!parsed.success) throw new EngineError("INVALID_PARAMS", parsed.error.message);
    assertMutableElementFields(fields);
    if (el.type === "image" && "fileId" in fields && (typeof parsed.data.fileId !== "string" || !parsed.data.fileId.length)) throw new EngineError("INVALID_PARAMS", "Image fileId must be a nonempty string.");
    if (el.type === "text" && typeof parsed.data.text === "string" && parsed.data.originalText === undefined) parsed.data.originalText = parsed.data.text;
    const next = scene.mutateElement(el, parsed.data as ElementUpdate<ExcalidrawElement>);
    if (next.type === "text") {
      redrawTextBoundingBox(next, next.containerId ? scene.getNonDeletedElementsMap().get(next.containerId) ?? null : null, scene, renderEnvironment());
    }
    if (updateBindings && isNonDeletedElement(next)) updateBoundElements(next, scene, { renderEnvironment: renderEnvironment() });
    if (!sharedScene) this.install(scene);
  }
  private uncropImages(ids: string[]) {
    const images = this.selected(ids, false).map(element => {
      if (element.type !== "image") throw new EngineError("INVALID_PARAMS", "Uncrop requires an image element.");
      return element;
    });
    if (!images.length) return [];
    const scene = this.scene(), map = scene.getNonDeletedElementsMap();
    for (const image of images) {
      const restored = getUncroppedImageElement(image, map);
      this.patch(image.id, { x: restored.x, y: restored.y, width: restored.width, height: restored.height, crop: null }, true, scene);
    }
    this.install(scene);
    return images.map(image => image.id);
  }
  private create(fragments: Record<string, unknown>[]) {
    const knownIds = new Set(this.document.elements.map(el => el.id));
    const defaultRoundness = this.ui.style.roundness === undefined ? this.appState().currentItemRoundness : undefined;
    const skeletons = fragments.map(fragment => {
      const { arrowType, ...style } = this.ui.style;
      const roundness = fragment.roundness !== undefined ? fragment.roundness : fragment.type === "arrow" && arrowType === "sharp" ? null : style.roundness === "round" ? { type: fragment.type === "rectangle" ? 3 : 2 } : style.roundness === "sharp" ? null : style.roundness;
      const fields = elementFieldsSchema.safeParse({ ...style, ...(roundness !== undefined ? { roundness } : {}), ...(fragment.type === "arrow" && arrowType ? { elbowed: arrowType === "elbow", roundness: arrowType === "round" ? { type: 2 } : null } : {}), ...fragment });
      if (!fields.success) throw new EngineError("INVALID_PARAMS", fields.error.message);
      if (!fields.data.type) throw new EngineError("INVALID_PARAMS", "Each element needs a type.");
      if (fields.data.roundness === undefined && canChangeRoundness(fields.data.type)) fields.data.roundness = defaultRoundness === "round" ? { type: isUsingAdaptiveRadius(fields.data.type) ? ROUNDNESS.ADAPTIVE_RADIUS : ROUNDNESS.PROPORTIONAL_RADIUS } : null;
      if (fields.data.type === "text" && typeof fields.data.text !== "string") throw new EngineError("INVALID_PARAMS", "Text elements need text.");
      if (fields.data.type === "image" && (typeof fields.data.fileId !== "string" || !fields.data.fileId.length)) throw new EngineError("INVALID_PARAMS", "Image elements need a nonempty fileId. Import an image first.");
      if (fields.data.type === "frame" || fields.data.type === "magicframe") {
        const children = frameChildrenSchema.safeParse(fields.data.children);
        if (!children.success) throw new EngineError("INVALID_PARAMS", children.error.message);
        fields.data.children = children.data;
      }
      const id = fields.data.id ?? randomUUID();
      if (knownIds.has(id)) throw new EngineError("DUPLICATE_ID", `Element id already exists: ${id}`);
      knownIds.add(id);
      return { x: 0, y: 0, ...fields.data, id };
    });
    const elements = convertToExcalidrawElements(skeletons as ExcalidrawElementSkeleton[], { regenerateIds: false, renderEnvironment: renderEnvironment() });
    if (elements.length < fragments.length) throw new EngineError("INVALID_PARAMS", "Upstream could not construct every requested element.");
    const skeletonMap = new Map(skeletons.map(item => [item.id, item]));
    for (const el of elements) {
      if (el.type === "text" && !fontFamilySchema.safeParse(el.fontFamily).success) throw new EngineError("INVALID_PARAMS", `Unsupported font family in generated text: ${el.fontFamily}`);
      const raw = skeletonMap.get(el.id);
      if (raw) for (const [key, value] of Object.entries(raw)) if (!(key in el)) Reflect.set(el, key, value);
    }
    assertElementMetadata(elements);
    this.document.elements = [...this.document.elements, ...elements];
    const map = new Map(this.document.elements.map(element => [element.id, element]));
    for (const element of elements) {
      const text = getBoundTextElement(element, map), frame = element.frameId ? map.get(element.frameId) : undefined;
      if (text && frame && isFrameLikeElement(frame) && text.frameId !== frame.id) this.document.elements = addElementsToFrame(this.document.elements, [element, text], frame);
    }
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
  private async migrateLibrary(document: SceneDocument) {
    if (this.libraryStore) {
      const result = await this.libraryStore.migrate(document.cutboardLibrary, document.files);
      this.setLibraryRevision(result.libraryRevision);
      return;
    }
    if (Array.isArray(document.cutboardLibrary) && document.cutboardLibrary.length) {
      const receipt = hash(JSON.stringify([document.cutboardLibrary, document.files]));
      if (!this.memoryLibraryMigrations.has(receipt)) {
        const incoming = parseLibraryDocument({ type: "excalidrawlib", version: 2, libraryItems: document.cutboardLibrary, files: document.files }).items;
        const known = new Set(this.memoryLibrary.map(item => item.id));
        this.memoryLibrary = [...this.memoryLibrary, ...incoming.filter(item => !known.has(item.id))];
        this.memoryLibraryMigrations.add(receipt);
      }
    }
    this.setLibraryRevision(hash(JSON.stringify(this.memoryLibrary)));
  }
  private async ensureLibrary() {
    if (this.libraryReady) return;
    await this.migrateLibrary(this.document); this.libraryReady = true;
  }
  private async readLibrary() {
    await this.ensureLibrary();
    if (this.libraryStore) return this.libraryStore.get();
    return { items: this.memoryLibrary, libraryRevision: this.ui.libraryRevision };
  }
  private async librarySelection(ids: string[]) {
    await this.ensureLibrary();
    return this.libraryStore ? this.libraryStore.selection(ids) : prepareLibrarySelection(this.memoryLibrary, ids);
  }
  private filesFor(elements: readonly ExcalidrawElement[], files = this.document.files) {
    const ids = new Set(elements.flatMap(el => el.type === "image" && el.fileId ? [el.fileId] : []));
    return Object.fromEntries(Object.entries(files).filter(([id]) => ids.has(id as FileId)));
  }
  private mergeImageFiles(elements: readonly ExcalidrawElement[], files: BinaryFiles) {
    const mapping = new Map<FileId, FileId>();
    for (const file of Object.values(files)) {
      const current = this.document.files[file.id];
      const id = current && (current.dataURL !== file.dataURL || current.mimeType !== file.mimeType) ? hash(`${file.mimeType}\0${file.dataURL}`) as FileId : file.id;
      mapping.set(file.id, id);
      this.document.files = { ...this.document.files, [id]: { ...file, id } };
    }
    return elements.map(el => el.type === "image" && el.fileId && mapping.get(el.fileId) !== undefined ? newElementWith(el, { fileId: mapping.get(el.fileId)! }) : el);
  }
  private insertElements(incoming: readonly ExcalidrawElement[], files: BinaryFiles, x: number, y: number, randomizeSeed = true) {
    const elements = this.mergeImageFiles(incoming, files), bounds = getCommonBounds(elements);
    const copies = duplicateElements({ type: "everything", elements, randomizeSeed, preserveFrameChildrenOrder: true }).duplicatedElements.map(el => newElementWith(el, { x: el.x - bounds[0] + x, y: el.y - bounds[1] + y }));
    this.document.elements.push(...copies); syncInvalidIndices(this.document.elements);
    this.ui.selectedIds = copies.filter(el => !("containerId" in el && el.containerId)).map(el => el.id);
    return this.ui.selectedIds;
  }
  private async libraryItems() {
    const catalog = await this.readLibrary(), items = catalog.items;
    this.setLibraryRevision(catalog.libraryRevision);
    for (const id of this.libraryPreviews.keys()) if (!items.some(item => item.id === id)) this.libraryPreviews.delete(id);
    const previews = await Promise.all(items.map(async item => {
      const files = { ...this.filesFor(item.elements), ...item.files };
      const signature = hash(JSON.stringify([item.elements, files]));
      let cached = this.libraryPreviews.get(item.id);
      if (!cached || cached.signature !== signature) {
        const svg = await renderDocumentSvg(item.elements, { exportEmbedScene: false, exportBackground: false, exportWithDarkMode: false }, files);
        const width = Number(svg.match(/\bwidth="([\d.]+)"/)?.[1]), height = Number(svg.match(/\bheight="([\d.]+)"/)?.[1]);
        if (!Number.isFinite(width) || !Number.isFinite(height)) throw new EngineError("UPSTREAM_CONTRACT_CHANGED", "Library preview SVG has no dimensions.");
        cached = { signature, preview: { svg, width, height } }; this.libraryPreviews.set(item.id, cached);
      }
      return { ...clone(item), preview: cached.preview };
    }));
    return { items: previews, libraryRevision: catalog.libraryRevision, revision: this.revision };
  }
  private async insertImage(bytes: Buffer, mimeType: string, position: { x: number; y: number; width?: number; positioning?: "top-left" | "cursor" }, customData?: Record<string, unknown>) {
    const image = await prepareImageFile(new File([Uint8Array.from(bytes)], "image", { type: mimeType }), this.document.files);
    return this.insertPreparedImage(image, position, customData);
  }
  private insertPreparedImage(image: Awaited<ReturnType<typeof prepareImageFile>>, position: { x: number; y: number; width?: number; positioning?: "top-left" | "cursor" }, customData?: Record<string, unknown>) {
    const before = this.capture();
    try {
      const result = this.addImage(image, position, customData);
      this.remember(); this.revision++; this.checkpointNeeded = true; this.refreshDirty();
      return { ...result, revision: this.revision };
    } catch (error) { this.restore(before); throw error; }
  }
  private addImage(image: Awaited<ReturnType<typeof prepareImageFile>>, position: { x: number; y: number; width?: number; positioning?: "top-left" | "cursor" }, customData?: Record<string, unknown>) {
    const frameId = position.positioning === "cursor" ? this.imageFrameAt(position) : null;
    const result = this.appendImage(image, position, customData);
    if (position.positioning === "cursor") this.positionImages([{ id: result.ids[0]!, image }], position, frameId);
    return result;
  }
  private imageSize(fileId: string) {
    const file = this.document.files[fileId];
    if (!file) return;
    const cached = this.imageSizes.get(file);
    if (cached && cached.dataURL === file.dataURL && cached.mimeType === file.mimeType) return cached;
  }
  private appendImage(image: Awaited<ReturnType<typeof prepareImageFile>>, position: { x: number; y: number; width?: number; positioning?: "top-left" | "cursor" }, customData?: Record<string, unknown>) {
    const { fileId, width: naturalWidth, height: naturalHeight } = image;
    this.document.files = { ...this.document.files, [fileId]: this.document.files[fileId] ?? image.file };
    const width = position.positioning === "cursor" ? 100 / this.ui.zoom : position.width ?? Math.min(naturalWidth, 1024);
    const height = position.positioning === "cursor" ? width : width * naturalHeight / naturalWidth;
    const ids = this.create([{ type: "image", x: position.x, y: position.y, width, height, roundness: null, fileId, status: "saved", scale: [1, 1], ...(customData ? { customData } : {}) }]);
    const file = this.document.files[fileId]!;
    this.imageSizes.set(file, { dataURL: file.dataURL, mimeType: file.mimeType, width: naturalWidth, height: naturalHeight });
    return { ids, fileId };
  }
  private imageFrameAt(point: { x: number; y: number }) {
    const [x, y] = getGridPoint(point.x, point.y, this.modifiers.get().ctrlOrCmd ? null : this.ui.gridSize as NullableGridSize);
    return this.hitTest().getTopLayerFrameAtSceneCoords({ x, y })?.id ?? null;
  }
  private positionImages(images: { id: string; image: Awaited<ReturnType<typeof prepareImageFile>> }[], point: { x: number; y: number }, frameId: string | null) {
    const scene = this.scene(), map = scene.getNonDeletedElementsMap();
    const placed = layoutPastedImages({ images: images.map(({ id, image }) => {
      const element = map.get(id);
      if (element?.type !== "image") throw new EngineError("INVALID_STATE", "Image insertion did not create an image.");
      return { element, naturalWidth: image.width, naturalHeight: image.height };
    }), appState: this.appState(), point });
    const ids = new Set(images.map(image => image.id));
    scene.replaceAllElements(scene.getElementsIncludingDeleted().filter(element => !ids.has(element.id)));
    for (const element of placed) {
      scene.insertElementsAtIndex([newElementWith(element, { frameId })], frameId ? getFrameChildrenInsertionIndex(scene.getElementsIncludingDeleted(), frameId) : null);
    }
    this.install(scene); this.ui.selectedIds = [...ids];
    this.ui.tool = this.appState().preferredSelectionTool.type; this.ui.lassoFromSelection = false;
  }
  private async insertImages(p: Params<"add_images">) {
    const prepared = await Promise.allSettled(p.paths.map(path => prepareImagePath(path, this.document.files)));
    const images: Awaited<ReturnType<typeof prepareImageFile>>[] = [], warnings: string[] = [];
    for (const [index, result] of prepared.entries()) {
      if (result.status === "fulfilled") images.push(result.value);
      else warnings.push(`${p.paths[index]}: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`);
    }
    if (!images.length) return { ids: [], warnings, revision: this.revision };
    const before = this.capture();
    try {
      const frameId = this.imageFrameAt(p);
      const placements = images.map(image => ({ id: this.appendImage(image, { ...p, positioning: "cursor" }).ids[0]!, image }));
      this.positionImages(placements, p, frameId);
      this.remember(); this.revision++; this.checkpointNeeded = true; this.refreshDirty();
      return { ids: placements.map(item => item.id), warnings, revision: this.revision };
    } catch (error) { this.restore(before); throw error; }
  }
  private paste(p: Params<"paste">, plan: PreparedClipboardPaste) {
    let ids: string[];
    switch (plan.kind) {
      case "chart": {
        this.ui.chartDialog = { id: randomUUID(), rawText: plan.text, data: plan.data, chartTypes: plan.chartTypes, colorSeed: Math.random() };
        return { ids: [], dialogId: this.ui.chartDialog.id, warnings: plan.warnings };
      }
      case "elements": {
        if (!plan.elements.length) return { ids: [], warnings: plan.warnings };
        const bounds = getCommonBounds(plan.elements);
        ids = this.insertElements(plan.elements, plan.files, p.x - (bounds[2] - bounds[0]) / 2, p.y - (bounds[3] - bounds[1]) / 2, !plan.retainSeed);
        break;
      }
      case "image": {
        ids = this.addImage(plan.image, { x: p.x, y: p.y, positioning: "cursor" }).ids;
        break;
      }
      case "embeddables": {
        const scene = this.scene(), state = this.appState();
        let nextX = p.x;
        const elements = plan.links.map(link => {
          const [x, y] = getGridPoint(nextX, p.y, this.modifiers.get().ctrlOrCmd ? null : this.ui.gridSize as NullableGridSize);
          const element = newEmbeddableElement({ type: "embeddable", link: link.link, x, y, width: link.width, height: link.height,
            strokeColor: "transparent", backgroundColor: "transparent", fillStyle: state.currentItemFillStyle,
            strokeWidth: getStrokeWidthByKey("embeddable", state.currentItemStrokeWidthKey), strokeStyle: state.currentItemStrokeStyle,
            roughness: state.currentItemRoughness, opacity: state.currentItemOpacity, locked: false,
            roundness: state.currentItemRoundness === "round" ? { type: isUsingAdaptiveRadius("embeddable") ? ROUNDNESS.ADAPTIVE_RADIUS : ROUNDNESS.PROPORTIONAL_RADIUS } : null,
          });
          nextX = element.x + element.width + 20;
          return element;
        });
        scene.insertElementsAtIndex(elements, null); this.install(scene);
        ids = elements.map(element => element.id); this.ui.selectedIds = ids;
        break;
      }
      case "text": {
        const layout = layoutClipboardText({
          ...plan, point: p, appState: this.appState(), elements: this.document.elements,
          viewport: nativeViewport(this.ui.width, this.sideUi),
          frameAt: (point, scene) => new SceneHitTest(scene.getElementsIncludingDeleted(), this.appState(), { editorInterface: this.editorInterface() }).getTopLayerFrameAtSceneCoords(point),
        });
        const scene = this.scene();
        for (const element of layout.elements) scene.insertElementsAtIndex([element], element.frameId ? getFrameChildrenInsertionIndex(scene.getElementsIncludingDeleted(), element.frameId) : null);
        this.install(scene);
        ids = Object.keys(layout.selectedElementIds).filter(id => layout.selectedElementIds[id]);
        if (layout.elements.length) this.ui.selectedIds = ids;
        break;
      }
    }
    if (ids.length) { this.ui.tool = this.appState().preferredSelectionTool.type; this.ui.lassoFromSelection = false; }
    return { ids, warnings: plan.warnings };
  }
  private chartElements(p: Params<"chart_preview">) {
    const dialog = this.ui.chartDialog;
    if (!dialog) throw new EngineError("NO_CHART_DIALOG", "Paste a spreadsheet before choosing a chart.");
    if (p.dialogId && p.dialogId !== dialog.id) throw new EngineError("CHART_DIALOG_CONFLICT", "The pasted spreadsheet changed. Choose a chart from the current dialog.");
    const colorSeed = p.colorSeed ?? dialog.colorSeed;
    const elements = p.type === "plaintext"
      ? [newTextElement({ text: dialog.rawText, x: 0, y: 0, renderEnvironment: renderEnvironment() })]
      : renderChart(dialog.data, { type: p.type, x: 0, y: 0, colorSeed });
    return { elements, colorSeed, dialogId: dialog.id };
  }
  private hit(x: number, y: number, includeLocked = false) {
    return this.hitTest().getElementAtPosition(x, y, { includeLockedElements: includeLocked });
  }
  private hits(x: number, y: number) {
    return this.hitTest().getElementsAtPosition(x, y);
  }
  private editorInterface(): EditorInterface {
    return { formFactor: "desktop", desktopUIMode: "full", userAgent: { isMobileDevice: false, platform: "unknown" }, isTouchScreen: this.isTouchScreen, canFitSidebar: true, isLandscape: this.ui.width >= this.ui.height };
  }
  private hitTest() {
    const state = this.appState();
    return new SceneHitTest(this.document.elements, state, { editorInterface: this.editorInterface(), frameNameBounds: element => layoutFrameLabel(element, state)?.bounds ?? null });
  }
  private textAt(x: number, y: number) {
    const query = this.hitTest();
    return query.getTextElementAtPosition(x, y) ?? query.getTextBindableContainerAtPosition(x, y);
  }
  private cycleTarget(p: Params<"ui.pointer">) {
    if (!p.alt) return null;
    const selection = this.selectionTool();
    // The pinned classifier is private to the DOM controller, but has no DOM effects.
    const classifier: unknown = Reflect.get(selection, "getSelectionCycleTarget");
    if (typeof classifier !== "function") throw new EngineError("UPSTREAM_HOST_CHANGED", "The upstream selection cycle classifier changed.");
    const classify = classifier as (event: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }, hits: ReturnType<DocumentStore["hits"]>) => ReturnType<DocumentStore["hits"]>[number] | null;
    return classify.call(selection, { altKey: !!p.alt, ctrlKey: !!p.ctrl, metaKey: !!p.ctrl, shiftKey: !!p.shift }, this.hits(p.x, p.y));
  }
  private selectionTool() {
    const values = { state: this.appState(), scene: this.scene(), editorInterface: this.editorInterface(), renderEnvironment: renderEnvironment() };
    return new AppSelectionTool(this.selectionHost(values) as unknown as ConstructorParameters<typeof AppSelectionTool>[0]);
  }
  private selectionHost(values: Record<string, unknown>) {
    return new Proxy(values, { get(target, key) {
      if (typeof key === "string" && Object.hasOwn(target, key)) return target[key];
      throw new EngineError("UPSTREAM_HOST_CHANGED", `Selection requires a new host property: ${String(key)}`);
    } });
  }
  private arrowText(scene = this.scene(), state = this.appState()) {
    const query = new SceneHitTest(scene.getElementsIncludingDeleted(), state, { editorInterface: this.editorInterface(), frameNameBounds: element => layoutFrameLabel(element, state)?.bounds ?? null });
    const values: Record<string, unknown> = {
      get state() { return state; }, scene,
      focusContainer: () => {},
      getEffectiveGridSize: () => state.gridModeEnabled ? state.gridSize : null,
      getElementsAtPosition: (...args: Parameters<SceneHitTest["getElementsAtPosition"]>) => query.getElementsAtPosition(...args),
      hitElement: (...args: Parameters<SceneHitTest["hitElement"]>) => query.hitElement(...args),
      cursor: { set: (cursor: string) => { if (this.ui.arrowLabelDrag && cursor === "grabbing") this.ui.arrowLabelDrag.cursor = cursor; } },
      setState: (patch: Partial<AppState>) => {
        state = { ...state, ...patch };
        if ("selectedLinearElement" in patch) this.setLinearEditor(patch.selectedLinearElement ?? null);
      },
    };
    const app = this.selectionHost(values), controller = new AppArrowText(app as unknown as ConstructorParameters<typeof AppArrowText>[0]);
    values.arrowText = controller;
    return { controller, app: app as unknown as AppClassProperties };
  }
  private arrowLabelDrag(state?: AppState, pointer = this.lastPointer): EditorUi["arrowLabelDrag"] {
    const arrow = this.ui.selectedIds.length === 1 ? this.document.elements.find(element => element.id === this.ui.selectedIds[0] && !element.isDeleted) : null;
    if (!arrow || !isArrowElement(arrow) || !isNonDeletedElement(arrow) || arrow.locked || this.textSession || this.ui.viewMode || !["selection", "lasso"].includes(this.ui.tool) || !arrow.boundElements?.some(element => element.type === "text")) {
      return null;
    }
    const currentState = state ?? this.appState();
    const map = new Map(this.document.elements.filter(isNonDeletedElement).map(element => [element.id, element]));
    const text = getBoundTextElement(arrow, map);
    if (text) {
      let cursor: NonNullable<EditorUi["arrowLabelDrag"]>["cursor"] = null;
      if (this.gesture?.kind === "label") cursor = this.ui.arrowLabelDrag?.cursor ?? null;
      else if (!this.gesture && pointer && currentState.selectedLinearElement) {
        const { x, y } = pointer, editor = currentState.selectedLinearElement;
        const point = LinearElementEditor.getPointIndexUnderCursor(arrow, map, currentState.zoom, x, y);
        if (!LinearElementEditor.isPointHandle(arrow, point) && !LinearElementEditor.getSegmentMidpointHitCoords(editor, { x, y }, currentState, map)
          && new SceneHitTest(this.document.elements, currentState, { editorInterface: this.editorInterface(), frameNameBounds: element => layoutFrameLabel(element, currentState)?.bounds ?? null }).isBoundTextGrabbable(arrow, x, y)) cursor = "grab";
      }
      const position = LinearElementEditor.getBoundTextElementPosition(arrow, text, map);
      return { arrowId: arrow.id, textId: text.id, ...position, width: text.width, height: text.height, cursor };
    }
    return null;
  }
  private refreshArrowLabelDrag() {
    const next = this.arrowLabelDrag();
    if (JSON.stringify(next) === JSON.stringify(this.ui.arrowLabelDrag)) return false;
    this.ui.arrowLabelDrag = next;
    return true;
  }
  private idleLinearHover(p: Params<"ui.pointer">) {
    if (p.phase !== "move" || p.button && p.button !== 0 || !["selection", "lasso"].includes(this.ui.tool)
      || this.ui.selectedIds.length !== 1 || this.gesture || this.textSession || this.textToolGesture || this.ui.multiElementId
      || this.flowchartSession || this.flowchart.isCreatingChart || this.ui.elementLink || this.ui.viewMode || this.fontPreview) return null;
    const stored = this.document.appState, editor = stored.selectedLinearElement;
    if (!editor || editor.elementId !== this.ui.selectedIds[0] || editor.isDragging || editor.draggedFocusPointBinding
      || stored.newElement || stored.multiElement || stored.selectionElement || stored.selectedElementsAreBeingDragged || stored.editingTextElement) return null;
    const element = this.document.elements.find(element => element.id === editor.elementId && !element.isDeleted);
    if (!element || !isLinearElement(element) || element.locked || editor.elbowed !== isElbowArrow(element) || element.points.length < 2 || element.points[0]![0] !== 0 || element.points[0]![1] !== 0) return null;
    const state = this.appState();
    if (Object.keys(state.selectedElementIds).some(id => id !== element.id && state.selectedElementIds[id])) return null;
    const map = new Map(this.document.elements.filter(isNonDeletedElement).map(element => [element.id, element]));
    const hoverPointIndex = LinearElementEditor.getPointIndexUnderCursor(element, map, state.zoom, p.x, p.y);
    const midpoint = LinearElementEditor.isPointHandle(element, hoverPointIndex) ? null : LinearElementEditor.getSegmentMidpointHitCoords(editor, p, state, map);
    const nextEditor = { ...editor, hoverPointIndex, segmentMidPointHoveredCoords: midpoint };
    const bindingEnabled = state.bindingPreference === "enabled";
    const isBindingEnabled = p.ctrl ? !bindingEnabled : bindingEnabled;
    const label = this.arrowLabelDrag({ ...state, selectedLinearElement: nextEditor, isBindingEnabled }, p);
    const viewport = sceneCoordsToViewportCoords({ sceneX: p.x, sceneY: p.y }, state);
    const editorChanged = editor.hoverPointIndex !== hoverPointIndex || !LinearElementEditor.arePointsEqual(editor.segmentMidPointHoveredCoords, midpoint);
    const changed = editorChanged || stored.isBindingEnabled !== isBindingEnabled || JSON.stringify(label) !== JSON.stringify(this.ui.arrowLabelDrag);
    this.lastPointer = { x: p.x, y: p.y };
    this.hoverPointer = { clientX: viewport.x, clientY: viewport.y, pointerType: "mouse" };
    this.modifiers.sync({ altKey: !!p.alt, shiftKey: !!p.shift, ctrlKey: !!p.ctrl, metaKey: !!p.ctrl });
    this.moveCursorHint(viewport);
    if (editorChanged || stored.isBindingEnabled !== isBindingEnabled) this.document.appState = { ...stored, isBindingEnabled, selectedLinearElement: editorChanged ? nextEditor : editor };
    this.ui.arrowLabelDrag = label;
    if (changed) {
      this.revision++;
      if (this.rendered?.revision === this.revision - 1) this.rendered.revision = this.revision;
    }
    return { pointerPhase: p.phase, revision: this.revision };
  }
  private createSelectionBox(x: number, y: number, ctrl: boolean): SelectionBox {
    return { element: newElement({ type: "selection", x, y }), pointer: { boxSelection: { hasOccurred: false }, withCmdOrCtrl: ctrl, hit: { element: null } } };
  }
  private completeSelectionClick(gesture: Gesture, p: Params<"ui.pointer">) {
    const pointer = gesture.selectionPointer;
    if (!pointer) throw new EngineError("INVALID_STATE", "Selection click has no pointer state.");
    const scene = this.scene();
    let state = this.appState();
    const values: Record<string, unknown> = {
      get state() { return state; }, scene,
      setState: (update: Partial<AppState> | ((previous: AppState) => Partial<AppState> | null)) => {
        const next = typeof update === "function" ? update(state) : update;
        if (next) state = { ...state, ...next };
      },
      finishImageCropping: () => { state = { ...state, croppingElementId: null }; },
      getElementHitThreshold: (element: ExcalidrawElement) => this.hitTest().getElementHitThreshold(element),
      frameNameBoundsCache: { get: (element: ExcalidrawElement) => layoutFrameLabel(element, state)?.bounds ?? null },
      // Native cursor appearance follows the active tool and hover state.
      cursor: { set: () => {} },
    };
    const host = this.selectionHost(values);
    values.selection = new AppSelection(host as unknown as ConstructorParameters<typeof AppSelection>[0]);
    const event = this.selectionHost({ pointerType: p.pointerType ?? "mouse", shiftKey: !!p.shift, altKey: !!p.alt, ctrlKey: !!p.ctrl, metaKey: false });
    const sourcePointer = this.selectionHost({ ...pointer, origin: { x: gesture.x, y: gesture.y }, boxSelection: { hasOccurred: false } });
    new AppSelectionTool(host as unknown as ConstructorParameters<typeof AppSelectionTool>[0]).handleSelectionOnPointerUp(
      event as unknown as PointerEvent,
      sourcePointer as unknown as PointerDownState,
      scene.getNonDeletedElementsMap(),
    );
    this.setSelection(state);
  }
  private updateMarquee(gesture: Gesture, p: Params<"ui.pointer">) {
    const box = gesture.selectionBox;
    if (!box) throw new EngineError("INVALID_STATE", "Marquee selection has no source selection element.");
    this.ui.marquee = [gesture.x, gesture.y, p.x, p.y];
    const scene = this.scene();
    let state: AppState = { ...this.appState(), selectionElement: box.element };
    const updates: Partial<AppState> = {};
    const host = this.selectionHost({
      get state() { return state; }, scene,
      setState: (update: Partial<AppState> | ((previous: AppState) => Partial<AppState> | null)) => {
        const next = typeof update === "function" ? update(state) : update;
        if (next) { Object.assign(updates, next); state = { ...state, ...next }; }
      },
    });
    dragNewElement({ newElement: box.element, elementType: "selection", originX: gesture.x, originY: gesture.y, x: p.x, y: p.y, width: Math.abs(p.x - gesture.x), height: Math.abs(p.y - gesture.y), shouldMaintainAspectRatio: !!p.shift, shouldResizeFromCenter: false, zoom: state.zoom.value, scene, informMutation: false });
    const pointer = this.selectionHost({ ...box.pointer, boxSelection: this.selectionHost(box.pointer.boxSelection), hit: this.selectionHost(box.pointer.hit) });
    const event = this.selectionHost({ pointerType: p.pointerType ?? "mouse", shiftKey: !!p.shift, altKey: !!p.alt, ctrlKey: !!p.ctrl, metaKey: false });
    new AppSelectionTool(host as unknown as ConstructorParameters<typeof AppSelectionTool>[0]).handleBoxSelectionOnPointerMove(
      event as unknown as PointerEvent,
      pointer as unknown as PointerDownState,
    );
    this.document.appState = { ...this.document.appState, ...updates };
    this.setSelection({ selectedElementIds: state.selectedElementIds, selectedGroupIds: state.selectedGroupIds, editingGroupId: state.editingGroupId, selectedLinearElement: state.selectedLinearElement });
  }
  private clearTouchSelection() {
    let state = this.appState();
    const updates: (Partial<AppState> | ((state: AppState) => Partial<AppState>))[] = [];
    const host = this.selectionHost({ state, setState: (update: typeof updates[number]) => updates.push(update) });
    new AppSelectionTool(host as unknown as ConstructorParameters<typeof AppSelectionTool>[0]).clearSelection(null);
    for (const update of updates) state = { ...state, ...(typeof update === "function" ? update(state) : update) };
    this.document.appState = { ...this.document.appState, ...state }; this.setSelection(state);
  }
  private startLasso(gesture: Gesture, keepSelection: boolean, temporary: boolean) {
    gesture.kind = "lasso"; gesture.points = [[gesture.x, gesture.y]];
    this.ui.tool = "lasso"; this.ui.lassoFromSelection = temporary; this.ui.lassoPath = gesture.points;
    delete this.ui.marquee;
    if (!keepSelection) {
      const state = this.appState();
      this.setSelection({ selectedElementIds: {}, selectedGroupIds: {}, editingGroupId: state.editingGroupId, selectedLinearElement: null });
    }
  }
  private updateLasso(gesture: Gesture, p: Params<"ui.pointer">) {
    const points = gesture.points;
    if (!points) throw new EngineError("INVALID_STATE", "Lasso selection has no source path.");
    points.push([p.x, p.y]); this.ui.lassoPath = points;
    const scene = this.scene(), map = scene.getNonDeletedElementsMap(), elements = scene.getNonDeletedElements(), state = this.appState();
    const selected = getLassoSelectedElementIds({ lassoPath: points.map(point => pointFrom(point[0], point[1])), elements, elementsMap: map, elementsSegments: new Map(elements.map(el => [el.id, getElementLineSegments(el, map)])), intersectedElements: new Set(), enclosedElements: new Set(), mode: state.boxSelectionMode, simplifyDistance: 5 / state.zoom.value });
    const ids = new Set([...selected.selectedElementIds, ...(p.shift ? this.ui.selectedIds : [])]);
    this.setSelection(getSelectionStateForElements(elements.filter(element => ids.has(element.id)), elements, state));
  }
  private dragSelection(gesture: Gesture, p: Params<"ui.pointer">) {
    const pointer = gesture.selectionPointer;
    if (!pointer) throw new EngineError("INVALID_STATE", "Selection drag has no source pointer state.");
    const scene = this.scene();
    let state = this.appState();
    const updates: Partial<AppState> = {};
    const setState = (update: Partial<AppState> | ((previous: AppState) => Partial<AppState>)) => {
      const patch = typeof update === "function" ? update(state) : update;
      Object.assign(updates, patch); state = { ...state, ...patch };
    };
    const values: Record<string, unknown> = {
      get state() { return state; }, scene, props: { onDuplicate: undefined, gridModeEnabled: undefined }, editorInterface: this.editorInterface(), renderEnvironment: renderEnvironment(), fonts: nativeFonts,
      setState,
      getEffectiveGridSize: () => state.gridModeEnabled ? state.gridSize : null,
      getTopLayerFrameAtSceneCoords: (...args: Parameters<SceneHitTest["getTopLayerFrameAtSceneCoords"]>) => new SceneHitTest(scene.getElementsIncludingDeleted(), state, { editorInterface: this.editorInterface(), frameNameBounds: element => layoutFrameLabel(element, state)?.bounds ?? null }).getTopLayerFrameAtSceneCoords(...args),
      updateFrameToHighlight: (frameToHighlight: AppState["frameToHighlight"]) => { if (state.frameToHighlight !== frameToHighlight) setState({ frameToHighlight }); },
      lassoTrail: { hasCurrentTrail: false, endPath: () => {} },
      imageCache: { get: (id: string) => {
        const size = this.imageSize(id);
        return size ? { image: { naturalWidth: size.width, naturalHeight: size.height } } : undefined;
      } },
      maybeCacheVisibleGaps: (event: Parameters<typeof isSnappingEnabled>[0]["event"], selectedElements: Parameters<typeof getVisibleGaps>[1], recompute = false) => {
        if (isSnappingEnabled({ event, app, selectedElements }) && (recompute || !SnapCache.getVisibleGaps())) SnapCache.setVisibleGaps(getVisibleGaps(scene.getNonDeletedElements(), selectedElements, state, scene.getNonDeletedElementsMap()));
      },
      maybeCacheReferenceSnapPoints: (event: Parameters<typeof isSnappingEnabled>[0]["event"], selectedElements: Parameters<typeof getReferenceSnapPoints>[1], recompute = false) => {
        if (isSnappingEnabled({ event, app, selectedElements }) && (recompute || !SnapCache.getReferenceSnapPoints())) SnapCache.setReferenceSnapPoints(getReferenceSnapPoints(scene.getNonDeletedElements(), selectedElements, state, scene.getNonDeletedElementsMap()));
      },
    };
    const app = this.selectionHost(values) as unknown as AppClassProperties;
    values.selection = new AppSelection(app as unknown as ConstructorParameters<typeof AppSelection>[0]);
    values.duplicate = new AppDuplicate(app as unknown as ConstructorParameters<typeof AppDuplicate>[0], { getPointerCount: () => 1 });
    const controller = new AppSelectionTool(app as unknown as ConstructorParameters<typeof AppSelectionTool>[0]);
    const event = { clientX: (p.x + state.scrollX) * state.zoom.value + state.offsetLeft, clientY: (p.y + state.scrollY) * state.zoom.value + state.offsetTop, altKey: !!p.alt, ctrlKey: !!p.ctrl, metaKey: false, shiftKey: !!p.shift } as PointerEvent;
    if (p.phase === "up") {
      setState({ frameToHighlight: null, selectedElementsAreBeingDragged: false, bindMode: "orbit" });
      const hit = pointer.hit.element && scene.getNonDeletedElement(pointer.hit.element.id);
      if (hit && isBindableElement(hit)) {
        for (const binding of hit.boundElements ?? []) {
          const element = binding.type === "arrow" ? scene.getNonDeletedElement(binding.id) : null;
          if (element && isElbowArrow(element)) scene.mutateElement(element, {});
        }
      }
      controller.handleSelectionDragOnPointerUp(event);
      if (!state.selectedLinearElement) bindOrUnbindBindingElements(scene.getSelectedElements(state).filter(isArrowElement), scene, state);
    } else {
      const sourcePointer = this.selectionHost({ ...pointer, origin: gesture.pointerOrigin ?? { x: gesture.x, y: gesture.y } });
      controller.handleSelectionDragOnPointerMove(event, sourcePointer as unknown as PointerDownState, p, scene.getNonDeletedElementsMap());
      gesture.moved = pointer.drag.hasOccurred;
    }
    this.install(scene); this.document.appState = { ...this.document.appState, ...updates };
    const { selectedElementIds, selectedGroupIds, editingGroupId, selectedLinearElement } = state;
    this.setSelection({ selectedElementIds, selectedGroupIds, editingGroupId, selectedLinearElement });
    this.ui.snapLines = [...state.snapLines];
    if (pointer.hit.hasBeenDuplicated) {
      gesture.ids = this.movingElements().map(el => el.id);
    }
  }
  private completeDraggedSelection(gesture: Gesture, editText: boolean) {
    const pointer = gesture.selectionPointer;
    if (!pointer?.hit.hasBeenDuplicated) return;
    const scene = this.scene(), callbacks: (() => void)[] = [];
    let committing = false;
    let initialSelection: { kind: "range"; start: number; end: number } | null = null;
    const values = {
      scene, renderEnvironment: renderEnvironment(),
      setState: (update: Partial<AppState>, callback?: () => void) => {
        if (typeof update === "function" || Object.keys(update).length) throw new EngineError("UPSTREAM_HOST_CHANGED", "Duplicate completion requires a new editor state update.");
        if (callback) callbacks.push(callback);
      },
      store: { scheduleCapture: () => {
        if (!committing) throw new EngineError("UPSTREAM_HOST_CHANGED", "Duplicate completion requested capture outside its commit callback.");
        this.install(scene); this.remember(); this.checkpointNeeded = true;
      } },
      text: { startTextEditing: (options: Parameters<ConstructorParameters<typeof AppDuplicate>[0]["text"]["startTextEditing"]>[0]) => {
        const text = options.textElement;
        if (!text) throw new EngineError("UPSTREAM_HOST_CHANGED", "Duplicate completion requires a text element to edit.");
        this.install(scene); this.startTextSession(text.id, this.capture(), gesture.owner ?? "local");
        const range = options.initialSelection ?? { start: 0, end: text.originalText.length };
        this.ui.textSelection = [range.start, range.end]; this.ui.textCaret = range.end;
        initialSelection = { kind: "range", start: range.start, end: range.end };
      } },
    };
    const duplicate = new AppDuplicate(this.selectionHost(values) as unknown as ConstructorParameters<typeof AppDuplicate>[0], { getPointerCount: () => 0 });
    duplicate.commitDraggedDuplicates(this.selectionHost(pointer) as unknown as PointerDownState, { editText });
    this.install(scene);
    return () => {
      // Upstream's callbacks run after the drag commit, and may enqueue the text handoff.
      for (let callback = callbacks.shift(); callback; callback = callbacks.shift()) {
        committing = true; callback(); this.install(scene); committing = false;
      }
      return initialSelection ? this.textSessionResult(initialSelection, this.revision + 1) : undefined;
    };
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
  private selectionHandles(selected: ExcalidrawElement[], map: ElementsMap, state: AppState) {
    if (!selected.length || selected.every(el => el.locked)) return [];
    const omitSides = getOmitSidesForEditorInterface({ formFactor: "desktop", desktopUIMode: "full", userAgent: { isMobileDevice: false, platform: "unknown" }, isTouchScreen: false, canFitSidebar: true, isLandscape: this.ui.width >= this.ui.height });
    if (selected.length === 1 && isLinearElement(selected[0]!) && (selected[0]!.points.length === 2 || state.selectedLinearElement?.isEditing)) return [];
    const [x1, y1, x2, y2] = getCommonBounds(selected, map);
    const handles = selected.length === 1 ? getTransformHandles(selected[0]!, state.zoom, map, "mouse", omitSides) : getTransformHandlesFromCoords([x1, y1, x2, y2, (x1 + x2) / 2, (y1 + y2) / 2], 0 as typeof selected[0]["angle"], state.zoom, "mouse", selected.some(isFrameLikeElement) ? { ...omitSides, rotation: true } : omitSides);
    return Object.entries(handles).flatMap(([kind, bounds]) => bounds ? [{ kind: kind as Exclude<Parameters<typeof transformElements>[1], false>, x: bounds[0], y: bounds[1], width: bounds[2], height: bounds[3] }] : []);
  }
  private linearPoints(elements = this.document.elements, state = this.appState()) {
    if (this.ui.selectedIds.length !== 1) return [];
    const el = elements.find(el => el.id === this.ui.selectedIds[0] && !el.isDeleted);
    if (!el || !isLinearElement(el)) return [];
    const map = new Map(elements.map(item => [item.id, item]));
    return el.points.flatMap((_, index) => {
      if (!LinearElementEditor.isPointHandle(el, index)) return [];
      const point = LinearElementEditor.getPointAtIndexGlobalCoordinates(el, index, map);
      return [{ index, x: point[0], y: point[1], selected: !!state.selectedLinearElement?.selectedPointsIndices?.includes(index) }];
    });
  }
  private linearMidpoints(elements = this.document.elements, state = this.appState()) {
    if (this.ui.selectedIds.length !== 1) return [];
    const el = elements.find(el => el.id === this.ui.selectedIds[0] && !el.isDeleted);
    if (!el || !isLinearElement(el)) return [];
    const map = new Map(elements.map(item => [item.id, item]));
    return LinearElementEditor.getEditorMidPoints(el, map, state).flatMap((point, index) => point ? [{ index: index + 1, x: point[0], y: point[1], ...(isElbowArrow(el) ? { elbowed: true, phantom: !el.fixedSegments?.some(segment => segment.index === index + 1), radius: LinearElementEditor.POINT_HANDLE_SIZE / 2 } : {}) }] : []);
  }
  private setSelection(state: Pick<AppState, "selectedElementIds" | "selectedGroupIds" | "editingGroupId"> & Partial<Pick<AppState, "selectedLinearElement">>) {
    this.document.appState = { ...this.document.appState, ...state };
    this.ui.selectedIds = this.document.elements.filter(el => !el.isDeleted && state.selectedElementIds[el.id] && !("containerId" in el && el.containerId)).map(el => el.id);
    this.selectedElementIds = state.selectedElementIds; this.selectionKey = [...this.ui.selectedIds].sort().join("\0");
    this.ui.editingGroupId = state.editingGroupId; this.ui.selectedGroupIds = state.selectedGroupIds;
    if ("selectedLinearElement" in state) this.setLinearEditor(state.selectedLinearElement ?? null);
  }
  private setLinearEditor(editor: AppState["selectedLinearElement"]) {
    this.document.appState = { ...this.document.appState, selectedLinearElement: editor };
    this.ui.linearEditing = editor?.isEditing ?? false; this.ui.selectedPointIndices = editor?.selectedPointsIndices ?? [];
  }
  private nativeLink(id: string, type: "element" | "group") {
    if (!this.filePath) throw new EngineError("NEEDS_PATH", "Save the drawing before creating a local element link.");
    const link = new URL("cutboard-native://element");
    link.searchParams.set("document", this.filePath); link.searchParams.set("id", id); link.searchParams.set("type", type);
    return normalizeLink(link.toString());
  }
  private selectLinkTarget(ids: string[]) {
    const dialog = this.ui.elementLink;
    if (!dialog) throw new EngineError("NO_LINK_SESSION", "Start Link to object before selecting its target.");
    this.selected(ids, false);
    const state = this.appState(), elements = this.document.elements.filter(isNonDeletedElement);
    const groups = selectGroupsForSelectedElements({ selectedElementIds: Object.fromEntries(ids.map(id => [id, true])), editingGroupId: state.editingGroupId }, elements, state, null);
    const targets = elements.filter(el => groups.selectedElementIds[el.id] && !("containerId" in el && el.containerId));
    if (!canCreateLinkFromElements(targets)) throw new EngineError("INVALID_LINK_TARGET", "Choose one element or elements in the same group.");
    const target = getLinkIdAndTypeFromSelection(targets, { ...state, ...groups });
    if (!target) throw new EngineError("INVALID_LINK_TARGET", "The selection has no linkable target.");
    dialog.targetIds = targets.map(el => el.id); dialog.link = this.nativeLink(target.id, target.type);
    this.ui.selectedIds = dialog.targetIds;
    return { target, link: dialog.link };
  }
  private closeElementLink() {
    delete this.ui.elementLink;
    this.ui.selectedIds = []; this.selectionKey = null;
    this.document.appState = { ...this.document.appState, openDialog: null, selectedElementIds: {}, selectedGroupIds: {}, hoveredElementIds: {} };
  }
  async snapshot(sinceRevision?: number, cloneDocument = true) {
    if (this.refreshArrowLabelDrag()) {
      this.revision++;
      if (this.rendered?.revision === this.revision - 1) this.rendered.revision = this.revision;
    }
    this.expireOpacityPreview();
    if (sinceRevision === this.revision) return { revision: this.revision, unchanged: true };
    const elements = this.opacityPreview?.elements ?? this.fontPreview?.elements ?? this.document.elements;
    const editingText = this.textSession ? elements.find(el => el.id === this.textSession!.elementId) : undefined;
    const state = { ...this.appState(), ...(editingText?.type === "text" ? { editingTextElement: editingText } : {}) };
    const scene = new Scene(elements, { skipValidation: true });
    const drawingElement = this.gesture?.kind === "create" ? scene.getNonDeletedElementsMap().get(this.gesture.draftId ?? "") : undefined;
    const shapeActions = this.actionSession.shapeActions(scene, drawingElement && drawingElement.type !== "selection" ? { ...state, newElement: drawingElement } : state);
    const embeds = await this.embedPlans(elements, state);
    this.drawShape?.sync({ scene: this.scene(), state });
    if (!this.rendered || this.rendered.revision !== this.revision) {
      const pending = this.flowchart.pendingNodes ?? [];
      const layers = await renderLayers(pending.length ? [...elements, ...pending] : elements, state, this.document.files, { elementsPendingErasure: new Set(this.ui.erasurePendingIds), liveEmbedIds: new Set(embeds.map(embed => embed.id)) });
      const preview = this.drawShape?.pending ? renderDrawShapePreview(elements, state, this.ui.scale) : null;
      const trail = this.drawShape?.layer(frameLabelLayerId("draw-shape-trail", new Set([...elements.map(element => element.id), ...layers.map(layer => layer.id)])), this.ui.scale);
      this.rendered = { revision: this.revision, layers: [...layers, ...(preview ? [preview] : []), ...(trail ? [trail] : [])] };
    }
    const selectedIds = new Set(this.ui.selectedIds);
    const selected = elements.filter(el => !el.isDeleted && selectedIds.has(el.id));
    const elementsMap = selected.length ? new Map(elements.map(element => [element.id, element])) : new Map();
    const selectionOutlines = selected.map(element => ({ id: element.id, coords: getElementAbsoluteCoords(element, elementsMap, true), angle: element.angle, padding: element.type === "image" || element.id === this.document.appState.croppingElementId ? 0 : DEFAULT_TRANSFORM_HANDLE_SPACING * 2 }));
    const editingTextGeometry = editingText?.type === "text" ? this.textGeometry(editingText, elements) : null;
    const editingTextStyle = editingText?.type === "text" ? { fontFamily: editingText.fontFamily, fontSize: editingText.fontSize, lineHeight: editingText.lineHeight, opacity: editingText.opacity } : null;
    const editingLayer = editingText ? await renderEditingLayer(elements, state, this.document.files, editingText.id) : null;
    const editingTextLayer = editingText && editingTextGeometry?.angle ? await renderEditingTextLayer(elements, state, this.document.files, editingText.id) : null;
    const textFeedbackLayer = renderTextFeedback(elements, state, this.editorInterface(), this.lastPointer);
    const linearFeedbackLayer = renderLinearFeedback(elements, state, this.editorInterface(), this.lastPointer, this.ui.scale);
    const ui = { ...clone(this.ui), opacityPreview: this.opacityPreviewState() };
    Object.assign(ui.style, { strokeVariability: state.currentItemStrokeVariability, startArrowhead: state.currentItemStartArrowhead,
      endArrowhead: state.currentItemEndArrowhead, roundness: state.currentItemRoundness });
    const inspectorElements = scene.getSelectedElements({ selectedElementIds: state.selectedElementIds, includeBoundTextElement: false });
    const inspectorPosition = inspectorElements.length < 2 || this.ui.inspectorOpen && shapeActions.visible && shapeActions.showExtraActions && !this.ui.viewMode && !this.ui.zenMode && !this.ui.elementLink
      ? this.inspectorPosition.read(inspectorElements, elementsMap, state) : null;
    return { enginePid: process.pid, revision: this.revision, document: cloneDocument ? clone(this.document) : this.document, ui: { ...ui, shapeActions, inspectorPosition, generationJobs: this.generations.list("local").map(({ owned: _owned, ...job }) => job), gridLines: this.ui.gridSize ? gridDisplayList({ width: this.ui.width, height: this.ui.height, zoom: this.ui.zoom, scrollX: this.ui.scrollX, scrollY: this.ui.scrollY, theme: this.ui.theme, gridSize: this.ui.gridSize, gridStep: state.gridStep, scale: this.ui.scale }) : [], embeds, fontPreview: this.fontPreview ? { fontFamily: this.fontPreview.fontFamily, skipped: this.fontPreview.skipped } : null, selectionOutlines, editingGroupId: state.editingGroupId, selectedGroupIds: state.selectedGroupIds, editingTextGeometry, editingTextStyle, editingLayer, editingTextLayer, textFeedbackLayer, linearFeedbackLayer, hints: nativeHints(state, scene, this.modifiers, this.selectionTool(), this.gesture?.handle), editingTextColor: editingText ? tinycolor(applyDarkModeFilter(editingText.strokeColor, this.ui.theme === "dark")).toHex8String() : undefined, selectionBounds: selected.length ? getCommonBounds(selected) : null, selectionAngle: selected.length === 1 ? selected[0]!.angle : 0, croppingElementId: this.document.appState.croppingElementId ?? null, handles: this.selectionHandles(selected, elementsMap, state), linearPoints: this.linearPoints(elements, state), linearMidpoints: this.linearMidpoints(elements, state), background: documentBackground({ ...this.document.appState, theme: this.ui.theme }) }, layers: this.rendered.layers, filePath: this.filePath, dirty: this.dirty, persistenceError: this.preferencesError ?? this.persistenceError, recovery: this.recovery, canUndo: this.history.canUndo, canRedo: this.history.canRedo };
  }
  private contactViewport() { return { zoom: this.ui.zoom, scrollX: this.ui.scrollX, scrollY: this.ui.scrollY }; }
  private contactState() {
    const touch = this.touch;
    if (!touch) return this.appState();
    // Navigation changes small AppState/UI fields, without rebuilding selection or a Scene.
    return { ...touch.state, ...this.document.appState, width: this.ui.width, height: this.ui.height,
      offsetLeft: 0, offsetTop: 0, zoom: { value: this.ui.zoom } as AppState["zoom"], scrollX: this.ui.scrollX, scrollY: this.ui.scrollY,
      viewModeEnabled: this.ui.viewMode, activeTool: { ...touch.state.activeTool, type: this.ui.tool, locked: this.ui.toolLocked } as AppState["activeTool"] };
  }
  private touchController() {
    if (!this.touch) this.touch = new NativeTouch(this.appState(), (patch, state) => {
      const previous = this.document.appState;
      const changed = Object.entries(patch).filter(([key, value]) => Reflect.get(previous, key) !== value);
      if (!changed.length) return;
      const renderChanged = changed.some(([key]) => key === "zoom"
        ? patch.zoom?.value !== this.ui.zoom
        : !["scrollX", "scrollY", "cursorButton", "lastPointerDownWith"].includes(key));
      const revision = this.revision;
      this.document.appState = { ...previous, ...patch };
      if (patch.zoom) this.ui.zoom = patch.zoom.value;
      if (patch.scrollX !== undefined) this.ui.scrollX = patch.scrollX;
      if (patch.scrollY !== undefined) this.ui.scrollY = patch.scrollY;
      if (patch.selectedElementIds) this.setSelection(state);
      if (patch.activeEmbeddable === null) this.deactivateEmbed();
      if (patch.zoom || patch.scrollX !== undefined || patch.scrollY !== undefined) {
        if (this.drawShape?.pending) { this.drawShape.sync({ scene: this.scene(), state: this.appState() }); this.changedDrawShape(); }
        this.refreshTextHover();
      }
      this.revision++;
      if (!renderChanged && !this.drawShape?.pending && this.rendered?.revision === revision) this.rendered.revision = this.revision;
    }, () => {
      if (this.gesture?.kind === "bucket") this.cancelGesture();
      if (this.gesture?.kind === "text") this.textToolGesture?.cancel();
    });
    this.touch.sync(this.contactState());
    return this.touch;
  }
  private retireContacts() {
    this.contacts.clear(); this.contactOwner = null;
    if (this.laserContactId !== null) { this.laser.end(); this.laserContactId = null; }
    this.touch?.retire();
  }
  private async contactPointer(pointer: Params<"ui.pointer">, context?: { clientId: string }, freehandScene?: () => Scene): Promise<unknown> {
    const owner = context?.clientId ?? "local", pointerType = pointer.pointerType ?? "mouse", id = pointer.pointerId;
    if (pointer.expectedRevision !== undefined && pointer.expectedRevision !== this.revision) throw new EngineError("REVISION_CONFLICT", `Expected revision ${pointer.expectedRevision}, current revision is ${this.revision}`);
    if (this.contactOwner && this.contactOwner !== owner || this.gesture && this.gesture.owner !== owner) throw new EngineError("BUSY", "This contact session belongs to another connected client.");
    const ignored = { handled: false, ignored: true, pointerPhase: pointer.phase, revision: this.revision, viewport: this.contactViewport() };
    if (id === undefined) {
      if (pointerType === "touch") throw new EngineError("INVALID_PARAMS", "Touch samples require a fresh safe pointerId and matching contact identity.");
      return ignored;
    }
    const contact = this.contacts.get(id);
    if (pointer.phase === "down") {
      if (id <= (this.lastContactIds.get(owner) ?? -1)) return ignored;
    } else if (!contact || contact.down.pointerType !== pointerType) return ignored;
    const touch = this.touchController(), state = touch.state;
    const viewport = pointer.coordinateSpace === "viewport" ? pointer : sceneCoordsToViewportCoords({ sceneX: pointer.x, sceneY: pointer.y }, state);
    const event: ContactEvent = { type: `pointer${pointer.phase}`, pointerId: id, pointerType,
      clientX: viewport.x, clientY: viewport.y, pressure: pointer.pressure ?? .5,
      button: pointer.button ?? 0, timeStamp: pointer.timeStamp ?? 0,
      shiftKey: !!pointer.shift, altKey: !!pointer.alt, ctrlKey: !!pointer.ctrl, metaKey: !!pointer.ctrl };
    const scenePoint = viewportCoordsToSceneCoords(event, state);
    if (![viewport.x, viewport.y, scenePoint.x, scenePoint.y].every(Number.isFinite)) {
      if (this.cancelGesture()) { this.revision++; this.refreshDirty(); }
      this.retireContacts();
      throw new EngineError("INVALID_PARAMS", "Pointer coordinate conversion exceeded the finite numeric range; the gesture was canceled.");
    }
    let result: unknown;
    try {
      if (pointer.phase === "down") {
        // A pen-only replacement is the accepted missing-up device generation.
        // Touch sessions retain every contact, including a simultaneously held pen.
        if (pointerType === "pen" && [...this.contacts.values()].every(item => item.down.pointerType === "pen")) {
          for (const previousId of this.contacts.keys()) touch.gesture.pointers.delete(previousId);
          this.contacts.clear();
        }
        touch.pan.end();
        touch.pan.setSpaceHeld(this.spaceOwner === owner);
        if (this.laserContactId !== null) { this.laser.end(); this.laserContactId = null; }
        const incidental = pointerType === "touch" && this.gesture?.kind === "freehand";
        if (this.gesture) {
          if (this.gesture.kind === "erase") this.commitErasure();
          result = this.finishGesture(false, event, incidental);
          this.revision++; this.refreshDirty();
        }
        touch.sync(this.appState());
        this.contactOwner = owner; this.lastContactIds.set(owner, id);
        this.contacts.set(id, { down: event, latest: event });
        touch.lifecycle.down(event);
        this.isTouchScreen ||= pointerType !== "mouse";
        if (!incidental) {
          // Tool down sees the pre-event pen default. Freehand owns its own
          // batched first-pen detection; other/suppressed tools detect below.
          let panning = false;
          touch.batch(() => {
            panning = touch.startPan(event);
            if (!panning) touch.setState({ lastPointerDownWith: pointerType, cursorButton: "down" });
          });
          if (!panning && touch.gesture.pointers.size <= 1) {
            if (allowsTouchTool.call(touch, event)) {
              result = await this.execute("ui.pointer", { ...pointer, x: scenePoint.x, y: scenePoint.y, coordinateSpace: "scene" }, context, undefined, freehandScene, event);
              if (this.ui.tool === "laser") this.laserContactId = id;
            } else touch.selection.clear();
          }
          touch.sync(this.contactState());
          detectPen.call(touch, event);
        }
      } else {
        contact!.latest = event;
        if (pointer.phase === "move") touch.move(event);
        else touch.release(event);
        if ((this.gesture?.pointerId === id && this.gesture.pointerType === pointerType || this.laserContactId === id)
          && (pointer.phase !== "move" || touch.gesture.pointers.size <= 1)) {
          // Pinch may have changed the viewport earlier in this very sample.
          const point = viewportCoordsToSceneCoords(event, this.contactState());
          result = await this.execute("ui.pointer", { ...pointer, x: point.x, y: point.y, coordinateSpace: "scene" }, context, undefined, freehandScene, event);
        }
        if (pointer.phase === "up" || pointer.phase === "cancel") {
          this.contacts.delete(id);
          if (this.laserContactId === id) this.laserContactId = null;
        }
      }
      touch.sync(this.contactState());
      if (pointerType === "touch" && (pointer.phase === "down" || pointer.phase === "up")) {
        const touches = [...this.contacts.values()].filter(item => item.down.pointerType === "touch").map(item => item.latest);
        touch.batch(() => pointer.phase === "down" ? touch.lifecycle.start({ touches }) : touch.lifecycle.end({ touches }));
      }
      if (!this.contacts.size) this.contactOwner = null;
      return { ...(result && typeof result === "object" ? result : {}), handled: true, pointerPhase: pointer.phase,
        pointerMode: "samples", viewport: this.contactViewport(), revision: this.revision };
    } catch (error) {
      if (this.cancelGesture()) { this.revision++; this.refreshDirty(); }
      this.retireContacts();
      throw error;
    }
  }
  async execute(methodName: string, input: unknown = {}, context?: { clientId: string; deferSubscriptionSnapshot?: boolean }, activation?: ToolActivation, freehandScene?: () => Scene, routedPointer?: FreehandEvent): Promise<unknown> {
    this.expireOpacityPreview();
    if (methodName === "ui.pointer_moves") {
      const { moves, expectedRevision } = parseParams("ui.pointer_moves", input);
      if (expectedRevision !== undefined && expectedRevision !== this.revision) throw new EngineError("REVISION_CONFLICT", `Expected revision ${expectedRevision}, current revision is ${this.revision}`);
      const gesture = this.gesture;
      const raw = moves.every(move => move.pointerId !== undefined);
      if (!raw && (gesture?.kind !== "freehand" || gesture.owner !== (context?.clientId ?? "local")
        || !gesture.draftId || this.require(gesture.draftId).type !== "freedraw")) {
        throw new EngineError("BUSY", "Pointer samples require this connection's active free draw stroke.");
      }
      let result: unknown;
      let scene: Scene | undefined;
      // Only actual freehand moves ask for a Scene; raw navigation allocates none.
      const getScene = () => scene ??= this.scene();
      // Retain every source sample, while the server publishes only the completed chunk.
      for (const move of moves) result = await this.execute("ui.pointer", { ...move, phase: "move" }, context, undefined, getScene);
      return result;
    }
    if (methodName === "ui.pointer" && !routedPointer) {
      const pointer = parseParams("ui.pointer", input);
      if (pointer.pointerType === "touch" || pointer.pointerId !== undefined || this.contacts.size) return this.contactPointer(pointer, context, freehandScene);
    }
    if (methodName === "preview_opacity") return this.previewOpacity(parseParams("preview_opacity", input), context?.clientId ?? "local");
    if (methodName === "canvas_input") {
      const { event, expectedRevision } = parseParams("canvas_input", input);
      const { type, ...params } = event;
      return this.execute(`ui.${type}`, { ...params, expectedRevision }, context);
    }
    if (methodName === "ui.cursor_hint") {
      const p = parseParams("ui.cursor_hint", input);
      if (p.expectedRevision !== undefined && p.expectedRevision !== this.revision) throw new EngineError("REVISION_CONFLICT", `Expected revision ${p.expectedRevision}, current revision is ${this.revision}`);
      if (p.phase === "move") this.moveCursorHint({ x: p.x, y: p.y }); else this.cursorHints?.pointerDown();
      this.flushCursorHint();
      return { revision: this.revision };
    }
    const tracksPreferences = this.preferencesStore && (methodName === "set_font_top_picks" || methodName === "set_style" || methodName === "run_action" || methodName === "batch" || methodName === "set_tool" && activation?.arrowType !== undefined || methodName === "set_viewport" && !!input && typeof input === "object" && "theme" in input);
    const before = tracksPreferences ? appPreferences(this.appState()) : null;
    const previousRevision = this.revision, previousTool = this.ui.tool;
    const previousBindingEnabled = this.document.appState.isBindingEnabled;
    const preview = this.fontPreview, previewContext = preview ? this.fontPreviewContext() : null;
    const previewHash = preview ? this.documentHash() : null;
    const result = await this.executeCommand(methodName, input, context, activation, freehandScene, routedPointer);
    if (methodName === "ui.key" && !this.ui.activeEmbedId) {
      this.syncBindingModifier();
      if (this.document.appState.isBindingEnabled !== previousBindingEnabled && this.revision === previousRevision) this.revision++;
    }
    const stoppedGenerations = await this.generations.reconcile();
    if (stoppedGenerations.length && this.revision === previousRevision) this.revision++;
    const embedChanged = previousTool !== this.ui.tool || methodName === "set_tool" || methodName === "discard_changes" || methodName === "import_file" || methodName === "cancel_gesture" || methodName === "begin_text_edit" || methodName === "get_context_menu"
      ? this.deactivateEmbed() : await this.validateEmbedActivation();
    this.embedGenerations.retain(this.document.elements);
    if (embedChanged && this.revision === previousRevision) this.revision++;
    if (preview && this.fontPreview === preview && methodName !== "preview_font" && (previewContext !== this.fontPreviewContext() || previewHash !== this.documentHash() || methodName === "set_style" || methodName === "run_action")) {
      this.clearFontPreview();
      if (this.revision === previousRevision) this.revision++;
    }
    const refreshHover = this.ui.tool === "text"
      ? methodName !== "ui.pointer" && (this.revision !== previousRevision || methodName === "ui.key")
      : !!this.ui.textToolHover;
    if (refreshHover && this.refreshTextHover() && this.revision === previousRevision) this.revision++;
    if (this.refreshArrowLabelDrag() && this.revision === previousRevision) {
      this.revision++;
      if (this.rendered?.revision === this.revision - 1) this.rendered.revision = this.revision;
    }
    if (before) await this.persistPreferences(before);
    this.flushCursorHint();
    this.expireOpacityPreview();
    if (!result || typeof result !== "object") return result;
    if (!before && (!("revision" in result) || result.revision === this.revision)) return result;
    return { ...result, ...("revision" in result ? { revision: this.revision } : {}), ...(this.preferencesError ? { persistenceError: this.preferencesError } : {}) };
  }
  private fontPreviewContext() {
    return JSON.stringify([this.ui.selectedIds, this.ui.tool, this.ui.toolLocked, this.ui.viewMode, this.textSession?.id, this.gesture?.kind]);
  }
  private clearFontPreview() {
    if (!this.fontPreview) return false;
    this.fontPreview = null; this.rendered = null;
    return true;
  }
  private opacityPreviewState() {
    if (!this.opacityPreview) return null;
    const { previewId, opacity, revision } = this.opacityPreview;
    return { previewId, opacity, revision };
  }
  private clearOpacityPreview() {
    if (!this.opacityPreview) return false;
    this.opacityPreview = null; this.rendered = null;
    return true;
  }
  private expireOpacityPreview() {
    if (!this.opacityPreview || this.opacityPreview.revision === this.revision) return false;
    this.clearOpacityPreview(); this.revision++;
    return true;
  }
  private async previewOpacity(params: Params<"preview_opacity">, owner: string) {
    const { previewId, opacity } = params;
    if (opacity === null) {
      if (this.opacityPreview?.owner === owner && this.opacityPreview.previewId === previewId && this.clearOpacityPreview()) this.revision++;
    } else {
      if (params.expectedRevision !== this.revision) throw new EngineError("REVISION_CONFLICT", `Expected revision ${params.expectedRevision}, current revision is ${this.revision}`);
      if (params.expectedSelection) {
        const expected = [...new Set(params.expectedSelection)].sort(), selected = [...new Set(this.ui.selectedIds)].sort();
        if (expected.length !== selected.length || expected.some((id, index) => id !== selected[index])) throw new EngineError("SELECTION_CONFLICT", "The selection changed before the opacity preview.");
      }
      if (this.ui.viewMode || this.hasPendingGesture || this.drawShape?.pending || this.textToolGesture || this.browserCapture) throw new EngineError("BUSY", "Finish the current interaction and leave view mode before previewing opacity.");
      if (this.textSession && this.textSession.owner !== owner) throw new EngineError("BUSY", "This text edit belongs to another connected client.");
      if (this.fontPreview || this.opacityPreview && (this.opacityPreview.owner !== owner || this.opacityPreview.previewId !== previewId)) throw new EngineError("BUSY", "Finish the existing property preview before previewing opacity.");
      if (this.opacityPreview?.opacity !== opacity) {
        const elements = await createOpacityPreview(this.document.elements, this.appState(), this.document.files, opacity);
        this.cursorHints?.pointerDown();
        this.flushCursorHint();
        this.opacityPreview = { owner, previewId, opacity, elements, revision: ++this.revision };
        this.rendered = null;
      }
    }
    return { previewId, opacityPreview: this.opacityPreviewState(), revision: this.revision };
  }
  private refreshTextHover() {
    // A pending source text press owns its affordance even after it reverts the tool.
    if (this.textToolGesture) return false;
    let hover: AppState["textToolHover"] = null;
    if (this.ui.tool === "text" && !this.ui.viewMode && !this.gesture && !this.textSession && this.hoverPointer) {
      const state = this.appState(), point = viewportCoordsToSceneCoords(this.hoverPointer, state);
      this.lastPointer = point;
      const held = this.modifiers.get();
      hover = resolveTextHover(this.document.elements, state, this.editorInterface(), { pointer: this.hoverPointer, modifiers: { ctrlKey: held.ctrlOrCmd, metaKey: held.ctrlOrCmd } });
    }
    if (JSON.stringify(this.ui.textToolHover ?? null) === JSON.stringify(hover)) return false;
    this.ui.textToolHover = hover;
    this.document.appState = { ...this.document.appState, textToolHover: hover };
    return true;
  }
  private syncBindingModifier() {
    const ctrl = this.modifiers.get().ctrlOrCmd;
    if (ctrl && this.ui.viewMode) return;
    const defaults = getDefaultAppState(), state = this.document.appState;
    const preference = (state.bindingPreference ?? defaults.bindingPreference) === "enabled";
    const enabled = ctrl ? !preference : preference;
    if ((state.isBindingEnabled ?? defaults.isBindingEnabled) !== enabled) this.document.appState = { ...state, isBindingEnabled: enabled };
  }
  private async executeCommand(methodName: string, input: unknown = {}, context?: { clientId: string; deferSubscriptionSnapshot?: boolean }, activation?: ToolActivation, freehandScene?: () => Scene, routedPointer?: FreehandEvent): Promise<unknown> {
    if (!validMethods.has(methodName)) throw new EngineError("METHOD_NOT_FOUND", `Unknown command: ${methodName}`);
    const method = methodName as Method;
    const params = parseParams(method, input);
    const owner = context?.clientId ?? "local";
    const key = method === "ui.key" ? parseParams("ui.key", input) : null;
    const lockShortcut = key?.key === "q" && key.phase !== "up" && !key.ctrl && !key.alt && !key.shift;
    if (params.expectedRevision !== undefined && params.expectedRevision !== this.revision) throw new EngineError("REVISION_CONFLICT", `Expected revision ${params.expectedRevision}, current revision is ${this.revision}`);
    if (key && [" ", "space"].includes(key.key.toLowerCase())) {
      if (key.phase === "up") {
        if (this.spaceOwner !== owner) return { handled: false, revision: this.revision };
        this.touch?.pan.setSpaceHeld(false); this.spaceOwner = null;
        return { handled: true, revision: this.revision };
      }
      if (key.ctrl || key.alt || this.contacts.size || this.gesture || this.textSession || this.ui.elementLink || this.ui.activeEmbedId
        || this.ui.commandPaletteOpen || this.ui.shortcutsOpen || this.ui.hyperlinkOpen || this.ui.shapeSwitchOpen || this.ui.chartDialog) return { handled: false, revision: this.revision };
      if (this.spaceOwner && this.spaceOwner !== owner) throw new EngineError("BUSY", "Space navigation belongs to another connected client.");
      this.touchController().pan.setSpaceHeld(true); this.spaceOwner = owner;
      return { handled: true, revision: this.revision };
    }
    let sourcePointer: FreehandEvent | undefined = routedPointer;
    if (method === "ui.pointer" && !routedPointer) {
      const pointer = parseParams("ui.pointer", input), pointerType = pointer.pointerType ?? "mouse";
      const gesture = this.gesture;
      if (gesture && gesture.owner !== owner && (gesture.kind === "freehand" || gesture.pointerId !== undefined || pointer.phase !== "down")) throw new EngineError("BUSY", "This gesture belongs to another connected client.");
      const ignored = { handled: false, ignored: true, pointerPhase: pointer.phase, revision: this.revision };
      if (pointer.phase === "down") {
        if (pointer.pointerId !== undefined && pointer.pointerId <= (this.lastContactIds.get(owner) ?? -1)) return ignored;
        if (gesture?.pointerId !== undefined && pointer.pointerId === undefined) return ignored;
        if (pointer.pointerId !== undefined) this.lastContactIds.set(owner, pointer.pointerId);
      } else if (gesture
        ? pointer.pointerId !== gesture.pointerId || pointerType !== (gesture.pointerType ?? "mouse")
        : pointer.pointerId !== undefined || pointer.phase === "cancel") return ignored;
      const state = this.appState();
      const viewport = pointer.coordinateSpace === "viewport" ? pointer : sceneCoordsToViewportCoords({ sceneX: pointer.x, sceneY: pointer.y }, state);
      sourcePointer = { type: `pointer${pointer.phase}`, clientX: viewport.x, clientY: viewport.y, pointerId: pointer.pointerId, pointerType,
        pressure: pointer.pressure ?? 0.5, button: pointer.button ?? 0, timeStamp: pointer.timeStamp ?? 0,
        altKey: !!pointer.alt, shiftKey: !!pointer.shift, ctrlKey: !!pointer.ctrl, metaKey: !!pointer.ctrl };
      const scenePoint = pointer.coordinateSpace === "viewport" ? viewportCoordsToSceneCoords(sourcePointer, state) : pointer;
      if (![viewport.x, viewport.y, scenePoint.x, scenePoint.y].every(Number.isFinite)) {
        if (this.cancelGesture()) { this.revision++; this.refreshDirty(); }
        throw new EngineError("INVALID_PARAMS", "Pointer coordinate conversion exceeded the finite numeric range; the gesture was canceled.");
      }
      if (pointer.coordinateSpace === "viewport") input = { ...pointer, x: scenePoint.x, y: scenePoint.y, coordinateSpace: "scene" };
    }
    if (method === "run_action" && "expectedSelection" in params && params.expectedSelection) {
      const expected = [...new Set(params.expectedSelection)].sort(), selected = [...new Set(this.ui.selectedIds)].sort();
      if (expected.length !== selected.length || expected.some((id, index) => id !== selected[index])) throw new EngineError("SELECTION_CONFLICT", "The selection changed while this action was being edited. Reopen the action for the intended elements.");
    }
    if (method === "ui.pointer") {
      if (parseParams("ui.pointer", input).phase === "down") this.cursorHints?.pointerDown();
      const routed = await this.routeEmbedPointer(parseParams("ui.pointer", input), owner);
      if (routed) return routed;
    }
    if (method === "ui.key" && this.ui.activeEmbedId) {
      const key = parseParams("ui.key", input);
      return { embedId: this.ui.activeEmbedId, browserKey: { phase: key.phase, key: key.key, ...(key.text !== undefined ? { text: key.text } : {}), shift: !!key.shift, ctrl: !!key.ctrl, alt: !!key.alt }, revision: this.revision };
    }
    if (lockShortcut && !this.textSession) {
      const state = this.appState();
      // Source key handling excludes a new element, selection box or dragged selection.
      if (this.ui.viewMode || this.ui.elementLink || state.newElement || state.selectionElement || state.selectedElementsAreBeingDragged
        || this.gesture?.kind === "create" || this.gesture?.kind === "text" || this.gesture?.selectionBox || this.gesture?.selectionPointer?.drag.hasOccurred) {
        return { handled: false, revision: this.revision };
      }
    }
    const enteringViewMode = !this.ui.viewMode && (method === "set_interface" && parseParams("set_interface", input).viewMode === true || method === "run_action" && parseParams("run_action", input).name === "viewMode");
    if (enteringViewMode) { await this.finishEditingForViewMode(); this.retireContacts(); }
    if (this.gesture && !routedPointer) {
      const pointer = method === "ui.pointer" ? parseParams("ui.pointer", input) : null;
      const key = method === "ui.key" ? parseParams("ui.key", input) : null;
      const competing = owner !== this.gesture.owner;
      if (competing && (method === "cancel_gesture" || pointer && (pointer.phase !== "down" || this.ui.multiElementId)
        || key?.ctrl && key.alt && ["c", "v"].includes(key.key.toLowerCase()))) throw new EngineError("BUSY", "This gesture belongs to another connected client.");
      if (pointer?.phase === "down" && !this.ui.multiElementId || competing && method === "ui.key" && !lockShortcut) {
        if (pointer?.phase === "down" && this.gesture.kind === "erase") this.commitErasure();
        if (this.ui.multiElementId) await this.execute("finalize", {}, context); else this.finishGesture(false, sourcePointer);
        this.revision++; this.refreshDirty();
      }
    }
    if (this.textSession && (method === "set_style" || method === "run_action" && isTextFormattingAction(parseParams("run_action", input).name))) {
      if (this.textSession.owner !== owner) throw new EngineError("BUSY", "This text edit belongs to another connected client. Finish it with takeover:true before formatting it.");
      const text = this.require(this.textSession.elementId);
      if (text.type !== "text") throw new EngineError("INVALID_INTERACTION", "The active text changed type.");
      if (method === "set_style") return this.formatText(textStyleActions(parseParams("set_style", input), text));
      const action = parseParams("run_action", input);
      return this.formatText([parseTextFormattingAction(action.name, action.data)]);
    }
    const styleAction = method === "run_action" && ["copyStyles", "pasteStyles"].includes(parseParams("run_action", input).name);
    if (styleAction && this.gesture && this.gesture.owner !== owner) throw new EngineError("BUSY", "This gesture belongs to another connected client.");
    const preserveInteraction = styleAction && !!this.gesture || ["get_font_picker", "set_font_top_picks", "get_generations", "generation_partial", "generation_finish", "generation_cancel", "generation_claim", "get_embeds", "set_active_embed", "ui.embed_fullscreen", "preview_font", "ping", "commands", "get_actions", "get_context_menu", "select_link_target", "set_link_url", "confirm_element_link", "cancel_element_link", "get_tools", "get_locales", "set_language", "inspect_file", "follow_link", "get_color_palette", "sample_color", "get_stats", "search", "set_interface", "subscribe", "get_state", "get_scene", "get_selection", "library_get", "library_add", "library_remove", "library_import", "asset_search", "asset_list", "asset_cancel", "export_file", "library_export", "chart_preview", "chart_close", "ui.key", "ui.pointer", "ui.animate", "set_viewport", "ui.scroll", "set_tool_lock", "begin_text_edit", "update_text", "finish_text_edit", "cancel_gesture", "finalize", "discard_changes"].includes(method)
      || method === "run_action" && activation?.bucketColorCycle === true && parseParams("run_action", input).name === "changeBucketFillBackgroundColor";
    const modalTakeover = method === "set_interface" && Object.entries(parseParams("set_interface", input)).some(([key, value]) => value === true && ["commandPaletteOpen", "shortcutsOpen", "hyperlinkOpen", "shapeSwitchOpen"].includes(key));
    if (this.contactOwner && (!preserveInteraction || ["finalize", "discard_changes", "begin_text_edit"].includes(method) || enteringViewMode || modalTakeover)) {
      this.finishGesture(); this.retireContacts();
    }
    if (this.contactOwner && method === "cancel_gesture" && this.contactOwner !== owner) throw new EngineError("BUSY", "This contact session belongs to another connected client.");
    if (this.textSession && !preserveInteraction && method !== "set_tool") throw new EngineError("BUSY", `Text element ${this.textSession.elementId} is being edited. Finish or cancel that text session before editing the document.`);
    if (this.textSession && this.textSession.owner !== owner && ["preview_font", "ui.key", "ui.pointer", "update_text", "finish_text_edit", "set_tool", "set_tool_lock", "finalize"].includes(method) && !(method === "finish_text_edit" && parseParams("finish_text_edit", input).takeover)) throw new EngineError("BUSY", "This text edit belongs to another connected client. Finish it with takeover:true before starting another edit.");
    if (this.drawShape?.pending && method === "run_action" && ["undo", "redo"].includes(parseParams("run_action", input).name)) return { applied: false, revision: this.revision };
    if (method === "ui.pointer" && !this.ui.viewMode) {
      const pointer = parseParams("ui.pointer", input);
      if (pointer.phase === "down" && (!pointer.button || pointer.button === 0)) {
        const target = textAutoResizeRequest(this.scene(), this.appState(), pointer, this.editorInterface());
        if (target) {
          const result = this.textSession ? await this.formatText([{ name: "autoResize", data: undefined }]) : await this.execute("run_action", { name: "autoResize", data: target }, context);
          return { ...(result && typeof result === "object" ? result : {}), textAutoResize: true, handled: true };
        }
      }
    }
    if (this.flowchartSession && (!preserveInteraction || method === "begin_text_edit" || method === "ui.pointer" && parseParams("ui.pointer", input).phase === "down")) this.flowchartKey({ key: "Control", phase: "up" }, this.flowchartSession.owner);
    const finalizeSketch = method === "run_action" && parseParams("run_action", input).name === "finalize" && !!this.drawShape?.pending;
    if (!preserveInteraction && !(method === "run_action" && parseParams("run_action", input).name === "finalize" && this.ui.multiElementId)) {
      if (this.ui.multiElementId) await this.execute("run_action", { name: "finalize" }, context);
      else this.finishGesture();
    }
    if (method === "ui.pointer") {
      const hover = this.idleLinearHover(parseParams("ui.pointer", input));
      if (hover) return hover;
    }
    switch (method) {
      case "get_font_picker": return { ...fontPicker(this.document.elements, this.document.appState.fontTopPicks, parseParams("get_font_picker", input).query), revision: this.revision };
      case "set_font_top_picks": {
        const fontTopPicks = restoreFontTopPicks(parseParams("set_font_top_picks", input).fontFamilies);
        if (JSON.stringify(this.document.appState.fontTopPicks ?? null) !== JSON.stringify(fontTopPicks)) {
          this.document.appState = { ...this.document.appState, fontTopPicks }; this.syncFontTopPicks(); this.revision++;
          if (this.rendered?.revision === this.revision - 1) this.rendered.revision = this.revision;
        }
        return { topPicks: this.ui.fontTopPicks.picks, defaultTopPicks: defaultFontTopPicks, customized: this.ui.fontTopPicks.customized, revision: this.revision };
      }
      case "preview_font": {
        const { fontFamily } = parseParams("preview_font", input);
        if (this.fontPreview && this.fontPreview.owner !== owner) throw new EngineError("BUSY", "This font preview belongs to another connected client.");
        if (fontFamily === null) {
          if (this.clearFontPreview()) this.revision++;
          return { fontPreview: null, revision: this.revision };
        }
        if (this.opacityPreview) throw new EngineError("BUSY", "Finish the opacity preview before previewing a font.");
        if (this.ui.viewMode || this.gesture) throw new EngineError("BUSY", "Finish the current interaction and leave view mode before previewing a font.");
        if (this.fontPreview?.fontFamily === fontFamily) return { fontPreview: { fontFamily, skipped: this.fontPreview.skipped }, revision: this.revision };
        const preview = await createFontPreview(this.document.elements, this.appState(), this.document.files, fontFamily);
        this.fontPreview = { ...preview, owner }; this.rendered = null; this.revision++;
        return { fontPreview: { fontFamily, skipped: preview.skipped }, revision: this.revision };
      }
      case "get_generations": return { jobs: this.generations.list(owner), revision: this.revision };
      case "select_magicframe_tool": {
        const scene = this.scene();
        const selected = scene.getSelectedElements({ selectedElementIds: this.appState().selectedElementIds });
        const existing = selected.length === 1 && isMagicFrameElement(selected[0]!) ? selected[0]! : null;
        if (!selected.length || !existing && selected.some(element => isFrameLikeElement(element) || element.frameId)) {
          return this.execute("set_tool", { tool: "magicframe" }, context);
        }
        const before = this.capture();
        try {
          let frame = existing;
          if (!frame) {
            // App.onMagicframeToolSelect is an instance field. Keep its workflow here, using source geometry and construction.
            const [minX, minY, maxX, maxY] = getCommonBounds(selected);
            frame = newMagicFrameElement({ ...FRAME_STYLE, x: minX - 50, y: minY - 50,
              width: maxX - minX + 100, height: maxY - minY + 100, opacity: 100, locked: false });
            scene.insertElementsAtIndex([frame], null);
            for (const element of selected) scene.mutateElement(element, { frameId: frame.id });
            assertElementMetadata(scene.getElementsIncludingDeleted());
            this.install(scene); this.ui.selectedIds = [frame.id];
          }
          const result = await this.generations.begin(frame.id, owner, "upstream");
          if (!result) return this.execute("set_tool", { tool: "magicframe" }, context);
          this.remember(); this.revision++; this.checkpointNeeded = true; this.refreshDirty();
          return { ...result, revision: this.revision };
        } catch (error) {
          this.restore(before); await this.generations.reconcile();
          throw error;
        }
      }
      case "generation_begin": {
        const { frameId } = parseParams("generation_begin", input), before = this.capture();
        try {
          const result = await this.generations.begin(frameId, owner);
          this.remember(); this.revision++; this.checkpointNeeded = true; this.refreshDirty();
          return { ...result, revision: this.revision };
        } catch (error) { this.restore(before); throw error; }
      }
      case "generation_partial": {
        const { jobId, html } = parseParams("generation_partial", input);
        const result = this.generations.partial(jobId, owner, html);
        if (result.changed) {
          this.revision++;
          if (this.rendered?.revision === this.revision - 1) this.rendered.revision = this.revision;
        }
        return { ...result, revision: this.revision };
      }
      case "generation_claim": {
        const result = this.generations.claim(parseParams("generation_claim", input).jobId, owner);
        this.revision++;
        return { ...result, revision: this.revision };
      }
      case "generation_finish":
      case "generation_cancel": {
        // Validate the next source version before consuming a provider's one-shot completion.
        const jobId = parseParams(method, input).jobId;
        const job = this.generations.list(owner).find(job => job.jobId === jobId && job.owned);
        if (job) assertElementMetadata(this.document.elements.map(element => element.id === job.iframeId ? { ...element, version: element.version + 1 } : element));
        const terminal = method === "generation_finish" ? parseParams("generation_finish", input).result : null;
        try {
          const result = terminal ? await this.generations.finish(jobId, owner, terminal.status === "done" ? { html: terminal.html } : { error: new Error(terminal.message) })
            : await this.generations.cancel(jobId, owner);
          this.captureGenerationResult([result.iframeId]); this.revision++; this.refreshDirty();
          return { ...result, revision: this.revision };
        } catch (error) {
          if (job && !this.generations.list(owner).some(current => current.jobId === jobId)) this.revision++;
          throw error;
        }
      }
      case "get_embeds": return { embeds: await this.embedPlans(this.opacityPreview?.elements ?? this.document.elements), activeEmbedId: this.ui.activeEmbedId, pendingEmbedActivation: clone(this.ui.pendingEmbedActivation), revision: this.revision };
      case "ui.embed_fullscreen": {
        const { id } = parseParams("ui.embed_fullscreen", input);
        if (this.gesture || this.textSession || this.flowchartSession) throw new EngineError("BUSY", "Finish the current canvas edit before activating embedded content.");
        const previous = JSON.stringify([this.ui.activeEmbedId, this.ui.pendingEmbedActivation, this.ui.selectedIds]);
        await this.activateEmbed(id);
        if (previous !== JSON.stringify([this.ui.activeEmbedId, this.ui.pendingEmbedActivation, this.ui.selectedIds])) this.revision++;
        return { browserFullscreen: { id, enabled: true }, revision: this.revision };
      }
      case "set_active_embed": {
        const { id, activationToken } = parseParams("set_active_embed", input);
        const pending = this.ui.pendingEmbedActivation;
        if (activationToken) {
          if (!pending || pending.id !== id || pending.token !== activationToken) return { activated: false, stale: true, revision: this.revision };
          if (await this.validateEmbedActivation()) { this.revision++; return { activated: false, stale: true, revision: this.revision }; }
          const delay = pending.readyAt - Date.now();
          if (delay > 0) return { activated: false, embedActivationDelay: delay, embedActivationToken: activationToken, revision: this.revision };
        }
        if (id !== null && (this.gesture || this.textSession || this.flowchartSession)) throw new EngineError("BUSY", "Finish the current canvas edit before activating embedded content.");
        const previous = JSON.stringify([this.ui.activeEmbedId, this.ui.pendingEmbedActivation, this.ui.selectedIds]);
        if (id === null) this.deactivateEmbed(); else await this.activateEmbed(id);
        if (previous !== JSON.stringify([this.ui.activeEmbedId, this.ui.pendingEmbedActivation, this.ui.selectedIds])) this.revision++;
        return { activated: id !== null, activeEmbedId: this.ui.activeEmbedId, embedActivationDelay: 0, revision: this.revision };
      }
      case "embed_browser": case "browser_download": case "browser_audio": case "browser_dialog": case "browser_popup": case "browser_file_chooser": case "browser_option_menu": case "browser_color_chooser": case "ui.browser_result": throw new EngineError("BROWSER_HOST_UNAVAILABLE", "This operation requires an attached native browser host.");
      case "ping": return { ready: true, enginePid: process.pid, filePath: this.filePath, revision: this.revision, engineIdentity: runtimeIdentity, executionOrigin };
      case "commands": return { commands: commandManifest() };
      case "chart_preview": {
        const p = parseParams("chart_preview", input), chart = this.chartElements(p);
        return { dialogId: chart.dialogId, type: p.type, colorSeed: chart.colorSeed, theme: this.ui.theme, svg: await renderDocumentSvg(chart.elements, { theme: this.ui.theme, exportWithDarkMode: this.ui.theme === "dark", exportBackground: false }, {}), revision: this.revision };
      }
      case "chart_close": {
        const { dialogId } = parseParams("chart_close", input);
        if (dialogId && this.ui.chartDialog?.id !== dialogId) throw new EngineError("CHART_DIALOG_CONFLICT", "The pasted spreadsheet changed. Close the current dialog instead.");
        const closed = !!this.ui.chartDialog;
        if (closed) { delete this.ui.chartDialog; this.revision++; }
        return { closed, revision: this.revision };
      }
      case "get_locales": return this.readLocale();
      case "set_language": return this.readLocale(parseParams("set_language", input).code);
      case "get_color_palette": {
        const { sourceColorPalette, normalizePickerColor } = await import("./color");
        return { ...sourceColorPalette(), color: normalizePickerColor(parseParams("get_color_palette", input).color ?? "#1e1e1e") };
      }
      case "sample_color": {
        const { sampleDocumentColor } = await import("./color");
        return sampleDocumentColor(this.document.elements, { ...this.document.appState, theme: this.ui.theme }, this.document.files, parseParams("sample_color", input));
      }
      case "asset_search": return searchAssets(parseParams("asset_search", input));
      case "asset_list": return sharedAssetStore.catalog();
      case "inspect_file": return (await import("./dropped")).inspectDroppedFile(parseParams("inspect_file", input).path);
      case "asset_cancel": return cancelAssetSearch(parseParams("asset_cancel", input).jobId);
      case "asset_import": {
        const p = parseParams("asset_import", input), asset = await sharedAssetStore.import(p);
        return this.execute("asset_place", { id: asset.id, x: p.x, y: p.y, width: p.width, expectedRevision: p.expectedRevision });
      }
      case "asset_place": {
        const p = parseParams("asset_place", input), asset = await sharedAssetStore.read(p.id);
        const { path, sourcePath: _sourcePath, previewDataURL: _previewDataURL, ...provenance } = asset;
        const result = await this.insertImage(await readFile(path), asset.mimeType, p, { asset: provenance });
        return { ...result, asset };
      }
      case "get_actions": return { actions: await actionManifest({ elements: this.document.elements, appState: this.appState(), files: this.document.files, filePath: this.filePath }) };
      case "follow_link": {
        const source = this.require(parseParams("follow_link", input).id), url = normalizeLink(source.link ?? "");
        if (!url) throw new EngineError("NO_LINK", "This element has no link.");
        if (!url.toLowerCase().startsWith("cutboard-native:")) return { kind: "external", url, revision: this.revision };
        const { parseDeepLink } = await import("./links");
        let link: ReturnType<typeof parseDeepLink>;
        try { link = parseDeepLink(url); } catch (error) { throw new EngineError("INVALID_LINK", error instanceof Error ? error.message : String(error)); }
        if (!this.filePath || editableDocumentPath(link.file) !== this.filePath) return { kind: "external", url, revision: this.revision };
        if (this.textSession) throw new EngineError("BUSY", "Finish the text edit before following a canvas link.");
        const { getElementsInGroup } = await import("@excalidraw/element");
        const scene = this.scene(), direct = scene.getNonDeletedElementsMap().get(link.id);
        const targets = link.type === "element" ? direct ? [direct] : [] : getElementsInGroup(scene.getNonDeletedElementsMap(), link.id);
        if (!targets.length) throw new EngineError("NOT_FOUND", "The linked element or group no longer exists.");
        this.ui.selectedIds = targets.filter(el => !("containerId" in el && el.containerId)).map(el => el.id);
        await this.execute("run_action", { name: "zoomToFitSelectionInViewport" }, context);
        return { kind: "internal", ids: [...this.ui.selectedIds], url, revision: this.revision };
      }
      case "select_link_target": {
        const result = this.selectLinkTarget(parseParams("select_link_target", input).ids);
        this.revision++; return { ...result, revision: this.revision };
      }
      case "set_link_url": {
        if (!this.ui.elementLink) throw new EngineError("NO_LINK_SESSION", "Start Link to object before editing its link.");
        this.ui.elementLink.link = parseParams("set_link_url", input).link; this.ui.elementLink.targetIds = [];
        this.revision++; return { link: this.ui.elementLink.link, revision: this.revision };
      }
      case "confirm_element_link": {
        const dialog = this.ui.elementLink;
        if (!dialog) throw new EngineError("NO_LINK_SESSION", "There is no element link to confirm.");
        const source = this.require(dialog.sourceId);
        if (source.version !== dialog.sourceVersion) throw new EngineError("REVISION_CONFLICT", "The source element changed while choosing its link. Cancel and restart Link to object.");
        for (const id of dialog.targetIds) this.require(id);
        const changed = (source.link ?? null) !== dialog.link;
        if (changed) {
          const before = this.capture();
          try { this.patch(source.id, { link: dialog.link }); this.remember(); }
          catch (error) { this.restore(before); throw error; }
          this.checkpointNeeded = true;
        }
        this.closeElementLink(); this.revision++; this.refreshDirty();
        return { sourceId: source.id, link: dialog.link, changed, revision: this.revision };
      }
      case "cancel_element_link": this.closeElementLink(); this.revision++; return { canceled: true, revision: this.revision };
      case "get_context_menu": {
        if (this.textSession) throw new EngineError("BUSY", "Finish the text edit before opening a canvas context menu.");
        if (this.ui.multiElementId) await this.execute("finalize", {}, context); else this.finishGesture();
        const p = parseParams("get_context_menu", input), previous = this.ui.selectedIds.join("\0");
        const hit = this.hit(p.x, p.y, true), target = hit?.type === "text" && hit.containerId ? this.require(hit.containerId) : hit;
        const selected = this.selected(), bounds = selected.length ? getCommonBounds(selected) : null;
        const insideSelection = bounds && p.x >= bounds[0] && p.x <= bounds[2] && p.y >= bounds[1] && p.y <= bounds[3];
        if (target && !this.ui.selectedIds.includes(target.id)) {
          const state = this.appState(), elements = this.document.elements.filter(isNonDeletedElement);
          const selected = selectGroupsForSelectedElements({ selectedElementIds: { [target.id]: true }, editingGroupId: state.editingGroupId }, elements, state, null);
          this.ui.selectedIds = elements.filter(el => selected.selectedElementIds[el.id] && !("containerId" in el && el.containerId)).map(el => el.id);
        } else if (!target && !insideSelection) this.ui.selectedIds = [];
        if (this.ui.selectedIds.join("\0") !== previous) this.revision++;
        const type = target || insideSelection ? "element" : "canvas";
        const items = await contextMenuActions({ elements: this.document.elements, appState: this.appState(), files: this.document.files, filePath: this.filePath }, type);
        return { type, items, revision: this.revision };
      }
      case "run_action": {
        const p = parseParams("run_action", input);
        if (finalizeSketch) return { applied: true, revision: this.revision };
        if (p.name === "linkToElement" && !this.filePath) throw new EngineError("NEEDS_PATH", "Save the drawing before creating a local element link.");
        if (p.name === "toggleFullScreen" || p.name === "commandPalette" || p.name === "elementStats") {
          if (p.name === "toggleFullScreen") this.ui.fullscreen = !this.ui.fullscreen;
          if (p.name === "commandPalette") this.ui.commandPaletteOpen = !this.ui.commandPaletteOpen;
          if (p.name === "elementStats") this.ui.statsOpen = true;
          this.revision++; return { applied: true, source: "native", revision: this.revision };
        }
        if (p.name === "copyElementLink") {
          if (!this.filePath) throw new EngineError("NEEDS_PATH", "Save the drawing before copying a deep link.");
          const target = getLinkIdAndTypeFromSelection(this.selected(undefined, false), this.appState());
          if (!target) throw new EngineError("INVALID_PARAMS", "Select an element or group first.");
          return { text: this.nativeLink(target.id, target.type), revision: this.revision, source: "native" };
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
        if (native) return this.execute(native, p.data ?? {}, context);
        const pendingLinear = p.name === "finalize" && this.ui.multiElementId ? this.gesture : null;
        const rollback = this.capture();
        try {
          const result = await performAction(p.name, p.data, { elements: this.document.elements, appState: this.appState(), files: this.document.files, sideUi: this.sideUi }, this.actionSession);
          if (!result.applied) return { applied: false, revision: this.revision };
          this.document.elements = result.elements; this.document.appState = result.appState; this.document.files = result.files;
          if (pendingLinear) {
            this.gesture = null; delete this.ui.multiElementId; SnapCache.destroy(); this.snappingReady = false;
            delete this.ui.snapLines;
          }
          const state = result.appState;
          this.setSelection(state);
          this.ui.zenMode = state.zenModeEnabled; this.ui.viewMode = state.viewModeEnabled;
          this.ui.statsOpen = !!state.stats.open; this.ui.searchOpen = state.openSidebar?.tab === "search";
          this.ui.shortcutsOpen = state.openDialog?.name === "help"; this.ui.hyperlinkOpen = state.showHyperlinkPopup === "editor";
          this.ui.theme = state.theme; this.ui.zoom = state.zoom.value; this.ui.scrollX = state.scrollX; this.ui.scrollY = state.scrollY; this.ui.gridSize = state.gridModeEnabled ? state.gridSize : null;
          this.ui.tool = state.activeTool.type; this.ui.toolLocked = state.activeTool.locked; this.ui.lassoFromSelection = state.activeTool.fromSelection;
          if (state.openDialog?.name === "elementLinkSelector" && !this.ui.elementLink) {
            const source = this.require(state.openDialog.sourceElementId), { t } = await import("@excalidraw/excalidraw/i18n");
            this.ui.elementLink = { sourceId: source.id, sourceVersion: source.version, link: source.link ?? null, targetIds: [], title: t("elementLink.title"), description: t("elementLink.desc") };
            this.ui.selectedIds = []; this.selectionKey = null;
            this.document.appState = { ...this.document.appState, selectedElementIds: {}, selectedGroupIds: {}, hoveredElementIds: {} };
          } else if (state.openDialog?.name !== "elementLinkSelector") delete this.ui.elementLink;
          this.syncStyle(state);
          assertElementMetadata(this.document.elements);
          if (!(styleAction && this.gesture)) {
            const captured = this.history.capture(this.document, { appState: this.appState(), action: pendingLinear ? "IMMEDIATELY" : result.captureUpdate });
            this.document = captured.document;
            if (captured.recorded || result.captureUpdate === "EVENTUALLY") this.checkpointNeeded = true;
          }
          this.revision++; this.refreshDirty();
          return { applied: true, revision: this.revision };
        } catch (error) { this.restore(rollback); if (pendingLinear) this.gesture = pendingLinear; throw error; }
      }
      case "get_stats": {
        const { documentStats } = await import("./query");
        return { ...documentStats(this.document.elements, this.document.files, parseParams("get_stats", input).ids ?? this.ui.selectedIds), revision: this.revision };
      }
      case "search": {
        const { searchDocument } = await import("./query"); const p = parseParams("search", input);
        return searchDocument(this.document.elements, p.query, p.caseSensitive);
      }
      case "get_tools": {
        const { TOOLS } = await import("@excalidraw/excalidraw/components/Tools"), { t } = await import("@excalidraw/excalidraw/i18n");
        return { tools: tools.map(type => ({ type, label: capitalizeString(t(`toolBar.${type}`)), ...(type in TOOLS ? Object.fromEntries(Object.entries(TOOLS[type as keyof typeof TOOLS]).filter(([key]) => key !== "icon")) : {}) })) };
      }
      case "cancel_gesture": {
        this.laser.clear(); this.ui.laserActive = false; this.ui.laserOutlines = [];
        const canceled = this.clearFlowchart() || this.cancelGesture() || !!this.contactOwner;
        this.retireContacts();
        this.revision++; this.refreshDirty();
        return { canceled, revision: this.revision };
      }
      case "ui.animate": {
        const frame = this.laser.frame(this.ui.zoom);
        const eraserFrame = this.eraser?.frame(this.ui.zoom);
        if (frame.active || this.ui.laserActive || this.ui.laserOutlines?.length || eraserFrame?.active || this.ui.eraserActive) {
          this.ui.laserActive = frame.active; this.ui.laserOutlines = frame.outlines; this.revision++;
          this.ui.eraserActive = eraserFrame?.active ?? false; this.ui.eraserOutlines = eraserFrame?.outlines ?? [];
          if (this.rendered?.revision === this.revision - 1) this.rendered.revision = this.revision;
        }
        return { active: frame.active || !!eraserFrame?.active, revision: this.revision };
      }
      case "finalize": {
        const sketch = this.drawShape?.pending;
        if (!this.ui.multiElementId) this.finishGesture();
        if (this.textSession) {
          this.commitText(); this.revision++; this.refreshDirty();
          return { applied: true, revision: this.revision };
        }
        return sketch ? { applied: true, revision: this.revision } : this.execute("run_action", { name: "finalize" }, context);
      }
      case "ui.key": {
        const p = parseParams("ui.key", input);
        // Source history actions also block unrecognized sketches, which have no newElement.
        if (this.drawShape?.pending && p.ctrl && ["z", "y"].includes(p.key.toLowerCase())) return { handled: false, revision: this.revision };
        this.modifiers.sync({ altKey: !!p.alt, shiftKey: !!p.shift, ctrlKey: !!p.ctrl, metaKey: !!p.ctrl });
        if (this.textSession && p.phase !== "up" && isTextAutoResizeShortcut({ key: p.key, altKey: !!p.alt, ctrlKey: !!p.ctrl, metaKey: !!p.ctrl, shiftKey: !!p.shift } as KeyboardEvent)) {
          const text = this.require(this.textSession.elementId);
          if (text.type === "text" && !isBoundToContainer(text)) return this.formatText([{ name: "autoResize", data: undefined }]);
          return { handled: false, revision: this.revision };
        }
        if (!this.textSession && !this.ui.elementLink && !this.ui.viewMode && this.flowchartKey(p, owner)) return { handled: true, revision: this.revision };
        if (p.phase === "up") {
          if (this.textSession || this.ui.elementLink || this.ui.viewMode || !["left", "right", "up", "down", "arrowleft", "arrowright", "arrowup", "arrowdown"].includes(p.key.toLowerCase())) return { handled: false, revision: this.revision };
          break;
        }
        if (this.ui.elementLink) {
          if (p.key.toLowerCase() === "enter") return this.execute("confirm_element_link", {}, context);
          if (p.key.toLowerCase() === "escape") return this.execute("cancel_element_link", {}, context);
          return { ignored: true, revision: this.revision };
        }
        if (this.ui.multiElementId && ["escape", "enter"].includes(p.key.toLowerCase())) return this.execute("finalize", {}, context);
        if (!this.textSession && ["enter", "escape"].includes(p.key.toLowerCase()) && this.document.appState.croppingElementId) {
          this.finishGesture(); this.document.appState = { ...this.document.appState, croppingElementId: null };
          this.revision++; this.refreshDirty(); return { handled: true, croppingElementId: null, revision: this.revision };
        }
        // Source deselect and tool-switch gates ignore Escape while drawing a newElement.
        if (p.key.toLowerCase() === "escape" && (this.drawShape?.preview || this.freehand)) return { handled: false, revision: this.revision };
        if (!this.textSession && p.key.toLowerCase() === "enter") {
          const scene = this.scene(), state = this.appState(), selected = scene.getSelectedElements(state);
          const element = selected.length === 1 ? selected[0] : null;
          if (element?.type === "image") return this.execute("run_action", { name: "cropEditor" }, context);
          if (element && !this.ui.viewMode) {
            if (p.ctrl || element.type === "line") {
              if (isLinearElement(element) && !isElbowArrow(element) && (!state.selectedLinearElement?.isEditing || state.selectedLinearElement.elementId !== element.id)) return this.execute("run_action", { name: "toggleLinearEditor" }, context);
              return { handled: true, revision: this.revision };
            }
            if (element.type === "text" || isValidTextContainer(element)) {
              const center = getContainerCenter(element, scene.getNonDeletedElementsMap());
              await this.execute("begin_text_edit", { id: element.id, x: center.x, y: center.y }, context);
              this.ui.textSelection = [0, this.ui.textCaret!];
              return this.textSessionResult({ kind: "all" });
            }
            if (isFrameLikeElement(element)) return { editFrameId: element.id, name: element.name ?? "", revision: this.revision };
          }
        }
        if (!this.textSession && !(this.gesture && p.key.toLowerCase() === "escape") && !["left", "right", "up", "down", "arrowleft", "arrowright", "arrowup", "arrowdown"].includes(p.key.toLowerCase()) && !(p.ctrl && !p.alt && ["c", "x", "v"].includes(p.key.toLowerCase()))) {
          const shortcut = await resolveShortcut({ elements: this.document.elements, appState: this.appState() }, p);
          if (shortcut && "action" in shortcut) return this.execute("run_action", { name: shortcut.action }, context);
          if (shortcut && "tool" in shortcut && (!this.ui.viewMode || shortcut.tool === "hand" || shortcut.tool === "laser")) {
            const state = this.appState();
            if (state.newElement || state.selectionElement || state.selectedElementsAreBeingDragged
              || this.gesture?.kind === "create" && this.ui.tool !== "autoshape" || this.gesture?.kind === "text" || this.gesture?.selectionBox || this.gesture?.selectionPointer?.drag.hasOccurred) return { handled: false, revision: this.revision };
            if (shortcut.tool === "bucketfill" && state.activeTool.type === "bucketfill") return this.cycleBucketColor(context);
            const arrowType = shortcut.tool === "arrow" && state.activeTool.type === "arrow"
              ? state.currentItemArrowType === ARROW_TYPE.sharp ? ARROW_TYPE.round : state.currentItemArrowType === ARROW_TYPE.round ? ARROW_TYPE.elbow : ARROW_TYPE.sharp
              : undefined;
            if (arrowType !== undefined) (await this.getCursorHints()).arrowTypeCycled(arrowType);
            else if (shortcut.tool === "arrow" || shortcut.tool === "line") (await this.getCursorHints()).toolShortcut(shortcut.tool, /^\d$/.test(p.key) ? "digit" : "letter", state.currentItemArrowType);
            return this.execute("set_tool", { tool: shortcut.tool }, context, { toggle: true, arrowType });
          }
        }
        if (lockShortcut && !this.textSession) return this.execute("set_tool_lock", { locked: !this.ui.toolLocked }, context);
        break;
      }
      // The transport snapshots after command reconciliation and autosave finish.
      case "subscribe": return context?.deferSubscriptionSnapshot ? { revision: this.revision } : this.snapshot();
      case "get_state": return this.snapshot(parseParams("get_state", input).sinceRevision);
      case "get_selection": return { ids: [...this.ui.selectedIds], elements: clone(this.selected()) };
      case "get_scene": {
        const p = parseParams("get_scene", input);
        return { revision: this.revision, elements: clone(this.document.elements.filter(el => (p.includeDeleted || !el.isDeleted) && (!p.ids || p.ids.includes(el.id)) && (!p.type || p.type === el.type))), appState: clone(this.document.appState), files: clone(this.document.files) };
      }
      case "begin_text_edit": {
        if (this.ui.multiElementId) await this.execute("finalize", {}, context); else this.finishGesture();
        const p = parseParams("begin_text_edit", input);
        if (this.textSession) throw new EngineError("BUSY", "A text edit is already active. Finish or cancel it before starting another edit.");
        const before = this.capture();
        try {
          const hit = p.id ? this.require(p.id) : p.hitTest ? this.textAt(p.x, p.y) : null;
          if (p.id && hit && hit.type !== "text" && !isTextBindableContainer(hit)) throw new EngineError("INVALID_PARAMS", "This element cannot contain bound text.");
          const target = hit && (hit.type === "text" || isTextBindableContainer(hit)) ? hit : null;
          let id = target?.type === "text" ? target.id : target?.boundElements?.find(item => item.type === "text")?.id;
          if (!id) { const result = this.apply("add_text", { text: "", x: p.x, y: p.y, style: p.style, containerId: target?.id }) as { ids: string[] }; id = result.ids[0]!; }
          assertElementMetadata(this.document.elements);
          this.startTextSession(id, before, owner);
        } catch (error) { this.restore(before); this.textSession = null; throw error; }
        this.revision++; this.checkpointNeeded = true; this.refreshDirty();
        return this.textSessionResult();
      }
      case "update_text": {
        const p = parseParams("update_text", input);
        if (!this.textSession || this.textSession.id !== p.sessionId) throw new EngineError("TEXT_SESSION_CONFLICT", "This text edit session has ended or changed.");
        const before = this.capture();
        try { this.patch(this.textSession.elementId, { text: p.text, originalText: p.text }); assertElementMetadata(this.document.elements); }
        catch (error) { this.restore(before); throw error; }
        this.revision++; this.checkpointNeeded = true; this.refreshDirty();
        return { sessionId: p.sessionId, elementId: this.textSession.elementId, revision: this.revision };
      }
      case "finish_text_edit": {
        const p = parseParams("finish_text_edit", input);
        if (!this.textSession || this.textSession.id !== p.sessionId) throw new EngineError("TEXT_SESSION_CONFLICT", "This text edit session has ended or changed.");
        const elementId = this.textSession.elementId;
        if (p.cancel) { const before = this.textSession.before; this.textSession = null; this.restore(before, { preserveFontTopPicks: true }); clearTextUi(this.ui); this.document.appState = { ...this.document.appState, editingTextElement: null }; }
        else this.commitText();
        this.revision++; this.checkpointNeeded = true; this.refreshDirty();
        return { elementId, revision: this.revision, canceled: !!p.cancel };
      }
      case "add_image": {
        const p = parseParams("add_image", input);
        return this.insertPreparedImage(await prepareImagePath(p.path, this.document.files), p);
      }
      case "add_images": return this.insertImages(parseParams("add_images", input));
      case "paste_image": {
        const p = parseParams("paste_image", input);
        return this.insertImage(Buffer.from(p.data, "base64"), p.mimeType, p);
      }
      case "import_mermaid": {
        const p = parseParams("import_mermaid", input);
        const { parseMermaidElements } = await import("./mermaid");
        const diagram = await parseMermaidElements(p.definition, { fontSize: p.fontSize });
        const before = this.capture();
        try {
          const ids = this.insertElements(diagram.elements, diagram.files, p.x, p.y);
          this.remember(); this.revision++; this.checkpointNeeded = true; this.refreshDirty();
          return { ids, editable: diagram.editable, revision: this.revision };
        } catch (error) { this.restore(before); throw error; }
      }
      case "save": return this.save(parseParams("save", input));
      case "discard_changes": {
        let body: string | null = null;
        if (this.filePath) {
          try { body = await readFile(this.filePath, "utf8"); } catch (error) { if (!isMissing(error)) throw error; }
        }
        const fresh = new DocumentStore(body === null ? undefined : parseDocument(JSON.parse(body)));
        await this.ensureLibrary(); await this.migrateLibrary(fresh.document);
        if (this.filePath) await removeRecoveryJournal(recoveryJournalPath(this.filePath));
        const { width, height, scale, assetCatalogRevision, libraryRevision, localeRevision, theme, style } = this.ui;
        const preferences = this.preferencesStore ? appPreferences(this.appState()) : {};
        await this.generations.reset();
        this.document = { ...fresh.document, appState: { ...fresh.document.appState, ...preferences, fontTopPicks: this.document.appState.fontTopPicks } }; this.ui = { ...fresh.ui, width, height, scale, assetCatalogRevision, libraryRevision, localeRevision, ...(this.preferencesStore ? { theme, style } : {}) };
        this.syncFontTopPicks();
        this.diskHash = body === null ? null : hash(body); this.savedHash = fresh.savedHash;
        this.history.reset(this.document); this.gesture = null; this.textToolGesture = null; this.textSession = null; this.laser.clear(); this.clearEraser(); this.clearFlowchart(); this.selectionKey = null;
        this.recovery = null; this.recoveryHash = null; this.checkpointNeeded = false; this.persistenceError = null; this.dirty = false; this.rendered = null; this.revision++;
        return { discarded: true, filePath: this.filePath, revision: this.revision };
      }
      case "export_file": {
        const p = parseParams("export_file", input);
        const path = p.path ? canonicalFilePath(p.path) : undefined;
        if (path === this.filePath) throw new EngineError("FILE_CONFLICT", "Use Save to update the open drawing, or choose another export path.");
        const release = path ? await claimFile(path) : null;
        try {
        if (path && (p.format === "excalidraw" || ![".png", ".svg"].includes(extname(path).toLowerCase()))) {
          await assertNoRecovery(path);
          if (await Bun.file(path).exists()) throw new EngineError("FILE_CONFLICT", `File already exists: ${path}. Choose another export path, or use Save with explicit force to replace a closed drawing.`);
        }
        const { elements, appState, files, ...extras } = this.document;
        return await exportDocument({ elements: p.ids ? this.selected(p.ids) : elements, appState, files, extras, format: p.format, path });
        } finally { await release?.(); }
      }
      case "import_file": {
        const p = parseParams("import_file", input);
        const imported = await importDocument(p.path);
        const next = this.history.prepareReplacement({ ...imported, appState: { ...imported.appState, fontTopPicks: this.document.appState.fontTopPicks } });
        await this.ensureLibrary(); await this.migrateLibrary(next);
        const before = this.capture();
        try {
          this.document = next; this.ui.selectedIds = []; this.ui.gridSize = next.appState.gridModeEnabled ? next.appState.gridSize ?? 20 : null; this.selectionKey = null;
          this.document = this.history.capture(this.document, { appState: this.appState() }).document;
        } catch (error) { this.restore(before); throw error; }
        await this.generations.reset();
        this.persistenceError = null; this.checkpointNeeded = true; this.revision++; this.refreshDirty();
        return { importedPath: resolve(p.path), filePath: this.filePath, revision: this.revision, count: next.elements.length };
      }
      case "library_get": return this.libraryItems();
      case "library_add": {
        await this.ensureLibrary();
        const p = parseParams("library_add", input), elements = clone(this.selected(p.ids));
        if (!elements.length) throw new EngineError("EMPTY_SELECTION", "Select elements to add to the library.");
        const files = this.filesFor(elements);
        if (this.libraryStore) {
          const result = await this.libraryStore.add({ elements, files, name: p.name });
          this.setLibraryRevision(result.libraryRevision); return { ...result, revision: this.revision };
        }
        const item = parseLibraryDocument({ type: "excalidrawlib", version: 2, libraryItems: [{ id: randomUUID(), name: p.name ?? "Untitled", elements, files, created: Date.now() }] }).items[0]!;
        this.memoryLibrary = [item, ...this.memoryLibrary]; this.setLibraryRevision(hash(JSON.stringify(this.memoryLibrary)));
        return { id: item.id, added: 1, libraryRevision: this.ui.libraryRevision, revision: this.revision };
      }
      case "library_remove": {
        await this.ensureLibrary();
        const p = parseParams("library_remove", input), ids = p.ids ?? [p.id!];
        if (this.libraryStore) {
          const result = await this.libraryStore.remove(ids); this.setLibraryRevision(result.libraryRevision); return { ...result, revision: this.revision };
        }
        for (const id of ids) if (!this.memoryLibrary.some(item => item.id === id)) throw new EngineError("NOT_FOUND", `Unknown library item: ${id}`);
        this.memoryLibrary = this.memoryLibrary.filter(item => !ids.includes(item.id)); this.setLibraryRevision(hash(JSON.stringify(this.memoryLibrary)));
        return { removed: new Set(ids).size, libraryRevision: this.ui.libraryRevision, revision: this.revision };
      }
      case "library_import": {
        await this.ensureLibrary();
        const p = parseParams("library_import", input);
        if (this.libraryStore) {
          const result = await this.libraryStore.import(p.path); this.setLibraryRevision(result.libraryRevision); return { ...result, revision: this.revision };
        }
        const imported = parseLibraryDocument(JSON.parse(await readFile(p.path, "utf8"))).items;
        this.memoryLibrary = [...imported, ...this.memoryLibrary]; this.setLibraryRevision(hash(JSON.stringify(this.memoryLibrary)));
        return { count: imported.length, added: imported.length, libraryRevision: this.ui.libraryRevision, revision: this.revision };
      }
      case "library_export": {
        await this.ensureLibrary();
        const p = parseParams("library_export", input);
        if (this.libraryStore) { const result = await this.libraryStore.export(p.path); this.setLibraryRevision(result.libraryRevision); return { ...result, revision: this.revision }; }
        await atomicWrite(resolve(p.path), (await import("./files")).serializeLibrary(this.memoryLibrary));
        return { path: resolve(p.path), count: this.memoryLibrary.length, libraryRevision: this.ui.libraryRevision, revision: this.revision };
      }
    }
    const paste = method === "paste" ? parseParams("paste", input) : null;
    const batch = method === "batch" ? parseParams("batch", input) : null;
    const pastePlans = new Map<number, PreparedClipboardPaste>();
    if (paste) pastePlans.set(0, await prepareClipboardPaste(paste));
    for (const [index, item] of batch?.commands.entries() ?? []) {
      if (!contentMethods.has(item.method) || item.method === "batch") throw new EngineError("INVALID_PARAMS", `Command ${item.method} is not a document mutation allowed inside a batch.`);
      if (item.method === "paste") pastePlans.set(index, await prepareClipboardPaste(parseParams("paste", item.params ?? {})));
    }
    const pointerRequest = method === "ui.pointer";
    const pointer = pointerRequest ? parseParams("ui.pointer", input) : null;
    const activeGesture = pointer && pointer.phase !== "down" ? this.gesture : null;
    const movingGesture = pointer?.phase === "move" ? this.gesture : null;
    const idlePointer = pointer?.phase === "move" && !this.hasPendingGesture && !this.textSession && !this.textToolGesture
      && !this.drawShape?.pending
      && (this.ui.tool === "text" || this.ui.selectedIds.length !== 1 || !this.document.elements.some(element => element.id === this.ui.selectedIds[0] && !element.isDeleted && isLinearElement(element)));
    // Grid changes persist in the drawing; other viewport fields only affect presentation.
    const navigation = method === "ui.scroll" || method === "set_viewport" && parseParams("set_viewport", input).gridSize === undefined;
    const before = movingGesture?.before ?? this.capture({ appStateOnly: idlePointer || method === "ui.scroll" || method === "set_viewport" });
    const beforeTheme = this.ui.theme, beforeZoom = this.ui.zoom, beforeEditingText = this.ui.editingTextId;
    const beforeDrawShapeViewport = this.drawShape?.pending ? [this.ui.scrollX, this.ui.scrollY, this.ui.width, this.ui.height, this.ui.scale].join(":") : null;
    const beforeVersion = pointerRequest ? getSceneVersion(this.document.elements) : null;
    const beforeHash = pointerRequest ? null : before.contentHash;
    const beforeUi = JSON.stringify(this.ui);
    const beforeErasure = this.ui.erasurePendingIds.join("\0");
    const beforeClipboard = this.clipboard, beforeTextClipboard = this.textClipboard;
    try {
      let result: unknown;
      if (method === "ui.pointer") {
        const croppingId = this.document.appState.croppingElementId;
        const image = croppingId ? this.document.elements.find(el => el.id === croppingId) : undefined;
        if (image?.type === "image" && image.fileId && !this.imageSize(image.fileId)) {
          const file = this.document.files[image.fileId];
          if (!file) throw new EngineError("NOT_FOUND", "The image source is missing.");
          const decoded = await loadHTMLImageElement(file.dataURL, renderEnvironment().createImage); this.imageSizes.set(file, { dataURL: file.dataURL, mimeType: file.mimeType, width: decoded.naturalWidth, height: decoded.naturalHeight });
        }
        result = await this.pointer(pointer!, before, owner, freehandScene, sourcePointer);
        if (pointer!.phase === "down" && this.gesture) {
          this.gesture.owner = owner; this.gesture.pointerId = pointer!.pointerId; this.gesture.pointerType = sourcePointer!.pointerType;
        }
        if (result && typeof result === "object" && "finalizeLinear" in result) return this.execute("run_action", { name: "finalize", data: result.finalizeLinear === true ? undefined : result.finalizeLinear }, context);
        if (pointer!.phase === "down") {
          const gesture = this.gesture, element = gesture?.draftId ? this.document.elements.find(el => el.id === gesture.draftId) : null;
          const latest = this.ui.multiElementId || gesture && (["move", "marquee", "resize", "rotate", "crop", "label"].includes(gesture.kind) || gesture.kind === "create" && element?.type !== "freedraw");
          result = { ...(result && typeof result === "object" ? result : {}), pointerMode: latest ? "latest" : "samples" };
        }
        result = { ...(result && typeof result === "object" ? result : {}), pointerPhase: pointer!.phase };
      }
      else if (method === "ui.key") result = this.key(parseParams("ui.key", input));
      else if (method === "undo" || method === "redo") {
        result = { changed: this.performHistory(method === "redo") };
      } else if (method === "library_insert") {
        const p = parseParams("library_insert", input), selection = await this.librarySelection(p.ids ?? [p.id!]);
        result = { ids: this.insertElements(selection.elements, selection.files, p.x, p.y) };
      } else if (paste) result = this.paste(paste, pastePlans.get(0)!);
      else if (batch) {
        const results: unknown[] = [];
        for (const [index, item] of batch.commands.entries()) {
          if (item.method === "library_insert") {
            const entry = parseParams("library_insert", item.params), selection = await this.librarySelection(entry.ids ?? [entry.id!]);
            results.push({ ids: this.insertElements(selection.elements, selection.files, entry.x, entry.y) });
          } else if (item.method === "paste") results.push(this.paste(parseParams("paste", item.params ?? {}), pastePlans.get(index)!));
          else results.push(this.apply(item.method as Method, item.params ?? {}));
        }
        result = { results };
      } else result = this.apply(method, input, activation);
      assertElementMetadata(this.document.elements);
      const changed = pointerRequest ? getSceneVersion(this.document.elements) !== beforeVersion : !navigation && this.documentHash() !== beforeHash;
      if (changed && !this.gesture) this.checkpointNeeded = true;
      if (changed && (contentMethods.has(method) || method === "ui.key" && !this.textSession && !["z", "y", "escape", "enter"].includes(parseParams("ui.key", input).key.toLowerCase()))) {
        // Active drafts capture their own release repair; an already captured nudge only rebases.
        if (key?.phase === "up") {
          if (!this.hasPendingGesture) this.document = this.history.capture(this.document, { action: "NEVER", appState: this.appState() }).document;
        }
        else this.remember();
      }
      const clearedBindingHint = key?.phase === "up" && !!before.document.appState.suggestedBinding && !this.document.appState.suggestedBinding;
      if (changed || clearedBindingHint || JSON.stringify(this.ui) !== beforeUi) {
        this.revision++;
        const drawShapeViewport = this.drawShape?.pending ? [this.ui.scrollX, this.ui.scrollY, this.ui.width, this.ui.height, this.ui.scale].join(":") : null;
        if (!changed && beforeTheme === this.ui.theme && beforeZoom === this.ui.zoom && beforeEditingText === this.ui.editingTextId && beforeErasure === this.ui.erasurePendingIds.join("\0") && beforeDrawShapeViewport === drawShapeViewport && this.rendered?.revision === this.revision - 1) this.rendered.revision = this.revision;
      }
      if (pointerRequest && (this.gesture || this.textSession)) this.dirty ||= changed;
      else this.refreshDirty(navigation ? before.contentHash : undefined);
      return { ...(result && typeof result === "object" ? result : { value: result }), revision: this.revision };
    } catch (error) {
      this.clipboard = beforeClipboard; this.textClipboard = beforeTextClipboard;
      if (activeGesture && (this.gesture === activeGesture || activeGesture.kind === "label" || activeGesture.kind === "freehand" || activeGesture.selectionPointer?.hit.hasBeenDuplicated)) {
        if (this.gesture === activeGesture) this.cancelGesture(); else this.restoreHistory(activeGesture.before);
        this.revision++; this.refreshDirty();
        throw new EngineError(error instanceof EngineError ? error.code : "GESTURE_FAILED", `The gesture was canceled: ${error instanceof Error ? error.message : String(error)}`);
      }
      this.restore(before);
      if (activeGesture?.kind === "draw-shape" && !this.drawShape) this.changedDrawShape();
      throw error;
    }
  }
  private apply(method: Method, input: unknown, activation?: ToolActivation): unknown {
    switch (method) {
      case "chart_insert": {
        const p = parseParams("chart_insert", input), chart = this.chartElements(p), bounds = getCommonBounds(chart.elements);
        const center = { x: this.ui.width / 2 / this.ui.zoom - this.ui.scrollX, y: this.ui.height / 2 / this.ui.zoom - this.ui.scrollY };
        const ids = this.insertElements(chart.elements, {}, center.x - (bounds[2] - bounds[0]) / 2, center.y - (bounds[3] - bounds[1]) / 2);
        this.ui.tool = this.appState().preferredSelectionTool.type; this.ui.lassoFromSelection = false;
        delete this.ui.chartDialog;
        return { ids, dialogId: chart.dialogId, type: p.type, colorSeed: chart.colorSeed };
      }
      case "bucket_fill": {
        const p = parseParams(method, input), scene = this.scene(), map = scene.getNonDeletedElementsMap();
        const result = computeBucketFillPolygon({ point: pointFrom(p.x, p.y), elements: scene.getNonDeletedElements(), elementsMap: map });
        if (!result.ok) return { filled: false, reason: result.reason };
        const hit = this.hit(p.x, p.y);
        const style = { ...this.ui.style, ...p.style };
        const backgroundColor = style.backgroundColor === "transparent" ? COLOR_PALETTE.green[DEFAULT_ELEMENT_BACKGROUND_COLOR_INDEX] : style.backgroundColor;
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
        const p = parseParams(method, input);
        this.uncropImages([p.id]); return { id: p.id };
      }
      case "uncrop_images": return { ids: this.uncropImages(parseParams(method, input).ids) };
      case "create_elements": return { ids: this.create(parseParams(method, input).elements) };
      case "update_elements": {
        const p = parseParams(method, input);
        const scene = this.scene();
        for (const update of p.updates) this.patch(update.id, update.fields, true, scene);
        this.install(scene);
        return { ids: p.updates.map(item => item.id) };
      }
      case "set_position": case "set_dimension": {
        const p = parseParams(method, input), targets = this.selected(p.ids, false).filter(isNonDeletedElement);
        const scene = this.scene(), current = this.appState();
        const state = p.ids ? { ...current, ...selectGroupsForSelectedElements({ selectedElementIds: Object.fromEntries(targets.map(element => [element.id, true])), editingGroupId: current.editingGroupId }, scene.getNonDeletedElements(), current, null) } : current;
        const elements = scene.getSelectedElements({ selectedElementIds: state.selectedElementIds, includeBoundTextElement: false });
        if (p.property === "x" || p.property === "y") setPosition(scene, elements, state, p.property, p.value);
        else setDimension(scene, elements, state, p.property, p.value, this.actionSession.forScene(scene, state), this.inspectorPosition.read(elements, scene.getNonDeletedElementsMap(), state)?.[p.property] ?? null);
        this.install(scene);
        return { ids: targets.map(element => element.id) };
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
        const p = parseParams(method, input), scene = this.scene(), current = this.appState();
        const selectedElementIds = p.ids ? Object.fromEntries(this.selected(p.ids, false).map(element => [element.id, true as const])) : current.selectedElementIds;
        const state = { ...current, selectedElementIds, selectedLinearElement: current.selectedLinearElement && selectedElementIds[current.selectedLinearElement.elementId] ? current.selectedLinearElement : null };
        const elements = clone(scene.getSelectedElements({ selectedElementIds, includeBoundTextElement: true, includeElementsInFrames: true }));
        const files = this.filesFor(elements);
        const text = JSON.stringify({ type: "excalidraw/clipboard", elements, files });
        if (method === "cut") {
          const app = this.selectionHost({ scene, state }) as unknown as AppClassProperties;
          const result = actionDeleteSelected.perform(scene.getElementsIncludingDeleted(), state, { withFrameChildren: true }, app);
          if (result instanceof Promise) throw new EngineError("UPSTREAM_HOST_CHANGED", "The upstream cut deletion action is no longer synchronous.");
          if (result) {
            this.document.elements = [...(result.elements ?? scene.getElementsIncludingDeleted())];
            const next = { ...state, ...result.appState };
            this.setSelection(next);
            this.ui.tool = next.activeTool.type; this.ui.toolLocked = next.activeTool.locked; this.ui.lassoFromSelection = next.activeTool.fromSelection;
          }
        }
        this.clipboard = elements;
        return { text, ids: elements.map(el => el.id) };
      }
      case "select": {
        const p = parseParams(method, input); if (this.ui.elementLink) return this.selectLinkTarget(p.ids);
        this.selected(p.ids); this.ui.selectedIds = p.ids; return { ids: p.ids };
      }
      case "set_interface": {
        const p = parseParams(method, input);
        const keys = ["fullscreen", "commandPaletteOpen", "zenMode", "viewMode", "statsOpen", "searchOpen", "shortcutsOpen", "hyperlinkOpen", "shapeSwitchOpen", "inspectorOpen"] as const;
        for (const key of keys) if (p[key] !== undefined) this.ui[key] = p[key];
        if (p.inspectorOpen === undefined || keys.some(key => key !== "inspectorOpen" && p[key] !== undefined)) {
          const state = this.appState();
          this.document.appState = { ...this.document.appState, zenModeEnabled: this.ui.zenMode, viewModeEnabled: this.ui.viewMode, stats: { ...state.stats, open: this.ui.statsOpen }, openSidebar: this.ui.searchOpen ? { name: "default", tab: "search" } : null, openDialog: this.ui.shortcutsOpen ? { name: "help" } : state.openDialog?.name === "elementLinkSelector" ? state.openDialog : null, showHyperlinkPopup: this.ui.hyperlinkOpen ? "editor" : false };
        }
        return { interface: clone(this.ui) };
      }
      case "set_tool": return this.activateTool(parseParams(method, input), activation);
      case "set_tool_lock": {
        const { locked } = parseParams(method, input);
        if (locked === this.ui.toolLocked) return { locked };
        const state = this.appState();
        const activeTool = { ...updateActiveTool(state, locked ? state.activeTool : { type: state.preferredSelectionTool.type }), locked };
        this.document.appState = { ...this.document.appState, activeTool };
        this.ui.tool = activeTool.type; this.ui.toolLocked = locked; this.ui.lassoFromSelection = activeTool.fromSelection;
        return { locked };
      }
      case "add_points": {
        const p = parseParams(method, input), scene = this.scene(), el = scene.getNonDeletedElementsMap().get(p.id);
        if (!el || !isLinearElement(el)) throw new EngineError("INVALID_PARAMS", "Point editing requires a line or arrow.");
        if (isElbowArrow(el)) throw new EngineError("INVALID_PARAMS", "Elbow arrow points are controlled by upstream routing; move an endpoint instead.");
        LinearElementEditor.addPoints(el, scene, p.points.map(point => p.coordinates === "world" ? LinearElementEditor.pointFromAbsoluteCoords(el, pointFrom(point[0], point[1]), scene.getNonDeletedElementsMap()) : pointFrom(point[0], point[1])));
        this.install(scene); return { id: el.id, points: el.points };
      }
      case "delete_points": {
        const p = parseParams(method, input), scene = this.scene(), el = scene.getNonDeletedElementsMap().get(p.id);
        if (!el || !isLinearElement(el)) throw new EngineError("INVALID_PARAMS", "Point editing requires a line or arrow.");
        if (p.indices.some(index => index >= el.points.length)) throw new EngineError("INVALID_PARAMS", "Point index is outside the element.");
        if (isElbowArrow(el)) throw new EngineError("INVALID_PARAMS", "Elbow arrow points are controlled by upstream routing.");
        if (el.points.length - new Set(p.indices).size < 2) return this.apply("delete_elements", { ids: [el.id] });
        LinearElementEditor.deletePoints(el, this.actionSession.forScene(scene, this.appState()), p.indices);
        this.install(scene); return { id: el.id, points: el.points };
      }
      case "set_style": {
        const p = parseParams(method, input), parsed = elementFieldsSchema.safeParse(p.style);
        if (!parsed.success) throw new EngineError("INVALID_PARAMS", parsed.error.message);
        assertMutableElementFields(parsed.data);
        const targets = this.selected(p.ids);
        this.ui.style = { ...this.ui.style, ...parsed.data };
        const scene = this.scene();
        for (const el of targets) this.patch(el.id, parsed.data, true, scene);
        this.install(scene);
        return { style: this.ui.style, ids: targets.map(el => el.id) };
      }
      case "set_viewport": {
        const p = parseParams(method, input);
        if (p.sideUi) this.sideUi = p.sideUi;
        if (p.gridSize !== undefined) this.document.appState = { ...this.document.appState, gridModeEnabled: p.gridSize !== null, ...(p.gridSize !== null ? { gridSize: p.gridSize, objectsSnapModeEnabled: false } : {}) };
        for (const key of ["width", "height", "scale", "zoom", "scrollX", "scrollY", "theme", "gridSize"] as const) {
          const value = p[key]; if (value !== undefined) Object.assign(this.ui, { [key]: value });
        }
        this.viewportMeasured ||= p.width !== undefined && p.height !== undefined;
        if (this.viewportMeasured && (p.width !== undefined || p.height !== undefined)) this.cursorHints?.setViewport({ left: 0, top: 0, width: this.ui.width, height: this.ui.height }, { width: 28, height: 28 });
        return { viewport: this.ui };
      }
      case "ui.scroll": {
        const p = parseParams(method, input); this.ui.scrollX -= p.deltaX / this.ui.zoom; this.ui.scrollY -= p.deltaY / this.ui.zoom; if (p.zoom) this.ui.zoom = p.zoom; return {};
      }
      case "duplicate": { const p = parseParams(method, input); return { ids: this.duplicate(p.ids, p.dx, p.dy) }; }
      case "group": {
        const p = parseParams(method, input), groupId = randomUUID(), targets = this.selected(p.ids), scene = this.scene();
        for (const el of targets) this.patch(el.id, { groupIds: [...el.groupIds, groupId] }, false, scene);
        this.install(scene);
        return { groupId };
      }
      case "ungroup": {
        const p = parseParams(method, input), targets = this.selected(p.ids), scene = this.scene();
        for (const el of targets) this.patch(el.id, { groupIds: el.groupIds.slice(0, -1) }, false, scene);
        this.install(scene);
        return {};
      }
      case "lock": case "unlock": {
        const p = parseParams(method, input), targets = this.selected(p.ids), scene = this.scene();
        for (const el of targets) this.patch(el.id, { locked: method === "lock" }, false, scene);
        this.install(scene); return {};
      }
      case "align": {
        const p = parseParams(method, input), scene = this.scene();
        alignElements(this.selected(p.ids).filter(el => !el.isDeleted) as Parameters<typeof alignElements>[0], { axis: p.axis, position: p.position }, scene, this.appState(), renderEnvironment());
        this.install(scene); return {};
      }
      case "distribute": {
        const p = parseParams(method, input), scene = this.scene();
        if (this.selected(p.ids).length < 3) throw new EngineError("INVALID_PARAMS", "Distribution requires at least three elements.");
        distributeElements(this.selected(p.ids) as Parameters<typeof distributeElements>[0], scene.getElementsMapIncludingDeleted(), { axis: p.axis, space: "between" }, this.appState(), scene, renderEnvironment());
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
        if (p.style && "containerId" in p.style) throw new EngineError("INVALID_PARAMS", "Use the containerId parameter to bind text.");
        const container = p.containerId ? this.require(p.containerId) : null;
        if (container && !isTextBindableContainer(container)) throw new EngineError("INVALID_PARAMS", "This element cannot contain bound text.");
        if (container && getBoundTextElement(container, new Map(this.document.elements.filter(isNonDeletedElement).map(element => [element.id, element])))) throw new EngineError("INVALID_PARAMS", "This element already has a label.");
        const ids = this.create([{ type: "text", x: p.x ?? 0, y: p.y ?? 0, text: p.text, ...p.style }]);
        if (container) {
          const scene = this.scene(), state = this.appState(), text = this.require(ids[0]!);
          if (text.type !== "text") throw new EngineError("INVALID_PARAMS", "Expected text.");
          const result = bindTextToContainer(scene.getElementsIncludingDeleted(), state, text, container as Parameters<typeof bindTextToContainer>[3], this.selectionHost({ scene, renderEnvironment: renderEnvironment() }) as unknown as AppClassProperties);
          if (!result) throw new EngineError("UPSTREAM_HOST_CHANGED", "Text binding did not return its source result.");
          this.document.elements = [...(result.elements ?? scene.getElementsIncludingDeleted())];
          this.setSelection({ ...state, ...result.appState });
          const frame = container.frameId ? this.document.elements.find(element => element.id === container.frameId) : undefined;
          if (frame && isFrameLikeElement(frame)) this.document.elements = addElementsToFrame(this.document.elements, [container, this.require(text.id)], frame);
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
        updateBoundElements(source, scene, { renderEnvironment: renderEnvironment() }); updateBoundElements(target, scene, { renderEnvironment: renderEnvironment() }); this.install(scene);
        if (p.label) this.apply("add_text", { text: p.label, containerId: arrow.id });
        return { ids, arrowId: arrow.id };
      }
      default: throw new EngineError("METHOD_NOT_FOUND", `Cannot mutate with ${method}`);
    }
  }
  private activateTool(request: Params<"set_tool">, activation?: ToolActivation) {
    this.commitText();
    const state = this.appState(), tool = { type: request.tool, ...(request.locked !== undefined ? { locked: request.locked } : {}) };
    const isToggleTool = TOGGLE_TOOLS.includes(tool.type);
    const activeTool = activation?.toggle && isToggleTool && state.activeTool.type === tool.type
      ? updateActiveTool(state, { ...(state.activeTool.lastActiveTool ?? { type: state.preferredSelectionTool.type }), lastActiveTool: null })
      : isToggleTool && state.activeTool.type !== tool.type
      ? updateActiveTool(state, { ...tool, lastActiveTool: state.activeTool })
      : updateActiveTool(state, tool);
    this.document.appState = { ...this.document.appState, activeTool, textToolHover: null, snapLines: [], originSnapOffset: null, activeEmbeddable: null, frameToHighlight: null,
      ...(activation?.arrowType !== undefined ? { currentItemArrowType: activation.arrowType } : {}),
      ...(!isLinearElementType(activeTool.type) ? { suggestedBinding: null } : {}),
      ...(activeTool.type !== "selection" ? { multiElement: null } : {}),
    };
    this.setSelection({
      selectedElementIds: activeTool.type === "selection" ? state.selectedElementIds : {},
      selectedGroupIds: activeTool.type === "selection" ? state.selectedGroupIds : {},
      editingGroupId: activeTool.type === "selection" ? state.editingGroupId : null,
      selectedLinearElement: isSelectionLikeTool(activeTool.type) ? state.selectedLinearElement : null,
    });
    this.ui.tool = activeTool.type; this.ui.toolLocked = activeTool.locked; this.ui.lassoFromSelection = activeTool.fromSelection;
    this.ui.textToolHover = null; this.ui.textSizing = null;
    if (activation?.arrowType !== undefined) this.ui.style = { ...this.ui.style, arrowType: activation.arrowType };
    delete this.ui.snapLines;
    if (activeTool.type !== "selection") delete this.ui.multiElementId;
    return { tool: this.ui.tool, locked: this.ui.toolLocked };
  }
  private async cycleBucketColor(context?: { clientId: string }) {
    const requests: Params<"run_action">[] = [];
    const values = { state: this.appState(), actionManager: { executeAction: (action: { name: string }, _source: unknown, data: unknown) => { requests.push({ name: action.name, data }); } } };
    const host = new Proxy(values, { get(target, property, receiver) {
      if (!(property in target)) throw new EngineError("UPSTREAM_HOST_CHANGED", `Bucket color cycle requires ${String(property)}`);
      return Reflect.get(target, property, receiver);
    } });
    new AppBucketFill(host as unknown as ConstructorParameters<typeof AppBucketFill>[0]).cycleBackgroundColor();
    const request = requests[0];
    if (requests.length !== 1 || request?.name !== "changeBucketFillBackgroundColor") throw new EngineError("UPSTREAM_HOST_CHANGED", "Bucket color cycle action changed");
    const result = await this.execute("run_action", request, context, { toggle: false, bucketColorCycle: true });
    // Cancelling an armed click must retain the newly chosen drawing default.
    if (this.gesture?.kind === "bucket") this.gesture.before.document.appState = { ...this.gesture.before.document.appState, currentItemBackgroundColor: this.appState().currentItemBackgroundColor };
    return result;
  }
  private async finishEditingForViewMode() {
    const owner = this.textSession?.owner ?? this.gesture?.owner ?? "local";
    const hadInteraction = !!this.gesture || !!this.textSession;
    this.commitText();
    if (this.gesture?.kind === "erase") this.commitErasure();
    if (this.ui.multiElementId) await this.execute("finalize", {}, { clientId: owner });
    else this.finishGesture();
    // App.terminateActiveInteraction discards uncommitted flowchart previews.
    this.clearFlowchart();
    this.modifiers.reset(); this.laser.end();
    let state: AppState = {
      ...this.appState(), contextMenu: null, openPopup: null, cursorButton: "up", bindMode: "orbit",
      activeEmbeddable: null, activeLockedId: null, selectedElementsAreBeingDragged: false,
      selectionElement: null, resizingElement: null, isResizing: false, isRotating: false,
      isCropping: false, croppingElementId: null, editingFrame: null, selectedLinearElement: null,
      suggestedBinding: null, frameToHighlight: null, elementsToHighlight: null,
      textToolHover: null, snapLines: [], showHyperlinkPopup: false,
    };
    const host = this.selectionHost({
      get state() { return state; },
      setState: (update: Partial<AppState>) => { state = { ...state, ...update }; },
      finishImageCropping: () => { state = { ...state, croppingElementId: null }; },
    });
    new AppSelection(host as unknown as ConstructorParameters<typeof AppSelection>[0]).clear();
    this.setSelection(state); this.ui.hyperlinkOpen = false;
    delete this.ui.marquee; delete this.ui.lassoPath; delete this.ui.snapLines;
    if (hadInteraction) this.checkpointNeeded = true;
  }
  private finishGesture(editDuplicatedText = false, freehandEvent?: FreehandEvent, secondTouch = false) {
    if (!this.gesture) return;
    if (this.gesture.kind === "freehand" && this.freehand) {
      const before = this.gesture.before, freehand = this.freehand, checkpointNeeded = this.checkpointNeeded;
      try {
        this.history.transaction(() => {
          freehand.sync(this.scene(), this.appState());
          if (secondTouch && freehandEvent) freehand.cleanupForTouch(freehandEvent);
          else if (freehandEvent?.type === "pointerup") freehand.release(freehandEvent);
          else if (freehandEvent?.type === "pointercancel") freehand.cancelPointer(freehandEvent);
          else freehand.maybeCleanupAfterMissingPointerUp(freehandEvent ?? null);
          this.install(freehand.scene);
          this.document.appState = { ...this.document.appState, ...freehand.state };
          this.setSelection(freehand.state);
          this.ui.tool = freehand.state.activeTool.type;
          assertElementMetadata(this.document.elements);
          if (before.contentHash !== this.documentHash()) {
            this.document = this.history.capture(this.document, { appState: freehand.state, action: freehand.result?.captureUpdate }).document;
            this.checkpointNeeded = true;
          }
        });
      } catch (error) { this.checkpointNeeded = checkpointNeeded; this.restoreHistory(before); this.refreshDirty(); throw error; }
      finally { freehand.dispose(); this.freehand = null; this.gesture = null; }
      return;
    }
    if (this.gesture.kind === "text") {
      if (!freehandEvent) { this.cancelGesture(); return; }
      const point = viewportCoordsToSceneCoords(freehandEvent, this.appState());
      return this.textPointer({ phase: "up", ...point, pointerType: freehandEvent.pointerType,
        shift: freehandEvent.shiftKey, alt: freehandEvent.altKey, ctrl: freehandEvent.ctrlKey },
        this.gesture.before, this.gesture.owner ?? "local", freehandEvent.type as "pointerdown" | "pointerup" | "pointercancel");
    }
    // A tool switch or competing semantic command abandons the staged preview.
    // Genuine release and missing-release cleanup commit explicitly first.
    if (this.gesture.kind === "erase" && this.eraser) { this.cancelGesture(); this.revision++; return; }
    if (this.gesture.kind === "draw-shape" && this.drawShape) {
      const before = this.gesture.before;
      try {
        this.drawShape.sync({ scene: this.scene(), state: this.appState() });
        const result = this.drawShape.finish();
        this.document.elements = [...(result.elements ?? this.document.elements)];
        this.document.appState = { ...this.document.appState, ...result.appState };
        assertElementMetadata(this.document.elements);
        this.setSelection(this.appState());
        if (before.contentHash !== this.documentHash()) { this.remember(); this.checkpointNeeded = true; }
      } catch (error) { this.restoreHistory(before); this.refreshDirty(); throw error; }
      finally { this.drawShape.cancel(); this.drawShape = null; this.gesture = null; this.changedDrawShape(); this.revision++; }
      return;
    }
    if (this.gesture.kind === "label") {
      try {
        const scene = this.scene(), state = this.appState(), editor = state.selectedLinearElement;
        const element = editor && LinearElementEditor.getElement(editor.elementId, scene.getNonDeletedElementsMap());
        if (element) {
          if (isElbowArrow(element) && !editor.isEditing) scene.mutateElement(element, {});
          const event = { ctrlKey: false, metaKey: false, shiftKey: false, altKey: false } as PointerEvent;
          const result = actionFinalize.perform(scene.getElementsIncludingDeleted(), state, { event, sceneCoords: this.lastPointer ?? this.gesture, hitBoundText: true }, this.arrowText(scene, state).app);
          if (result instanceof Promise) throw new EngineError("UPSTREAM_HOST_CHANGED", "Label finalization must remain synchronous.");
          if (result) {
            if (result.elements) scene.replaceAllElements(result.elements);
            this.document.appState = { ...this.document.appState, ...result.appState };
            this.setLinearEditor(result.appState?.selectedLinearElement ?? null);
          }
          this.install(scene);
        }
      } catch (error) { this.cancelGesture(); this.refreshDirty(); throw error; }
    }
    if (this.gesture.kind === "move" && this.gesture.selectionPointer?.drag.hasOccurred && !this.gesture.selectionPointer.withCmdOrCtrl) {
      const held = this.modifiers.get();
      try { this.dragSelection(this.gesture, { phase: "up", ...(this.lastPointer ?? this.gesture), ctrl: held.ctrlOrCmd, alt: held.alt, shift: held.shift }); }
      catch (error) { this.cancelGesture(); this.refreshDirty(); throw error; }
    }
    const gesture = this.gesture;
    const complete = () => {
      const completeDuplicate = this.completeDraggedSelection(gesture, editDuplicatedText);
      if (gesture.before.contentHash !== this.documentHash()) { this.remember(); this.checkpointNeeded = true; }
      SnapCache.destroy(); this.snappingReady = false;
      this.document.appState = { ...this.document.appState, selectedElementsAreBeingDragged: false, frameToHighlight: null, selectionElement: null };
      delete this.ui.snapLines; delete this.ui.marquee; delete this.ui.lassoPath;
      const result = completeDuplicate?.();
      this.gesture = null;
      return result;
    };
    if (!gesture.selectionPointer?.hit.hasBeenDuplicated) return complete();
    const checkpointNeeded = this.checkpointNeeded;
    try { return this.history.transaction(complete); }
    catch (error) {
      this.textSession = null; this.checkpointNeeded = checkpointNeeded;
      this.cancelGesture(); this.revision++; this.refreshDirty();
      throw error;
    }
  }
  private cancelGesture() {
    if (!this.gesture) return false;
    const before = this.gesture.before;
    const viewport = { zoom: this.ui.zoom, scrollX: this.ui.scrollX, scrollY: this.ui.scrollY };
    this.freehand?.dispose(); this.freehand = null;
    this.textToolGesture?.cancel(); this.textToolGesture = null;
    this.clearEraser();
    if (this.drawShape) { this.drawShape.cancel(); this.drawShape = null; this.changedDrawShape(); }
    this.gesture = null; this.restoreHistory(before);
    if (this.contactOwner) Object.assign(this.ui, viewport);
    this.ui.textSizing = null; this.ui.textToolHover = null;
    SnapCache.destroy(); this.snappingReady = false;
    delete this.ui.snapLines; delete this.ui.marquee; delete this.ui.lassoPath;
    return true;
  }
  private changedDrawShape() {
    this.ui.drawShapeActive = !!this.drawShape?.pending;
    this.ui.drawShapeVersion = (this.ui.drawShapeVersion ?? 0) + 1;
    this.rendered = null;
  }
  private eraserContext() {
    const scene = this.scene(), state = this.appState(), map = scene.getNonDeletedElementsMap();
    const visibleElements = scene.getNonDeletedElements().filter(element => isElementInViewport(element, state.width, state.height, state, map));
    return { scene, state, visibleElements };
  }
  private clearEraser() {
    this.eraser?.cancel(); this.eraser = null;
    this.ui.eraserActive = false; this.ui.eraserOutlines = []; this.ui.erasurePendingIds = [];
  }
  private commitErasure(clickHitIds: readonly string[] = []) {
    if (!this.eraser) return;
    const ids = new Set([...this.eraser.pendingIds, ...clickHitIds]);
    const scene = new Scene(clone(this.document.elements), { skipValidation: true });
    const deleted = new Set(eraseElements(scene, ids));
    assertElementMetadata(scene.getElementsIncludingDeleted());
    this.install(scene); this.clearEraser();
    this.ui.selectedIds = this.ui.selectedIds.filter(id => !deleted.has(id));
  }
  private updateFrames(gesture: Gesture, x: number, y: number) {
    const scene = this.scene(), map = scene.getNonDeletedElementsMap();
    let elements = [...scene.getElementsIncludingDeleted()];
    const state = this.appState();
    const selected = elements.filter(el => gesture.ids.includes(el.id) && !el.isDeleted);
    for (const frame of selected.filter(isFrameLikeElement)) {
      if (gesture.kind === "create" || gesture.kind === "resize") {
        const children = gesture.kind === "create" ? getElementsInNewFrame(elements, frame, map) : getElementsInResizingFrame(elements, frame, state, map);
        elements = replaceAllElementsInFrame(elements, children, frame);
      }
    }
    if (gesture.kind === "create") {
      const frame = elements.filter(isNonDeletedElement).filter(isFrameLikeElement).reverse().find(el => !gesture.ids.includes(el.id) && isCursorInFrame({ x, y }, el, map));
      const dragging: AppState = { ...state, selectedElementsAreBeingDragged: true, frameToHighlight: frame ?? null };
      if (frame && isFrameLikeElement(frame)) elements = addElementsToFrame(elements, selected.filter(el => isElementInFrame(el, map, dragging, { targetFrame: frame })), frame);
      elements = updateFrameMembershipOfSelectedElements(elements, dragging, this.actionSession.forScene(scene, dragging));
    }
    this.document.elements = elements;
    syncInvalidIndices(elements);
  }
  private textPointer(p: Params<"ui.pointer">, before: SavedState, owner: string, terminalType: "pointerdown" | "pointerup" | "pointercancel" = "pointerup") {
    if (p.phase === "down") {
      this.textToolGesture = new NativeTextTool(this.document.elements, this.appState(), p, this.editorInterface());
      this.gesture = { before, x: p.x, y: p.y, ids: [], kind: "text", owner };
    }
    const controller = this.textToolGesture;
    if (!controller) return {};
    try {
      controller.syncView(this.appState());
      if (p.phase === "down") controller.down(p);
      else if (p.phase === "move") controller.move(p);
      else controller.up(p, terminalType);
      assertElementMetadata(controller.scene.getElementsIncludingDeleted());
      this.install(controller.scene); this.document.appState = { ...this.document.appState, ...controller.state, fontTopPicks: this.document.appState.fontTopPicks };
      this.ui.tool = controller.state.activeTool.type; this.ui.toolLocked = controller.state.activeTool.locked;
      this.ui.textToolHover = controller.state.textToolHover; this.ui.snapLines = [...controller.state.snapLines];
      const draft = controller.state.newElement;
      this.ui.textSizing = draft?.type === "text" ? { id: draft.id, x: draft.x, y: draft.y, width: draft.width, height: draft.height } : null;
      if (controller.edit) {
        const { elementId, options } = controller.edit;
        this.gesture = null; this.textToolGesture = null; this.ui.textSizing = null;
        this.document.appState = { ...this.document.appState, newElement: null };
        this.startTextSession(elementId, before, owner);
        if (p.clickCount === 2) this.ui.textSelection = [0, this.ui.textCaret!];
        const selection = p.clickCount === 2 ? { kind: "all" as const } : options.initialSelection ? { kind: "range" as const, ...options.initialSelection } : options.initialCaretSceneCoords ? { kind: "point" as const, ...options.initialCaretSceneCoords } : { kind: "all" as const };
        return this.textSessionResult(selection, this.revision + 1);
      }
      if (p.phase === "up") { this.cancelGesture(); return {}; }
      return { textGesture: true };
    } catch (error) { if (p.phase === "down") this.cancelGesture(); throw error; }
  }
  private textGeometry(text: ExcalidrawTextElement, elements = this.document.elements) {
    const map = new Map(elements.map(el => [el.id, el])), container = getContainerElement(text, map);
    const { x, y } = container && isBoundToContainer(text) ? computeBoundTextPosition(container, text, map) : text;
    return {
      x, y, width: text.width, height: text.height, angle: getTextElementAngle(text, container),
      center: { x: x + text.width / 2, y: y + text.height / 2 }, autoResize: text.autoResize,
      inputWidth: text.width + (container ? 0.5 : 0), wrapWidth: container ? getBoundTextMaxWidth(container, text) : text.autoResize ? null : text.width,
    };
  }
  private textContent(id: string) {
    const el = this.require(id);
    if (el.type !== "text") throw new EngineError("INVALID_PARAMS", "Text editing requires a text element.");
    return el.originalText;
  }
  private startTextSession(id: string, before: SavedState, owner: string) {
    this.textSession = { id: randomUUID(), elementId: id, before, owner, beforeHash: before.contentHash };
    this.ui.editingTextId = id; this.ui.textSessionId = this.textSession.id; this.ui.textSessionRevision = this.revision + 1; this.ui.textCaret = this.textContent(id).length;
    const text = this.require(id);
    this.ui.selectedIds = [text.type === "text" && text.containerId ? text.containerId : id];
    if (this.ui.tool !== "text" || !this.ui.toolLocked) this.ui.tool = this.appState().preferredSelectionTool.type;
  }
  private textSessionResult(initialSelection?: { kind: "all" } | { kind: "point"; x: number; y: number } | { kind: "range"; start: number; end: number }, revision = this.revision) {
    const session = this.textSession;
    if (!session) throw new EngineError("NO_TEXT_SESSION", "There is no active text edit.");
    return { sessionId: session.id, elementId: session.elementId, text: this.textContent(session.elementId), revision, ...(initialSelection ? { initialSelection } : {}) };
  }
  private async formatText(actions: TextFormattingAction[]) {
    const session = this.textSession;
    if (!session) throw new EngineError("NO_TEXT_SESSION", "There is no active text edit.");
    if (!actions.length) return { applied: false, style: this.ui.style, ids: [], revision: this.revision };
    const before = this.capture();
    let applied = false, captureUpdate: CaptureUpdateActionType = "EVENTUALLY";
    try {
      for (const action of actions) {
        const text = this.require(session.elementId);
        if (text.type !== "text") throw new EngineError("INVALID_INTERACTION", "The active text changed type.");
        const result = await performAction(action.name, action.name === "autoResize" ? text : action.data, { elements: this.document.elements, appState: textFormattingState(this.appState(), text), files: this.document.files, sideUi: this.sideUi }, this.actionSession);
        if (!result.applied) continue;
        applied = true;
        this.document = { ...this.document, elements: result.elements, appState: result.appState, files: result.files };
        this.syncStyle(result.appState);
        if (result.captureUpdate === "IMMEDIATELY" || captureUpdate === "EVENTUALLY") captureUpdate = result.captureUpdate;
      }
      if (!applied) return { applied: false, style: this.ui.style, ids: [], revision: this.revision };
      assertElementMetadata(this.document.elements);
      const text = this.require(session.elementId);
      if (text.type !== "text") throw new EngineError("INVALID_INTERACTION", "The active text changed type.");
      const captured = this.history.capture(this.document, { action: captureUpdate, appState: textFormattingState(this.appState(), text) });
      this.document = captured.document;
      if (captured.recorded) {
        const checkpoint = this.capture();
        clearTextUi(checkpoint.ui);
        checkpoint.document.appState = { ...checkpoint.document.appState, editingTextElement: null };
        this.textSession = { ...session, before: checkpoint, beforeHash: checkpoint.contentHash };
      }
      this.revision++; this.checkpointNeeded = true; this.refreshDirty();
      return { applied: true, style: this.ui.style, ids: [session.elementId], revision: this.revision };
    } catch (error) { this.restore(before); this.textSession = session; throw error; }
  }
  private commitText() {
    if (!this.textSession) return;
    const session = this.textSession, before = this.capture();
    try {
      const text = this.document.elements.find(el => el.id === session.elementId && !el.isDeleted);
      if (text?.type === "text" && !text.originalText.trim()) this.apply("delete_elements", { ids: [text.id] });
      assertElementMetadata(this.document.elements);
      this.textSession = null;
      clearTextUi(this.ui);
      this.document.appState = { ...this.document.appState, editingTextElement: null };
      if (session.before.contentHash !== this.documentHash()) { this.remember(); this.checkpointNeeded = true; }
    } catch (error) { this.restore(before); this.textSession = session; throw error; }
  }
  private flowchartHost() {
    const store = this;
    const host: Pick<ConstructorParameters<typeof AppFlowchart>[0], "scene" | "state" | "triggerRender" | "revealIfHidden" | "setState" | "insertNewElements" | "syncActionResult"> = {
      get scene() { return store.flowchartSession?.scene ?? store.scene(); },
      get state() { return store.appState(); },
      triggerRender: () => { store.rendered = null; },
      revealIfHidden: elements => {
        const state = store.appState(), scene = store.flowchartSession?.scene ?? store.scene();
        if (!elements.length || isElementCompletelyInViewport(elements, state.width, state.height, state, scene.getNonDeletedElementsMap(), {})) return;
        const result = zoomToFitBounds({ bounds: getCommonBounds(elements), appState: state, fit: "scale-down", canvasOffsets: {} });
        store.ui.zoom = result.appState.zoom.value; store.ui.scrollX = result.appState.scrollX; store.ui.scrollY = result.appState.scrollY;
      },
      setState: update => {
        const props: AppProps = { UIOptions: DEFAULT_UI_OPTIONS, imageOptions: DEFAULT_IMAGE_OPTIONS, detectScroll: false, handleKeyboardGlobally: true, isCollaborating: false, aiEnabled: false };
        const state = store.appState(), next: Partial<AppState> | null = typeof update === "function" ? update(state, props) : update;
        if (!next) return;
        store.document.appState = { ...store.document.appState, ...next };
        if (next.selectedElementIds) store.ui.selectedIds = Object.keys(next.selectedElementIds).filter(id => next.selectedElementIds![id]);
      },
      insertNewElements: elements => {
        const scene = store.flowchartSession?.scene;
        if (!scene) throw new EngineError("INVALID_INTERACTION", "Flowchart creation has no document transaction.");
        // App inserts same-frame chunks immediately before that frame.
        const chunks: ExcalidrawElement[][] = [];
        for (const element of elements) {
          const last = chunks.at(-1);
          if (last?.[0]?.frameId === element.frameId) last.push(element); else chunks.push([element]);
        }
        for (const chunk of chunks) scene.insertElementsAtIndex(chunk, chunk[0]!.frameId ? getFrameChildrenInsertionIndex(scene.getElementsIncludingDeleted(), chunk[0]!.frameId) : null);
        store.install(scene);
      },
      syncActionResult: () => {
        const session = store.flowchartSession;
        if (session && session.before.contentHash !== store.documentHash()) { store.remember(); store.checkpointNeeded = true; }
      },
    };
    return host as ConstructorParameters<typeof AppFlowchart>[0];
  }
  private clearFlowchart() {
    const active = this.flowchart.isCreatingChart;
    this.flowchart.clear(); this.flowchartSession = null;
    this.ui.flowchartActive = false; this.ui.flowchartPendingIds = []; this.rendered = null;
    return active;
  }
  private flowchartKey(p: Params<"ui.key">, owner: string) {
    const aliases: Record<string, string> = { left: "ArrowLeft", right: "ArrowRight", up: "ArrowUp", down: "ArrowDown", arrowleft: "ArrowLeft", arrowright: "ArrowRight", arrowup: "ArrowUp", arrowdown: "ArrowDown", escape: "Escape" };
    const key = aliases[p.key.toLowerCase()] ?? p.key;
    const arrow = key.startsWith("Arrow");
    if (!this.flowchart.isCreatingChart && !(p.phase === "up" && !p.alt) && !(arrow && (p.ctrl && !p.shift || p.alt))) return false;
    if (this.flowchartSession && this.flowchartSession.owner !== owner) throw new EngineError("BUSY", "Another connected client is previewing flowchart nodes.");
    if (p.phase !== "up" && p.ctrl && !p.shift && arrow && !this.flowchartSession) {
      const selected = this.selected(undefined, false);
      if (selected.length === 1 && selected[0] && isFlowchartNodeElement(selected[0])) {
        this.flowchartSession = { before: this.capture(), scene: new Scene(clone(this.document.elements), { skipValidation: true }), owner };
      }
    }
    const before = this.flowchartSession?.before;
    try {
      if (this.flowchartSession && p.phase !== "up" && arrow && p.ctrl && !p.shift) {
        const scene = this.flowchartSession.scene;
        for (const element of this.flowchart.pendingNodes ?? []) BoundElement.unbindAffected(scene.getNonDeletedElementsMap(), element, (affected, updates) => { scene.mutateElement(affected, updates); });
      }
      const event = { type: p.phase === "up" ? "keyup" : "keydown", key, ctrlKey: !!p.ctrl, metaKey: false, shiftKey: !!p.shift, altKey: !!p.alt, preventDefault: () => {} } as KeyboardEvent;
      if (!this.flowchart.handleKeyEvent(event)) return false;
      assertElementMetadata(this.document.elements);
    } catch (error) {
      if (before) { this.clearFlowchart(); this.restoreHistory(before); this.revision++; this.refreshDirty(); }
      throw error;
    }
    this.ui.flowchartActive = this.flowchart.isCreatingChart;
    this.ui.flowchartPendingIds = this.flowchart.pendingNodes?.map(el => el.id) ?? [];
    if (!this.flowchart.isCreatingChart) this.flowchartSession = null;
    this.rendered = null; this.revision++; this.refreshDirty();
    return true;
  }
  private moveLinearPointer(p: Params<"ui.pointer">, x: number, y: number) {
    const scene = this.scene(), state = this.appState(), editor = state.selectedLinearElement;
    if (!editor) throw new EngineError("INVALID_INTERACTION", "The active line has no point editor.");
    this.actionSession.values.getEffectiveGridSize = () => state.gridModeEnabled ? state.gridSize : null;
    const event = { ctrlKey: !!p.ctrl, metaKey: false, shiftKey: !!p.shift, altKey: !!p.alt } as PointerEvent;
    const result = LinearElementEditor.handlePointerMove(event, this.actionSession.forScene(scene, state), x, y, editor);
    if (result) { this.document.appState = { ...this.document.appState, suggestedBinding: result.suggestedBinding }; this.setLinearEditor(result.selectedLinearElement); }
    this.install(scene);
  }
  private multiPointer(p: Params<"ui.pointer">, x: number, y: number): { finalizeLinear?: true | Parameters<typeof actionFinalize.perform>[2] } {
    const scene = this.scene(), element = scene.getNonDeletedElementsMap().get(this.ui.multiElementId!), editor = this.appState().selectedLinearElement;
    if (!element || !isLinearElement(element) || !editor) throw new EngineError("INVALID_INTERACTION", "The active multi-point line no longer exists.");
    const points = element.points, last = points.at(-1)!, committed = editor.lastCommittedPoint;
    const distance = committed ? Math.hypot(x - element.x - committed[0], y - element.y - committed[1]) : Infinity;
    // The commit zone and trailing-point transitions follow App's multiElement flow.
    if (last === committed) {
      if (distance >= LINE_CONFIRM_THRESHOLD) {
        scene.mutateElement(element, { points: [...points, pointFrom<LocalPoint>(x - element.x, y - element.y)] }, { informMutation: false, isDragging: false });
        this.setLinearEditor({ ...editor, selectedPointsIndices: [points.length], initialState: { ...editor.initialState, lastClickedPoint: points.length } });
      }
    } else if (points.length > 2 && distance < LINE_CONFIRM_THRESHOLD) {
      scene.mutateElement(element, { points: points.slice(0, -1) }, { informMutation: false, isDragging: false });
      const index = element.points.length - 1;
      this.setLinearEditor({ ...editor, selectedPointsIndices: [index], lastCommittedPoint: element.points[index], initialState: { ...editor.initialState, lastClickedPoint: index } });
    }
    this.install(scene);
    if (element.points.at(-1) !== this.appState().selectedLinearElement?.lastCommittedPoint) this.moveLinearPointer(p, x, y);
    const current = this.require(element.id);
    if (!isLinearElement(current)) throw new EngineError("INVALID_INTERACTION", "The active line changed type.");
    const nextEditor = this.appState().selectedLinearElement!;
    if (p.phase === "down" && isElbowArrow(current)) {
      return { finalizeLinear: {
        event: { ctrlKey: !!p.ctrl, metaKey: false, shiftKey: !!p.shift, altKey: !!p.alt } as PointerEvent,
        sceneCoords: { x: p.x, y: p.y },
      } };
    }
    if (p.phase === "down" && (p.clickCount === 2 || current.points.length > 1 && distance < LINE_CONFIRM_THRESHOLD || current.type === "line" && isPathALoop(current.points, this.appState().zoom.value))) {
      if (current.type === "line" && isPathALoop(current.points, this.appState().zoom.value)) this.setLinearEditor({ ...nextEditor, lastCommittedPoint: current.points.at(-1)! });
      return { finalizeLinear: true };
    }
    if (p.phase === "up") this.setLinearEditor({ ...nextEditor, lastCommittedPoint: current.points.at(-1)! });
    return {};
  }
  private async pointer(p: Params<"ui.pointer">, beforeState?: SavedState, owner = "local", freehandScene?: () => Scene, sourcePointer?: FreehandEvent) {
    this.lastPointer = { x: p.x, y: p.y };
    const state = this.appState();
    if (p.phase === "move") {
      const point = sceneCoordsToViewportCoords({ sceneX: p.x, sceneY: p.y }, state);
      this.moveCursorHint(point);
      this.hoverPointer = { clientX: point.x, clientY: point.y, pointerType: sourcePointer?.pointerType ?? "mouse" };
    }
    this.modifiers.sync({ altKey: !!p.alt, shiftKey: !!p.shift, ctrlKey: !!p.ctrl, metaKey: !!p.ctrl });
    const bindingEnabled = state.bindingPreference === "enabled";
    this.document.appState = { ...this.document.appState, isBindingEnabled: p.ctrl ? !bindingEnabled : bindingEnabled };
    if (this.ui.elementLink) {
      if (p.phase === "down") {
        const hit = this.hit(p.x, p.y, true), target = hit?.type === "text" && hit.containerId ? this.require(hit.containerId) : hit;
        if (target) this.selectLinkTarget(p.shift ? [...new Set([...this.ui.selectedIds, target.id])] : [target.id]);
      }
      return {};
    }
    if (this.ui.tool === "laser") {
      if (p.phase === "down") this.laser.start(p.x, p.y);
      else if (p.phase === "move") this.laser.add(p.x, p.y);
      else this.laser.end();
      const frame = this.laser.frame(this.ui.zoom); this.ui.laserActive = frame.active; this.ui.laserOutlines = frame.outlines;
      return {};
    }
    if (this.document.appState.viewModeEnabled) return {};
    if (p.button && p.button !== 0) return {};
    if (this.gesture?.kind === "freehand" && this.freehand && sourcePointer) {
      if (p.phase === "move") {
        this.freehand.sync(freehandScene?.() ?? this.scene(), this.appState());
        this.freehand.move(sourcePointer);
        this.document.appState = { ...this.document.appState, ...this.freehand.state };
      } else this.finishGesture(false, sourcePointer);
      return {};
    }
    if (p.phase === "cancel") {
      if (this.gesture?.kind === "bucket") this.cancelGesture();
      else return this.finishGesture(false, sourcePointer) ?? {};
      return {};
    }
    if (this.ui.tool === "eraser") {
      if (p.phase === "down") {
        this.commitText();
        this.gesture = { before: beforeState ?? this.capture(), x: p.x, y: p.y, ids: [], kind: "erase", owner };
        this.eraser = new NativeEraser(this.eraserContext()); this.eraser.start(p.x, p.y);
      } else if (this.gesture?.kind === "erase" && this.eraser) {
        this.eraser.sync(this.eraserContext());
        if (p.phase === "move") this.ui.erasurePendingIds = [...this.eraser.move(p.x, p.y, !!p.alt)];
        else {
          const click = p.x === this.gesture.x && p.y === this.gesture.y;
          this.commitErasure(click ? this.hitTest().getElementsAtPosition(p.x, p.y).map(element => element.id) : []);
          this.finishGesture(); return {};
        }
      }
      const frame = this.eraser?.frame();
      this.ui.eraserActive = frame?.active ?? false; this.ui.eraserOutlines = frame?.outlines ?? [];
      return {};
    }
    if (this.gesture?.kind === "draw-shape" && this.drawShape && p.phase !== "down") {
      this.drawShape.sync({ scene: this.scene(), state: this.appState() });
      if (p.phase === "move") { this.drawShape.move(p.x, p.y); this.changedDrawShape(); }
      else this.finishGesture();
      return {};
    }
    if (this.textToolGesture && p.phase !== "down") return this.textPointer(p, this.gesture!.before, owner);
    if (!this.gesture && p.phase === "move" && this.ui.tool === "text") {
      this.ui.textToolHover = resolveTextHover(this.document.elements, this.appState(), this.editorInterface(), { point: p });
      this.document.appState = { ...this.document.appState, textToolHover: this.ui.textToolHover };
      return {};
    }
    const snap = (v: number) => this.ui.gridSize && !p.ctrl ? Math.round(v / this.ui.gridSize) * this.ui.gridSize : v;
    const selecting = this.ui.tool === "selection" || this.ui.tool === "lasso";
    const x = selecting ? p.x : snap(p.x), y = selecting ? p.y : snap(p.y);
    if (!this.gesture && !this.textSession && selecting && p.phase === "move" && state.selectedLinearElement) {
      const editor = state.selectedLinearElement, scene = this.scene(), map = scene.getNonDeletedElementsMap();
      const element = LinearElementEditor.getElement(editor.elementId, map);
      if (element && !element.locked && isLinearElement(element)) {
        const hoverPointIndex = LinearElementEditor.getPointIndexUnderCursor(element, map, state.zoom, x, y);
        const midpoint = LinearElementEditor.isPointHandle(element, hoverPointIndex) ? null : LinearElementEditor.getSegmentMidpointHitCoords(editor, { x, y }, state, map);
        if (editor.hoverPointIndex !== hoverPointIndex || !LinearElementEditor.arePointsEqual(editor.segmentMidPointHoveredCoords, midpoint)) {
          this.document.appState = { ...this.document.appState, selectedLinearElement: { ...editor, hoverPointIndex, segmentMidPointHoveredCoords: midpoint } };
          this.revision++;
          if (this.rendered?.revision === this.revision - 1) this.rendered.revision = this.revision;
        } else if (this.document.appState.selectedLinearElement !== editor) this.document.appState = { ...this.document.appState, selectedLinearElement: editor };
        return {};
      }
    }
    if (this.ui.multiElementId) return this.multiPointer(p, x, y);
    if (p.phase === "down") {
      const submittingText = this.ui.tool === "text" && !!this.textSession;
      this.commitText(); SnapCache.destroy(); this.snappingReady = false;
      if (submittingText) return {};
      const before = beforeState ?? this.capture();
      if (this.ui.tool === "freedraw" && sourcePointer) {
        const freehand = new NativeFreehand(this.scene(), this.appState(), this.editorInterface(), {
          remove: event => { if (event.pointerId !== undefined) this.touch?.lifecycle.remove(event as ContactEvent); },
          endPan: () => this.touch?.pan.end(),
        });
        const element = freehand.start(sourcePointer);
        this.freehand = freehand;
        this.install(freehand.scene);
        this.document.appState = { ...this.document.appState, ...freehand.state };
        this.setSelection(freehand.state);
        this.gesture = { before, x: p.x, y: p.y, ids: [element.id], draftId: element.id, kind: "freehand", owner };
        return {};
      }
      const doubleClick = p.pointerType !== "touch" && p.clickCount === 2 && !p.alt && (this.ui.tool === this.appState().preferredSelectionTool.type || this.ui.tool === "autoshape");
      if (doubleClick) {
        const state = this.appState();
        const frame = this.document.elements.findLast(element => {
          const bounds = layoutFrameLabel(element, state)?.bounds;
          return bounds && bounds.width > 0 && bounds.height > 0 && p.x >= bounds.x && p.x <= bounds.x + bounds.width && p.y >= bounds.y && p.y <= bounds.y + bounds.height;
        });
        if (frame && isFrameLikeElement(frame)) return { editFrameId: frame.id, name: frame.name ?? "" };
        const selected = this.ui.selectedIds.length === 1 ? this.require(this.ui.selectedIds[0]!) : null;
        const editor = state.selectedLinearElement;
        if (selected && !selected.locked && isElbowArrow(selected) && editor) {
          const scene = this.scene(), map = scene.getNonDeletedElementsMap();
          const hitCoords = LinearElementEditor.getSegmentMidpointHitCoords(editor, { x, y }, state, map);
          const index = hitCoords ? LinearElementEditor.getSegmentMidPointIndex(editor, state, hitCoords, map) : -1;
          if (index > 0) {
            LinearElementEditor.deleteFixedSegment(selected, scene, index);
            const nextCoords = LinearElementEditor.getSegmentMidpointHitCoords({ ...editor, segmentMidPointHoveredCoords: null }, { x, y }, state, map);
            const nextIndex = nextCoords ? LinearElementEditor.getSegmentMidPointIndex(editor, state, nextCoords, map) : null;
            this.setLinearEditor({ ...editor, initialState: { ...editor.initialState, segmentMidpoint: { index: nextIndex, value: hitCoords, added: false } }, segmentMidPointHoveredCoords: nextCoords });
            this.install(scene);
            if (before.contentHash !== this.documentHash()) { this.remember(); this.checkpointNeeded = true; }
            return {};
          }
        }
      }
      let hit = doubleClick ? this.hitTest().getTextElementAtPosition(x, y) ?? this.hit(x, y) : this.hit(x, y);
      if (selecting) {
        const query = this.hitTest(), allHitElements = query.getElementsAtPosition(x, y, { includeLockedElements: true });
        const top = query.getElementAtPosition(x, y, { allHitElements });
        if (top?.locked && !allHitElements.some(element => !element.locked && this.ui.selectedIds.includes(element.id))) hit = null;
      }
      const selectionHit = hit?.type === "text" && hit.containerId ? this.require(hit.containerId) : hit;
      const cycleTarget = selecting ? this.cycleTarget(p) : null;
      if (doubleClick && this.ui.tool === this.appState().preferredSelectionTool.type && selectionHit) {
        const state = this.appState(), group = getSelectedGroupIdForElement(selectionHit, state.selectedGroupIds);
        if (group) {
          this.setSelection(selectGroupsForSelectedElements({ editingGroupId: group, selectedElementIds: { [selectionHit.id]: true } }, this.document.elements.filter(isNonDeletedElement), state, null));
          return { editingGroupId: group };
        }
      }
      if (doubleClick && hit && (hit.type === "embeddable" || hit.type === "iframe")) {
        if (!await this.getEmbedElement(hit.id)) return {handled:true};
        await this.activateEmbed(hit.id);
        return { activated: true, embedId: hit.id, embedActivationDelay: 0 };
      }
      if (doubleClick && hit && isLinearElement(hit) && isNonDeletedElement(hit) && !isElbowArrow(hit)) {
        this.ui.selectedIds = [hit.id]; this.setLinearEditor(new LinearElementEditor(hit, new Map(this.document.elements.map(el => [el.id, el])), true));
        return { linearEditing: true };
      }
      if (doubleClick && hit?.type === "image") { this.document.appState = { ...this.document.appState, croppingElementId: hit.id }; this.ui.selectedIds = [hit.id]; return {}; }
      if (this.ui.tool === "text") return this.textPointer(p, before, owner);
      if (doubleClick && (!hit || !isLinearElement(hit))) {
        const target = this.textAt(x, y);
        let textId = target?.type === "text" ? target.id : target?.boundElements?.find(item => item.type === "text")?.id;
        if (!textId) {
          const result = this.apply("add_text", { text: "", x, y, containerId: target?.type !== "text" ? target?.id : undefined }) as { ids: string[] };
          textId = result.ids[0]!;
        }
        this.startTextSession(textId, before, owner);
        this.ui.textSelection = [0, this.ui.textCaret!];
        return this.textSessionResult({ kind: "all" }, this.revision + 1);
      }
      if (this.ui.tool === "autoshape") {
        this.gesture = { before, x: p.x, y: p.y, ids: [], kind: "draw-shape", owner };
        this.drawShape = new NativeDrawShape({ scene: this.scene(), state: this.appState() });
        this.drawShape.start(p.x, p.y); this.changedDrawShape();
        return {};
      }
      if (this.ui.tool === "bucketfill") { this.gesture = { before, x, y, ids: [], kind: "bucket" }; return {}; }
      if (selecting) {
        const selected = this.document.elements.filter(isNonDeletedElement).filter(el => this.ui.selectedIds.includes(el.id));
        const handle = selected.every(el => el.locked) ? null : this.selectionTool().getTransformHandleAt(selected, p.x, p.y, p.pointerType ?? "mouse");
        if (handle) {
          const kind = handle.transformHandleType;
          this.gesture = { before, x, y, ids: [...this.ui.selectedIds], kind: kind === "rotation" ? "rotate" : this.ui.selectedIds.length === 1 && this.document.appState.croppingElementId === this.ui.selectedIds[0] ? "crop" : "resize", handle: kind, resizeOffset: getResizeOffsetXY(kind, selected, new Map(this.document.elements.map(el => [el.id, el])), p.x, p.y), pointerOrigin: { x: p.x, y: p.y }, cycleTargetId: kind !== "rotation" ? cycleTarget?.id : undefined }; return {};
        }
        if (this.ui.selectedIds.length === 1) {
          const el = this.require(this.ui.selectedIds[0]!);
          if (isLinearElement(el) && isNonDeletedElement(el) && !el.locked) {
            const scene = this.scene(), map = scene.getNonDeletedElementsMap(), state = this.appState(), editor = state.selectedLinearElement;
            const pointIndex = LinearElementEditor.getPointIndexUnderCursor(el, map, state.zoom, x, y);
            const midpoint = editor ? LinearElementEditor.getSegmentMidpointHitCoords(editor, { x, y }, state, map) : null;
            const source = isArrowElement(el) && getBoundTextElement(el, map) ? this.arrowText(scene, state) : null;
            if (editor && (LinearElementEditor.isPointHandle(el, pointIndex) || midpoint || source?.controller.isBoundTextGrabbable(el, x, y) || p.alt && editor.isEditing && !isElbowArrow(el))) {
              const event = { ctrlKey: !!p.ctrl, metaKey: false, shiftKey: !!p.shift, altKey: !!p.alt } as unknown as Parameters<typeof LinearElementEditor.handlePointerDown>[0];
              const app = source?.app ?? this.actionSession.forScene(scene, state);
              this.actionSession.values.getEffectiveGridSize = () => state.gridModeEnabled ? state.gridSize : null;
              const capture = { scheduleCapture: () => { this.checkpointNeeded = true; } } as unknown as Parameters<typeof LinearElementEditor.handlePointerDown>[2];
              const result = LinearElementEditor.handlePointerDown(event, app, capture, { x, y }, editor, scene);
              this.setLinearEditor(result.linearElementEditor); this.install(scene);
              this.gesture = { before, x, y, ids: [el.id], kind: result.hitBoundText ? "label" : midpoint ? "midpoint" : "vertex", pointIndex: result.didAddPoint ? el.points.length - 1 : pointIndex,
                ...(result.hitBoundText ? { labelPointer: { origin: { x: p.x, y: p.y }, hit: { arrowLabel: true }, drag: { hasOccurred: false } } } : {}) };
              return {};
            }
          }
        }
        const state = this.appState();
        if (p.pointerType === "touch") this.document.appState = { ...this.document.appState, previousSelectedElementIds: state.selectedElementIds };
        const selection = new AppSelection(this.selectionHost({ state }) as unknown as ConstructorParameters<typeof AppSelection>[0]);
        const commonBoxHit = selection.isHittingCommonBoundingBoxOfSelectedElements({ x, y }, selected);
        const forceLasso = !!p.ctrl && !!p.alt;
        const shouldStartLasso = forceLasso && !!selectionHit || this.ui.tool === "lasso" && (forceLasso || !commonBoxHit && !selection.isASelectedElement(selectionHit ?? null));
        if (shouldStartLasso) {
          this.gesture = { before, x, y, ids: [], kind: "lasso", selectionBox: this.createSelectionBox(x, y, !!p.ctrl) };
          this.startLasso(this.gesture, !!p.shift, forceLasso && !!selectionHit || !!this.ui.lassoFromSelection);
          return {};
        }
        const hitElement = selectionHit && isNonDeletedElement(selectionHit) ? selectionHit : null;
        if (hitElement || commonBoxHit) {
          const elements = this.document.elements.filter(isNonDeletedElement);
          const outsideGroup = !!state.editingGroupId && !!hitElement && !hitElement.groupIds.includes(state.editingGroupId);
          const selectionState = outsideGroup ? { ...state, editingGroupId: null, selectedElementIds: {}, selectedGroupIds: {} } : state;
          if (!cycleTarget && hitElement && (!commonBoxHit || p.ctrl)) {
            if (p.ctrl) this.setSelection(getSelectionStateForElements([hitElement], elements, selectionState, true));
            else if (p.shift) this.setSelection(selectionState.selectedElementIds[hitElement.id] ? getSelectionStateRemovingElements([hitElement], elements, selectionState) : getSelectionStateAddingElements([hitElement], elements, selectionState));
            else if (!selectionState.selectedElementIds[hitElement.id]) this.setSelection(getSelectionStateForElements([hitElement], elements, selectionState));
          }
          const moving = this.movingElements();
          this.gesture = { before, x, y, ids: [...new Set(moving.map(el => el.id))], kind: "move", cycleTargetId: cycleTarget?.id, pointerOrigin: { x: p.x, y: p.y },
            selectionPointer: {
              originalElements: new Map(before.document.elements.filter(isNonDeletedElement).map(el => [el.id, el])),
              withCmdOrCtrl: !!p.ctrl,
              hit: { element: hitElement, allHitElements: this.hits(p.x, p.y), wasAddedToSelection: !!hitElement && !state.selectedElementIds[hitElement.id] && this.ui.selectedIds.includes(hitElement.id) && !cycleTarget, cycleTarget, hasBeenDuplicated: false, advancedListMarkers: [], editedTextId: null, hasHitCommonBoundingBoxOfSelectedElements: commonBoxHit, arrowLabel: false },
              drag: { hasOccurred: false, offset: null, origin: { x, y }, lastOffset: { x: 0, y: 0 }, blockDragging: false },
            },
          };
        } else {
          const state = this.appState();
          if (!p.shift && !state.selectedLinearElement?.isEditing) {
            if (p.pointerType === "touch") this.clearTouchSelection();
            else this.setSelection(getSelectionStateForElements([], this.document.elements.filter(isNonDeletedElement), state));
          }
          this.ui.marquee = [x, y, x, y];
          this.gesture = { before, x, y, ids: [], kind: "marquee", selectionBox: this.createSelectionBox(x, y, !!p.ctrl) };
        }
        return {};
      }
      if (["hand", "laser"].includes(this.ui.tool)) return {};
      if (this.ui.tool === "image") throw new EngineError("NEEDS_FILE", "Use add_image with an image path or paste_image with image bytes.");
      const type = this.ui.tool;
      const ids = this.create([{ type, x, y, width: 1, height: 1, ...(type === "arrow" ? { endArrowhead: this.ui.style.endArrowhead ?? "arrow" } : {}), ...(type === "frame" ? { children: [] } : {}), ...(["arrow", "line"].includes(type) ? { points: [[0, 0], [0, 0]] } : {}) }]);
      this.gesture = { before, x, y, ids, draftId: ids[0], kind: "create", points: [[0, 0]], pointerOrigin: { x: p.x, y: p.y } };
      const element = this.require(ids[0]!);
      if (!isLinearElement(element) && element.type !== "freedraw") {
        // Skeleton conversion finalizes dimensions; unpublished pointer drafts start at zero.
        Object.assign(element, { x, y, width: 0, height: 0, ...(element.type === "stickynote" ? { baseHeight: 0 } : {}) });
      }
      if (isLinearElement(element) && isNonDeletedElement(element)) {
        const scene = this.scene(), map = scene.getNonDeletedElementsMap();
        this.document.appState = { ...this.document.appState, newElement: element, lastPointerDownWith: p.pointerType ?? "mouse" };
        if (isArrowElement(element)) {
          bindOrUnbindBindingElement(element, new Map([[0, { point: element.points[0]!, isDragging: false }]]), x, y, scene, this.appState(), { newArrow: true, initialBinding: true, altKey: !!p.alt, angleLocked: !!p.shift });
          this.install(scene);
        }
        const origin = pointFrom<GlobalPoint>(x, y);
        const editor = new LinearElementEditor(element, map);
        const end = element.points.length - 1;
        const elbowDragEnclosingIds = isElbowArrow(element)
          ? getElbowDragEnclosingIds(origin, element.startBinding, scene.getNonDeletedElements(), map, state.zoom)
          : null;
        this.setLinearEditor({ ...editor, selectedPointsIndices: [end], initialState: { ...editor.initialState, lastClickedPoint: end, origin, arrowStartIsInside: !!p.alt, elbowDragEnclosingIds } });
      }
      return {};
    }
    const gesture = this.gesture;
    if (!gesture) return {};
    const dx = x - gesture.x, dy = y - gesture.y;
    if (p.phase === "up" && gesture.kind === "move" && !gesture.moved && !dx && !dy && (gesture.selectionPointer?.hit.hasHitCommonBoundingBoxOfSelectedElements || !p.shift && !p.ctrl && !p.alt)) {
      this.completeSelectionClick(gesture, p); this.finishGesture(); return {};
    }
    if (["move", "resize"].includes(gesture.kind) && !gesture.moved) {
      const origin = gesture.pointerOrigin ?? gesture;
      const pendingClick = p.phase === "up" && !!gesture.cycleTargetId || p.alt && (p.phase === "up" || Math.hypot(p.x - origin.x, p.y - origin.y) * this.ui.zoom < DRAGGING_THRESHOLD);
      if (pendingClick) {
        if (p.phase === "up") {
          const target = gesture.cycleTargetId ? this.document.elements.filter(isNonDeletedElement).find(el => el.id === gesture.cycleTargetId) : null;
          if (target) this.setSelection(getSelectionStateForElements([target], this.document.elements.filter(isNonDeletedElement), this.appState()));
          this.finishGesture();
        }
        return {};
      }
      if (gesture.kind === "resize") gesture.moved = true;
    }
    if (gesture.kind === "move" && p.phase === "move") this.dragSelection(gesture, p);
    if (gesture.kind === "create" && gesture.draftId) {
      const el = this.require(gesture.draftId);
      if (el.type === "arrow" || el.type === "line") {
        this.moveLinearPointer(p, x, y);
      } else {
        const { app, event } = this.snapping(p, [el]);
        const snapped = snapNewElement(el as Parameters<typeof snapNewElement>[0], app, event, { x: gesture.x, y: gesture.y }, { x: dx, y: dy }, new Map(this.document.elements.map(item => [item.id, item])));
        this.ui.snapLines = snapped.snapLines;
        const offsetX = dx + snapped.snapOffset.x, offsetY = dy + snapped.snapOffset.y;
        const scene = this.scene();
        dragNewElement({
          newElement: scene.getNonDeletedElement(el.id)!, elementType: this.appState().activeTool.type,
          originX: gesture.x, originY: gesture.y, x: gesture.x + offsetX, y: gesture.y + offsetY,
          width: Math.abs(offsetX), height: Math.abs(offsetY), shouldMaintainAspectRatio: el.type === "stickynote" ? !p.shift : !!p.shift,
          shouldResizeFromCenter: !!p.alt, zoom: app.state.zoom.value, scene, renderEnvironment: renderEnvironment(),
        });
        this.install(scene);
      }
    }
    if (gesture.kind === "crop") {
      const el = gesture.before.document.elements.find(el => el.id === gesture.ids[0]);
      const dimensions = el?.type === "image" && el.fileId ? this.imageSize(el.fileId) : null;
      if (el?.type === "image" && dimensions && gesture.handle && gesture.handle !== "rotation") {
        const map = new Map(this.document.elements.map(item => [item.id, item]));
        this.patch(el.id, cropElement(el, map, gesture.handle, dimensions.width, dimensions.height, x, y, { shouldMaintainAspectRatio: !!p.shift, shouldResizeFromCenter: !!p.alt }));
      }
    }
    if (gesture.kind === "resize" || gesture.kind === "rotate") {
      const scene = this.scene();
      const selectedIds = new Set(gesture.ids);
      const selected = scene.getNonDeletedElements().filter(el => selectedIds.has(el.id));
      const original = new Map(gesture.before.document.elements.filter(isNonDeletedElement).map(el => [el.id, el]));
      const originalSelected = [...original.values()].filter(el => selectedIds.has(el.id));
      const bounds = getCommonBounds(originalSelected);
      const { app, event } = this.snapping(p, selected);
      const snapped = gesture.kind === "resize" ? snapResizingElements(selected, originalSelected, app, event, { x: dx, y: dy }, gesture.handle ?? false) : { snapOffset: { x: 0, y: 0 }, snapLines: [] };
      this.ui.snapLines = snapped.snapLines;
      transformElements(original, gesture.handle ?? (gesture.kind === "rotate" ? "rotation" : "se"), selected, scene, !!p.shift, !!p.alt, !!p.shift, x - (gesture.resizeOffset?.[0] ?? 0) + snapped.snapOffset.x, y - (gesture.resizeOffset?.[1] ?? 0) + snapped.snapOffset.y, (bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2, renderEnvironment());
      this.install(scene);
    }
    if (gesture.kind === "label" && p.phase === "move") {
      const scene = this.scene(), state = this.appState(), editor = state.selectedLinearElement;
      if (editor && gesture.labelPointer) this.arrowText(scene, state).controller.maybeDragLabel(editor, this.selectionHost(gesture.labelPointer) as unknown as PointerDownState, { x: p.x, y: p.y });
      this.install(scene);
    }
    if (gesture.kind === "midpoint") {
      const scene = this.scene(), state = this.appState(), editor = state.selectedLinearElement;
      const el = scene.getNonDeletedElement(gesture.ids[0]!);
      if (editor && el && isElbowArrow(el)) {
        if (p.phase === "move" && editor.initialState.segmentMidpoint.index) {
          const [gridX, gridY] = getGridPoint(x, y, (p.ctrl || !state.gridModeEnabled ? null : state.gridSize) as NullableGridSize);
          let index = editor.initialState.segmentMidpoint.index;
          if (index < 0) {
            const coords = LinearElementEditor.getSegmentMidpointHitCoords({ ...editor, segmentMidPointHoveredCoords: null }, { x: gridX, y: gridY }, state, scene.getNonDeletedElementsMap());
            index = coords ? LinearElementEditor.getSegmentMidPointIndex(editor, state, coords, scene.getNonDeletedElementsMap()) : -1;
          }
          const next = LinearElementEditor.moveFixedSegment(editor, index, gridX, gridY, scene);
          this.setLinearEditor({ ...editor, isDragging: true, segmentMidPointHoveredCoords: next.segmentMidPointHoveredCoords, initialState: next.initialState });
          gesture.moved = true;
        }
        this.install(scene);
      } else if (editor && LinearElementEditor.shouldAddMidpoint(editor, { x, y }, state, scene.getNonDeletedElementsMap())) {
        const app = this.actionSession.forScene(scene, state);
        this.actionSession.values.getEffectiveGridSize = () => state.gridModeEnabled ? state.gridSize : null;
        const added = LinearElementEditor.addMidpoint(editor, { x, y }, app, !p.ctrl, scene);
        if (added) {
          this.setLinearEditor({ ...editor, initialState: added.pointerDownState, selectedPointsIndices: added.selectedPointsIndices });
          this.install(scene); gesture.kind = "vertex"; gesture.moved = true; gesture.pointIndex = added.selectedPointsIndices?.[0];
        }
      }
    }
    if (gesture.kind === "vertex") {
      const scene = this.scene(), el = scene.getNonDeletedElementsMap().get(gesture.ids[0]!);
      const state = this.appState(), editor = state.selectedLinearElement;
      if (el && isLinearElement(el) && editor) {
        gesture.moved ||= Math.hypot(dx, dy) >= DRAGGING_THRESHOLD / this.ui.zoom;
        const event = { ctrlKey: !!p.ctrl, metaKey: false, shiftKey: !!p.shift, altKey: !!p.alt } as PointerEvent;
        if (gesture.moved) {
          const app = this.actionSession.forScene(scene, state);
          this.actionSession.values.getEffectiveGridSize = () => state.gridModeEnabled ? state.gridSize : null;
          const result = LinearElementEditor.handlePointDragging(event, app, x, y, editor);
          if (result) { this.document.appState = { ...this.document.appState, suggestedBinding: result.suggestedBinding }; this.setLinearEditor(result.selectedLinearElement); }
        }
        if (p.phase === "up") {
          const nextState = this.appState(), nextEditor = nextState.selectedLinearElement!;
          if (gesture.moved && isArrowElement(el)) bindOrUnbindBindingElement(el, new Map((nextEditor.selectedPointsIndices ?? []).map(index => [index, { point: el.points[index]!, isDragging: false }])), x, y, scene, nextState, { altKey: !!p.alt, gridSize: this.ui.gridSize as NullableGridSize });
        }
        this.install(scene);
      }
    }
    if (gesture.kind === "marquee") {
      if (p.phase === "move" && p.alt) { this.startLasso(gesture, !!p.shift, true); return {}; }
      this.updateMarquee(gesture, p);
    }
    if (gesture.kind === "lasso") {
      if (p.phase === "move" && this.ui.lassoFromSelection && !p.alt) {
        this.ui.tool = "selection"; this.ui.lassoFromSelection = false;
        gesture.kind = "marquee"; delete gesture.points; delete this.ui.lassoPath;
        gesture.selectionBox ??= this.createSelectionBox(gesture.x, gesture.y, !!p.ctrl);
        gesture.selectionBox.element = newElement({ type: "selection", x: gesture.x, y: gesture.y });
        this.updateMarquee(gesture, p);
      } else this.updateLasso(gesture, p);
    }
    if (gesture.kind === "bucket" && p.phase === "up") this.apply("bucket_fill", { x: gesture.x, y: gesture.y });
    if (p.phase === "up") {
      if (gesture.kind === "create" && gesture.draftId) {
        const el = this.require(gesture.draftId);
        if (isLinearElement(el) && isNonDeletedElement(el) && Math.hypot(dx, dy) * this.ui.zoom < MINIMUM_ARROW_SIZE) {
          const editor = this.appState().selectedLinearElement;
          this.ui.multiElementId = el.id;
          this.document.appState = { ...this.document.appState, multiElement: el, newElement: el };
          if (editor) this.setLinearEditor({ ...editor, lastCommittedPoint: el.points[0] });
          return {};
        }
      }
      if (gesture.kind === "create" && gesture.draftId) {
        const element = this.require(gesture.draftId);
        if (isArrowElement(element)) {
          const event = { ctrlKey: !!p.ctrl, metaKey: false, shiftKey: !!p.shift, altKey: !!p.alt } as PointerEvent;
          const finalized = await performAction("finalize", { event, sceneCoords: { x: p.x, y: p.y } },
            { elements: this.document.elements, appState: this.appState(), files: this.document.files }, this.actionSession);
          if (finalized.applied) {
            this.document.elements = finalized.elements;
            this.setLinearEditor(finalized.appState.selectedLinearElement);
          }
        }
      }
      if (gesture.kind === "create" && gesture.draftId) {
        const el = this.require(gesture.draftId);
        if (el.type === "stickynote") {
          const click = el.width * this.ui.zoom < DRAGGING_THRESHOLD && el.height * this.ui.zoom < DRAGGING_THRESHOLD;
          const min = getStickyNoteMinSize({ fontSize: this.appState().currentItemFontSize, fontFamily: this.appState().currentItemFontFamily });
          let width = click ? DEFAULT_STICKY_NOTE_SIZE : Math.max(el.width, min.width), height = click ? DEFAULT_STICKY_NOTE_SIZE : Math.max(el.height, min.height);
          if (!p.shift) width = height = Math.max(width, height);
          const origin = gesture.pointerOrigin ?? gesture;
          this.patch(el.id, { x: click ? snap(origin.x - width / 2) : el.x < gesture.x ? gesture.x - width : el.x, y: click ? snap(origin.y - height / 2) : el.y < gesture.y ? gesture.y - height : el.y, width, height, baseHeight: height });
        } else if (!isLinearElement(el) && el.type !== "freedraw" && isInvisiblySmallElement(el)) {
          this.cancelGesture(); return {};
        }
      }
      if (gesture.kind === "create" || gesture.kind === "resize") this.updateFrames(gesture, x, y);
      const state = this.appState(), editor = state.selectedLinearElement;
      if (editor && gesture.kind !== "label") {
        const scene = this.scene(), element = LinearElementEditor.getElement(editor.elementId, scene.getNonDeletedElementsMap());
        if (element) {
          if (isElbowArrow(element) && !editor.isEditing) scene.mutateElement(element, {});
          const event = { ctrlKey: !!p.ctrl, metaKey: false, shiftKey: !!p.shift, altKey: !!p.alt } as PointerEvent;
          if (gesture.kind === "vertex" || gesture.kind === "midpoint" && isElbowArrow(element)) this.setLinearEditor(LinearElementEditor.handlePointerUp(event, editor, state, scene));
          if (gesture.kind === "create" || gesture.kind === "vertex" || gesture.kind === "midpoint") removeArrowsWithoutEndInFrame([element], scene.getNonDeletedElementsMap());
          this.install(scene);
        }
      }
      if (!this.ui.toolLocked && (this.ui.tool === "lasso" ? this.ui.lassoFromSelection : !["freedraw", "bucketfill", "autoshape"].includes(this.ui.tool))) { this.ui.tool = this.appState().preferredSelectionTool.type; this.ui.lassoFromSelection = false; }
      if (this.ui.toolLocked && gesture.kind === "create") this.ui.selectedIds = [];
      this.document.appState = { ...this.document.appState, newElement: null, multiElement: null };
      return this.finishGesture(true) ?? {};
    }
    return {};
  }
  private key(p: Params<"ui.key">): Record<string, never> {
    this.modifiers.sync({ altKey: !!p.alt, shiftKey: !!p.shift, ctrlKey: !!p.ctrl, metaKey: !!p.ctrl });
    this.syncBindingModifier();
    const key = p.key.toLowerCase();
    if (this.document.appState.viewModeEnabled && !["escape"].includes(key) && !(p.ctrl && key === "c")) return {};
    if (p.phase === "up") {
      const scene = this.scene(), state = this.appState();
      bindOrUnbindBindingElements(scene.getSelectedElements(state).filter(isArrowElement), scene, state);
      const elements = scene.getNonDeletedElementsMap();
      for (const element of scene.getSelectedElements(state).filter(isSimpleArrow)) {
        for (const end of ["start", "end"] as const) {
          const field = end === "start" ? "startBinding" : "endBinding", binding = element[field];
          if (!binding) continue;
          const target = elements.get(binding.elementId);
          if (!isBindableElement(target)) throw new EngineError("INVALID_INTERACTION", "The arrow binding target is no longer available.");
          scene.mutateElement(element, { [field]: { ...binding, ...calculateFixedPointForNonElbowArrowBinding(element, target, end, elements) } });
        }
      }
      this.install(scene); this.document.appState = { ...this.document.appState, suggestedBinding: null };
      return {};
    }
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
      else if (key === "c" || key === "x") this.apply(key === "c" ? "copy" : "cut", {});
      else if (key === "v" && this.clipboard.length) {
        this.insertElements(this.clipboard, this.filesFor(this.clipboard), this.clipboard[0]!.x + 20, this.clipboard[0]!.y + 20);
      }
      else if (key === "d") this.apply("duplicate", {});
      else if (key === "g") this.apply(p.shift ? "ungroup" : "group", {});
      else if (key === "]" || key === "[") this.apply("reorder", { position: key === "]" ? p.shift ? "front" : "forward" : p.shift ? "back" : "backward" });
      else if (key === "z" || key === "y") {
        this.performHistory(key === "y" || !!p.shift);
        return {};
      }
    } else if (key === "delete" || key === "backspace") this.apply("delete_elements", {});
    else if (key === "escape") { this.cancelGesture(); this.document.appState = { ...this.document.appState, croppingElementId: null }; this.ui.selectedIds = []; this.ui.tool = "selection"; }
    else if (["arrowleft", "arrowright", "arrowup", "arrowdown", "left", "right", "up", "down"].includes(key)) {
      const scene = this.scene(), state = this.appState();
      const selected = scene.getSelectedElements({ selectedElementIds: state.selectedElementIds, includeBoundTextElement: true, includeElementsInFrames: true });
      const ids = new Set(selected.map(element => element.id));
      const frameArrowIds = getFrameArrowIdsToReattach(selected);
      const moved = selected.filter(element => !isBindingElement(element) || frameArrowIds.has(element.id) || !isBoundToElementNotIn(element, ids));
      const gridSize = state.gridModeEnabled ? state.gridSize : null;
      const amount = gridSize ? p.shift ? ELEMENT_TRANSLATE_AMOUNT : gridSize : p.shift ? ELEMENT_SHIFT_TRANSLATE_AMOUNT : ELEMENT_TRANSLATE_AMOUNT;
      const offset = { x: key.endsWith("left") ? -amount : key.endsWith("right") ? amount : 0, y: key.endsWith("up") ? -amount : key.endsWith("down") ? amount : 0 };
      for (const element of moved) {
        if (frameArrowIds.has(element.id)) continue;
        scene.mutateElement(element, { x: element.x + offset.x, y: element.y + offset.y }, { informMutation: false, isDragging: false });
        updateBoundElements(element, scene, { simultaneouslyUpdated: moved, renderEnvironment: renderEnvironment() });
      }
      moveFrameArrows(frameArrowIds, offset, scene, { renderEnvironment: renderEnvironment() });
      removeArrowsWithoutEndInFrame(moved, scene.getNonDeletedElementsMap());
      scene.triggerUpdate();
      this.install(scene);
    }
    return {};
  }
  async save(p: Params<"save">) {
    const path = p.path ? editableDocumentPath(p.path) : this.filePath;
    if (!path) throw new EngineError("NEEDS_PATH", "No file is open. Provide a save path.");
    const release = path !== this.filePath ? await claimDocument(path) : null;
    try {
    if (path !== this.filePath) await assertNoRecovery(path);
    let current: string | null = null;
    try { current = hash(await readFile(path, "utf8")); } catch (error) { if (!isMissing(error)) throw error; }
    if (!p.force && (path === this.filePath ? current !== this.diskHash : current !== null)) throw new EngineError("FILE_CONFLICT", `File changed outside Cutboard: ${path}. Save to another path or explicitly force.`);
    const { elements, appState, files, ...extras } = this.document;
    const data = serializeDocument(elements, appState, files, extras);
    await atomicWrite(path, data);
    if (this.filePath && path !== this.filePath) return { path, filePath: this.filePath, copy: true, revision: this.revision };
    this.filePath = path; this.diskHash = hash(data); this.savedHash = this.documentHash(); this.dirty = false; this.persistenceError = null; this.recovery = null; this.checkpointNeeded = true; this.revision++;
    return { path, filePath: this.filePath, copy: false, revision: this.revision };
    } finally { await release?.(); }
  }
}
function isMissing(error: unknown) { return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT"; }
async function removeRecoveryJournal(path: string) {
  try { await unlink(path); } catch (error) { if (isMissing(error)) return; throw error; }
  const directory = await openFile(dirname(path), "r");
  try { await directory.sync(); } finally { await directory.close(); }
}
export async function atomicWrite(path: string, data: string | Uint8Array) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    const file = await openFile(temporary, "wx", 0o600);
    try { await file.writeFile(data); await file.sync(); } finally { await file.close(); }
    await rename(temporary, path);
    const directory = await openFile(dirname(path), "r");
    try { await directory.sync(); } finally { await directory.close(); }
  }
  finally { await unlink(temporary).catch(error => { if (!isMissing(error)) throw error; }); }
}

