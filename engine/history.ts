import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { HistoryDelta } from "@excalidraw/excalidraw/history";
import { serializeAsJSON } from "@excalidraw/excalidraw/data/json";
import { toBrandedType } from "@excalidraw/common";
import {
  CaptureUpdateAction, Store, StoreDelta, StoreSnapshot, getObservedAppState,
  getDefaultAppState, cleanAppStateForExport, restoreAppState,
  newElementWith, syncInvalidIndicesImmutable, renderEnvironment,
} from "./upstream";
import type { CaptureUpdateActionType } from "@excalidraw/element";
import type { AppState, BinaryFiles } from "./upstream";
import type { SceneDocument } from "./files";
import type { ExportedDataState } from "@excalidraw/excalidraw/data/types";
import { assertElementMetadata } from "./protocol";

type RecordPatch<T extends object> = { removed: Partial<T>; inserted: Partial<T> };
type DocumentExtras = Pick<SceneDocument, "type" | "version" | "source"> & Record<string, unknown>;
type Complement = { files: BinaryFiles; extras: DocumentExtras; appState: Record<string, unknown> };
type Entry = {
  core: HistoryDelta;
  files: RecordPatch<BinaryFiles>;
  extras: RecordPatch<DocumentExtras>;
  appState: RecordPatch<Record<string, unknown>>;
};

const observedKeys = new Set(Object.keys(getObservedAppState(getDefaultAppState() as AppState)));
const knownAppStateKeys = new Set([...Object.keys(restoreAppState({}, null)), "width", "height", "offsetLeft", "offsetTop"]);

function unobservedAppState(appState: Partial<AppState>) {
  const extensions = Object.fromEntries(Object.entries(appState).filter(([key]) => !knownAppStateKeys.has(key)));
  const persisted = { ...extensions, ...cleanAppStateForExport({ ...getDefaultAppState(), ...appState }) };
  return Object.fromEntries(Object.entries(persisted).filter(([key]) => !observedKeys.has(key)));
}

function complement(document: SceneDocument, appState = document.appState): Complement {
  const { elements: _elements, appState: _state, files, ...extras } = document;
  return { files, extras, appState: unobservedAppState({ ...document.appState, ...appState }) };
}

function difference<T extends object>(before: T, after: T): RecordPatch<T> {
  const removed: Partial<T> = {}, inserted: Partial<T> = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const previous: unknown = Reflect.get(before, key), next: unknown = Reflect.get(after, key);
    if (Object.hasOwn(before, key) === Object.hasOwn(after, key) && isDeepStrictEqual(previous, next)) continue;
    if (Object.hasOwn(before, key)) Reflect.set(removed, key, structuredClone(previous));
    if (Object.hasOwn(after, key)) Reflect.set(inserted, key, structuredClone(next));
  }
  return { removed, inserted };
}

function applyPatch<T extends object>(value: T, patch: RecordPatch<T>): T {
  const result = { ...value };
  for (const key of Object.keys(patch.removed)) Reflect.deleteProperty(result, key);
  return Object.assign(result, structuredClone(patch.inserted));
}

function inversePatch<T extends object>(patch: RecordPatch<T>): RecordPatch<T> {
  return { removed: patch.inserted, inserted: patch.removed };
}

function hasComplement(entry: Omit<Entry, "core">) {
  return [entry.files, entry.extras, entry.appState].some(patch => Object.keys(patch.removed).length || Object.keys(patch.inserted).length);
}

function normalizeDocument(document: SceneDocument) {
  const map = syncInvalidIndicesImmutable(document.elements);
  if (!map) throw new Error("History could not normalize scene order.");
  const accepted = { ...document, elements: [...map.values()] };
  assertElementMetadata(accepted.elements);
  return { accepted, map };
}

/** Source Store owns element snapshots. Native-only data joins the same undo entry. */
export class DocumentHistory {
  private store: Store;
  private undoStack: Entry[] = [];
  private redoStack: Entry[] = [];
  private baseline: Complement;
  private increment: StoreDelta | null = null;

  constructor(document: SceneDocument) {
    this.store = this.createStore();
    this.baseline = structuredClone(complement(document));
    this.reset(document);
  }

  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }
  get size() { return { undo: this.undoStack.length, redo: this.redoStack.length }; }

  private createStore() {
    const host = new Proxy({}, { get(_target, key) { throw new Error(`History Store requires a new host property: ${String(key)}`); } });
    const store = new Store(host as ConstructorParameters<typeof Store>[0]);
    store.onDurableIncrementEmitter.on(increment => { this.increment = increment.delta; });
    return store;
  }

  /** Synchronous multi-capture operation. Failed source callbacks discard their queued actions too. */
  transaction<T>(run: () => T): T {
    const previous = { store: this.store, undo: this.undoStack, redo: this.redoStack, baseline: this.baseline, increment: this.increment };
    const { elements, appState, metadata } = previous.store.snapshot;
    // Every public history operation commits its actions before returning. Isolate the next sequence's queues.
    this.store = this.createStore();
    this.store.snapshot = StoreSnapshot.create(elements, appState, metadata);
    this.undoStack = [...previous.undo]; this.redoStack = [...previous.redo]; this.baseline = { ...previous.baseline };
    try { return run(); }
    catch (error) {
      this.store = previous.store; this.undoStack = previous.undo; this.redoStack = previous.redo;
      this.baseline = previous.baseline; this.increment = previous.increment;
      throw error;
    }
  }

  prepareReplacement(document: SceneDocument) {
    const elements = document.elements.map(element => {
      const previous = this.store.snapshot.elements.get(element.id);
      return previous ? newElementWith(element, { version: Math.max(previous.version + 1, element.version) }, true) : element;
    });
    const { accepted, map } = normalizeDocument({ ...document, elements });
    this.assertRemovedElementMetadata(map);
    return accepted;
  }

  /** Capture only at transaction boundaries. EVENTUALLY leaves the draft uncaptured. */
  capture(document: SceneDocument, options: { replacement?: boolean; action?: CaptureUpdateActionType; appState?: AppState } = {}) {
    const action = options.action ?? CaptureUpdateAction.IMMEDIATELY;
    if (action === CaptureUpdateAction.EVENTUALLY) {
      this.store.scheduleAction(action); this.store.commit(undefined, undefined);
      return { document, recorded: false };
    }
    const { accepted, map } = normalizeDocument(options.replacement ? this.prepareReplacement(document) : document);
    this.assertRemovedElementMetadata(map);
    const next = complement(accepted, options.appState);
    const patches = {
      files: difference(this.baseline.files, next.files),
      extras: difference(this.baseline.extras, next.extras),
      appState: difference(this.baseline.appState, next.appState),
    };
    this.increment = null;
    this.store.scheduleAction(action);
    this.store.commit(map, options.appState ?? { ...getDefaultAppState(), ...accepted.appState } as AppState);
    const core = this.increment ?? StoreDelta.empty();
    this.baseline = {
      files: applyPatch(this.baseline.files, patches.files),
      extras: applyPatch(this.baseline.extras, patches.extras),
      appState: applyPatch(this.baseline.appState, patches.appState),
    };
    const recorded = action === CaptureUpdateAction.IMMEDIATELY && (!core.isEmpty() || hasComplement(patches));
    if (recorded) {
      this.undoStack.push({ core: HistoryDelta.inverse(core), files: inversePatch(patches.files), extras: inversePatch(patches.extras), appState: inversePatch(patches.appState) });
      if (!core.elements.isEmpty() || hasComplement(patches)) this.redoStack.length = 0;
    }
    return { document: accepted, recorded };
  }

  private assertRemovedElementMetadata(elements: NonNullable<ReturnType<typeof syncInvalidIndicesImmutable>>) {
    for (const previous of this.store.snapshot.elements.values()) {
      if (previous.isDeleted || elements.has(previous.id)) continue;
      // Source Store retains omitted elements as deletion tombstones with bumped versions.
      const detached = StoreSnapshot.create(this.store.snapshot.elements, this.store.snapshot.appState);
      const generated = detached.maybeClone(CaptureUpdateAction.NEVER, toBrandedType<StoreSnapshot["elements"]>(elements), undefined);
      assertElementMetadata([...generated.elements.values()]);
      return;
    }
  }

  undo(document: SceneDocument, appState?: AppState) { return this.perform(document, this.undoStack, this.redoStack, appState); }
  redo(document: SceneDocument, appState?: AppState) { return this.perform(document, this.redoStack, this.undoStack, appState); }

  observeAppState(appState: AppState) {
    this.store.scheduleAction(CaptureUpdateAction.NEVER);
    this.store.commit(undefined, appState);
    const extensions = Object.fromEntries(Object.entries(this.baseline.appState).filter(([key]) => !knownAppStateKeys.has(key)));
    this.baseline.appState = applyPatch(this.baseline.appState, difference(this.baseline.appState, unobservedAppState({ ...extensions, ...appState })));
  }

  /** Async content joins the committed baseline without capturing an active human draft. */
  rebaseCustomData(id: string, fields: Record<string, unknown>) {
    const elements = new Map(this.store.snapshot.elements), element = elements.get(id);
    if (!element || element.isDeleted) throw new Error(`Cannot rebase missing committed element: ${id}`);
    elements.set(id, newElementWith(element, { customData: { ...element.customData, ...fields } }));
    assertElementMetadata([...elements.values()]);
    this.store.scheduleAction(CaptureUpdateAction.NEVER);
    this.store.commit(toBrandedType<NonNullable<Parameters<Store["commit"]>[0]>>(elements), undefined);
  }

  reset(document: SceneDocument) {
    const prepared = normalizeDocument(document).accepted;
    this.store.clear(); this.undoStack.length = 0; this.redoStack.length = 0;
    const { document: accepted } = this.capture(prepared, { action: CaptureUpdateAction.NEVER });
    return accepted;
  }

  private perform(document: SceneDocument, source: Entry[], target: Entry[], appState?: AppState): SceneDocument | null {
    let result = document;
    let snapshot = this.store.snapshot;
    const pending: Entry[] = [];
    for (let offset = 1; offset <= source.length; offset++) {
      const entry = source.at(-offset)!;
      const elements = syncInvalidIndicesImmutable(result.elements);
      if (!elements) throw new Error("History could not normalize scene order.");
      const [nextElements, nextAppState, visible] = entry.core.applyTo(elements, appState ?? { ...getDefaultAppState(), ...result.appState } as AppState, snapshot, renderEnvironment());
      const generated = [...nextElements.values()];
      assertElementMetadata(generated);
      appState = undefined;
      const latest = HistoryDelta.applyLatestChanges(entry.core, snapshot.elements, nextElements);
      const appliedCore = latest.isEmpty() ? entry.core : latest;
      const before = complement(result);
      const restoredAppState = applyPatch(nextAppState, entry.appState);
      result = {
        ...applyPatch(before.extras, entry.extras), elements: generated,
        files: applyPatch(before.files, entry.files), appState: restoredAppState,
      };
      pending.push({ core: HistoryDelta.inverse(appliedCore), files: inversePatch(entry.files), extras: inversePatch(entry.extras), appState: inversePatch(entry.appState) });
      if (visible || hasComplement(entry)) break;
      snapshot = snapshot.maybeClone(CaptureUpdateAction.NEVER, nextElements, restoredAppState);
    }
    if (!pending.length) return null;
    const accepted = this.capture(result, { action: CaptureUpdateAction.NEVER }).document;
    source.splice(source.length - pending.length);
    for (const entry of pending) target.push(entry);
    return accepted;
  }
}

function canonicalJson(value: unknown) {
  return JSON.stringify(value, (_key, value: unknown) => value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)) : value);
}

/** Source versions invalidate only the changed element's saved-content fingerprint. */
export class SemanticDocumentHash {
  private fileInputs = new Map<string, { dataURL: string; metadata: string }>();
  private prefix: { signature: string; hash: ReturnType<typeof createHash> } | null = null;
  private readonly elements = new WeakMap<SceneDocument["elements"][number], { version: number; nonce: number; hash: string }>();

  hash(document: SceneDocument) {
    const { elements, appState, files, type: _type, version: _version, source: _source, ...extras } = document;
    const extensions = Object.fromEntries(Object.entries(appState).filter(([key]) => !knownAppStateKeys.has(key)));
    const imageElements = elements.filter(element => "fileId" in element);
    const savedAppState = { ...extensions, ...cleanAppStateForExport({ ...getDefaultAppState(), ...appState }) };
    const envelope = JSON.parse(serializeAsJSON([], {}, {}, "local")) as ExportedDataState;
    // Pinned data/json.ts filters files by fileId and isDeleted; geometry has its own element hash.
    const imageReferences = imageElements.map(element => [element.fileId, element.isDeleted]);
    const signature = canonicalJson({ extras, type: envelope.type, version: envelope.version, source: envelope.source,
      appState: savedAppState, imageReferences });
    const nextFiles = new Map<string, { dataURL: string; metadata: string }>();
    let changedFiles = Object.keys(files).length !== this.fileInputs.size;
    for (const [id, file] of Object.entries(files)) {
      const { dataURL, ...metadata } = file;
      const fingerprint = canonicalJson(metadata);
      const previous = this.fileInputs.get(id);
      if (!previous || previous.dataURL !== dataURL || previous.metadata !== fingerprint) changedFiles = true;
      nextFiles.set(id, { dataURL, metadata: fingerprint });
    }
    if (!this.prefix || this.prefix.signature !== signature || changedFiles) {
      // Source serialization still owns file selection and the exact saved hash prefix.
      const exported = JSON.parse(serializeAsJSON(imageElements, {}, files, "local")) as ExportedDataState;
      const hash = createHash("sha256").update(canonicalJson({
        ...extras, type: exported.type, version: exported.version, source: exported.source, files: exported.files,
        appState: savedAppState,
      }));
      this.prefix = { signature, hash };
    }
    this.fileInputs = nextFiles;
    const hash = this.prefix.hash.copy();
    for (const element of elements) {
      if (element.isDeleted) continue;
      let cached = this.elements.get(element);
      if (!cached || cached.version !== element.version || cached.nonce !== element.versionNonce) {
        const { version: _version, versionNonce: _nonce, updated: _updated, index: _index, boundElements, ...attributes } = element;
        // Source history repairs this reference list without preserving insertion order.
        const bindings = boundElements?.toSorted((left, right) => {
          if (left.id !== right.id) return left.id < right.id ? -1 : 1;
          return left.type < right.type ? -1 : left.type > right.type ? 1 : 0;
        }) ?? [];
        const content = { ...attributes, boundElements: bindings };
        cached = { version: element.version, nonce: element.versionNonce, hash: createHash("sha256").update(canonicalJson(content)).digest("hex") };
        this.elements.set(element, cached);
      }
      hash.update(cached.hash);
    }
    return hash.digest("hex");
  }
}

/** Compare saved content, independent of source undo versions and tombstone retention. */
export function semanticDocumentHash(document: SceneDocument) {
  return new SemanticDocumentHash().hash(document);
}
