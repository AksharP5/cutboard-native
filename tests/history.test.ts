import { describe, expect, test } from "bun:test";
import { toBrandedType } from "@excalidraw/common";
import { DocumentHistory, SemanticDocumentHash, semanticDocumentHash } from "../engine/history";
import { History } from "@excalidraw/excalidraw/history";
import { performAction } from "../engine/actions";
import {
  CaptureUpdateAction, Store, getDefaultAppState, Scene, convertToExcalidrawElements, newElementWith,
  syncInvalidIndices, syncMovedIndices, updateBoundElements, redrawTextBoundingBox,
  getContainerElement, isTextElement, isArrowElement, isImageElement, renderEnvironment,
  type ExcalidrawElementSkeleton, type ExcalidrawElement, type BinaryFiles, type FileId, type AppState,
} from "../engine/upstream";
import type { SceneDocument } from "../engine/files";

function document(skeletons: ExcalidrawElementSkeleton[] = []): SceneDocument {
  const elements = convertToExcalidrawElements(skeletons, { regenerateIds: false, renderEnvironment: renderEnvironment() });
  syncInvalidIndices(elements);
  return { type: "excalidraw", version: 2, source: "history-test", elements, files: {}, appState: {} };
}
const rectangle = (id: string, x = 0) => ({ id, type: "rectangle" as const, x, y: 0, width: 120, height: 80 });
const imageFiles = () => ({ image: { id: "image", mimeType: "image/png", dataURL: "data:image/png;base64,AQID", created: 1, future: { nested: [1, 2] } } }) as unknown as BinaryFiles;
const live = (drawing: SceneDocument) => drawing.elements.filter(element => !element.isDeleted);

describe("composite upstream document history", () => {
  test("source deltas restore bindings, order and unknown element fields while bumping versions", () => {
    const expectSameSavedContent = (actual: SceneDocument, expected: SceneDocument) => {
      const originals = new Map(expected.elements.map(element => [element.id, element]));
      const elements = actual.elements.map(element => {
        if (!isArrowElement(element)) return element;
        const original = originals.get(element.id);
        if (!original || !isArrowElement(original)) throw new Error("Missing original arrow");
        // Source binding replay can introduce sub-pixel IEEE-754 differences.
        for (const key of ["x", "y", "width", "height", "angle"] as const) expect(element[key]).toBeCloseTo(original[key], 10);
        expect(element.points).toHaveLength(original.points.length);
        for (const [index, point] of element.points.entries()) {
          expect(point[0]).toBeCloseTo(original.points[index]![0], 10);
          expect(point[1]).toBeCloseTo(original.points[index]![1], 10);
        }
        return { ...element, x: original.x, y: original.y, width: original.width, height: original.height, angle: original.angle, points: original.points };
      });
      expect(semanticDocumentHash({ ...actual, elements })).toBe(semanticDocumentHash(expected));
    };
    let drawing = document([
      { ...rectangle("left"), groupIds: ["group"], label: { text: "Bound label" } },
      rectangle("right", 300),
      { id: "arrow", type: "arrow", x: 120, y: 40, start: { id: "left" }, end: { id: "right" }, label: { text: "Connector" } },
    ]);
    const initialScene = new Scene(drawing.elements);
    for (const id of ["left", "right"]) updateBoundElements(initialScene.getNonDeletedElement(id)!, initialScene, { renderEnvironment: renderEnvironment() });
    for (const element of initialScene.getNonDeletedElements()) if (isTextElement(element)) redrawTextBoundingBox(element, getContainerElement(element, initialScene.getNonDeletedElementsMap()), initialScene, renderEnvironment());
    drawing.elements = [...initialScene.getElementsIncludingDeleted()];
    Reflect.set(drawing.elements[0]!, "futureShape", { nested: ["original"] });
    const original = structuredClone(drawing), initialVersion = drawing.elements[0]!.version;
    const history = new DocumentHistory(drawing);
    const scene = new Scene(drawing.elements), left = scene.getNonDeletedElement("left")!;
    scene.mutateElement(left, { x: 80, y: 50 }); updateBoundElements(left, scene, { renderEnvironment: renderEnvironment() });
    for (const element of scene.getNonDeletedElements()) if (isTextElement(element)) redrawTextBoundingBox(element, getContainerElement(element, scene.getNonDeletedElementsMap()), scene, renderEnvironment());
    Reflect.set(left, "futureShape", { nested: ["changed"] });
    drawing = history.capture({ ...drawing, elements: [...scene.getElementsIncludingDeleted()] }).document;
    const moved = structuredClone(drawing);
    const right = drawing.elements.find(element => element.id === "right")!;
    const reordered = [...drawing.elements.filter(element => element.id !== "right"), right];
    drawing = history.capture({ ...drawing, elements: syncMovedIndices(reordered, new Map([[right.id, right]])) }).document;
    expect(live(drawing).at(-1)!.id).toBe("right");
    drawing = history.undo(drawing)!; expectSameSavedContent(drawing, moved);
    drawing = history.undo(drawing)!;
    expectSameSavedContent(drawing, original);
    expect(drawing.elements.find(element => element.id === "left")!.version).toBeGreaterThan(initialVersion);
    expect(Reflect.get(drawing.elements.find(element => element.id === "left")!, "futureShape")).toEqual({ nested: ["original"] });
    const arrow = drawing.elements.find(isArrowElement)!;
    expect(arrow.startBinding?.elementId).toBe("left"); expect(arrow.endBinding?.elementId).toBe("right");
    const label = drawing.elements.find(element => isTextElement(element) && element.containerId === "left");
    expect(label).toBeDefined();
    drawing = history.redo(drawing)!; expectSameSavedContent(drawing, moved);
    drawing = history.redo(drawing)!; expect(live(drawing).at(-1)!.id).toBe("right");
  });

  test("one native-only entry restores changed files, extensions and unobserved appState with an empty source delta", () => {
    let drawing = document();
    drawing.futureDocument = { keep: "before" };
    Reflect.set(drawing.appState, "futureState", { nested: ["before"] });
    const original = structuredClone(drawing), history = new DocumentHistory(drawing);
    drawing = {
      ...drawing, files: imageFiles(), futureDocument: { keep: "after" }, addedExtension: [1, 2],
      appState: { ...drawing.appState, gridStep: 3 },
    };
    Reflect.set(drawing.appState, "futureState", { nested: ["after"] });
    expect(history.capture(drawing).recorded).toBe(true); expect(history.size).toEqual({ undo: 1, redo: 0 });
    const changed = semanticDocumentHash(drawing);
    Reflect.set(drawing.files.image!, "future", { nested: ["uncaptured mutation"] });
    drawing = history.undo(drawing)!;
    expect(drawing.files).toEqual({}); expect(drawing.futureDocument).toEqual(original.futureDocument);
    expect(Object.hasOwn(drawing, "addedExtension")).toBe(false);
    expect(Reflect.get(drawing.appState, "futureState")).toEqual({ nested: ["before"] });
    expect(drawing.appState.gridStep).toBe(5);
    expect(history.canUndo).toBe(false);
    drawing = history.redo(drawing)!; expect(semanticDocumentHash(drawing)).toBe(changed);
    expect(drawing.appState.gridStep).toBe(3); expect(drawing.files).toEqual(imageFiles());
  });

  test("file-only undo does not consume the adjacent source element transaction", () => {
    let drawing = document(), history = new DocumentHistory(drawing);
    drawing = history.capture(document([rectangle("a")])).document;
    drawing = history.capture({ ...drawing, files: imageFiles() }).document;
    drawing = history.undo(drawing)!; expect(live(drawing)).toHaveLength(1); expect(drawing.files).toEqual({});
    drawing = history.undo(drawing)!; expect(live(drawing)).toHaveLength(0);
    drawing = history.redo(drawing)!; expect(live(drawing)).toHaveLength(1); expect(drawing.files).toEqual({});
    drawing = history.redo(drawing)!; expect(drawing.files).toEqual(imageFiles());
  });

  test("source immutable snapshots group text and pointer drafts into one committed entry", () => {
    let drawing = document([{ id: "text", type: "text", x: 0, y: 0, text: "Initial" }]);
    const history = new DocumentHistory(drawing), initial = semanticDocumentHash(drawing);
    for (const text of ["H", "Hello", "Hello 👩🏽‍💻 world"]) {
      const scene = new Scene(drawing.elements), element = scene.getNonDeletedElement("text")!;
      if (!isTextElement(element)) throw new Error("Expected text");
      scene.mutateElement(element, { text, originalText: text, x: text.length });
      redrawTextBoundingBox(element, getContainerElement(element, scene.getNonDeletedElementsMap()), scene, renderEnvironment());
      drawing = { ...drawing, elements: [...scene.getElementsIncludingDeleted()] };
      expect(history.capture(drawing, { action: CaptureUpdateAction.EVENTUALLY }).recorded).toBe(false);
    }
    expect(history.canUndo).toBe(false);
    drawing = history.capture(drawing).document;
    const committed = semanticDocumentHash(drawing);
    expect(history.size.undo).toBe(1);
    const oldText = drawing.elements.find(element => element.id === "text")!;
    Reflect.set(oldText, "originalText", "An uncaptured mutation");
    drawing = history.undo(drawing)!; expect(semanticDocumentHash(drawing)).toBe(initial);
    drawing = history.redo(drawing)!; expect(semanticDocumentHash(drawing)).toBe(committed);
  });

  test("replacement imports normalize lower versions and preserve a reversible full document boundary", () => {
    let drawing = document([rectangle("same"), rectangle("removed", 250)]);
    drawing.elements = drawing.elements.map(element => newElementWith(element, { version: 40 }));
    drawing.files = imageFiles(); drawing.importMetadata = { original: true };
    Reflect.set(drawing.appState, "futureState", "original");
    const history = new DocumentHistory(drawing), original = semanticDocumentHash(drawing);
    const imported = document([{ ...rectangle("same", 900), groupIds: ["imported"] }, rectangle("new", 1200)]);
    imported.source = "external-editor"; imported.importMetadata = { original: false };
    Reflect.set(imported.appState, "futureState", "imported");
    const incoming = structuredClone(imported), importedHash = semanticDocumentHash(imported);
    drawing = history.capture(imported, { replacement: true }).document;
    expect(imported).toEqual(incoming); expect(drawing.elements[0]!.version).toBeGreaterThan(40);
    expect(semanticDocumentHash(drawing)).toBe(importedHash);
    drawing = history.undo(drawing)!; expect(semanticDocumentHash(drawing)).toBe(original);
    expect(live(drawing).map(element => element.id)).toEqual(["same", "removed"]);
    drawing = history.redo(drawing)!; expect(semanticDocumentHash(drawing)).toBe(importedHash);
    expect(live(drawing).map(element => element.id)).toEqual(["same", "new"]);
  });

  test("semantic dirty comparison ignores undo metadata, index representation, tombstones and UI state", () => {
    const original = document([rectangle("a"), rectangle("b", 200)]), before = semanticDocumentHash(original);
    const changed = structuredClone(original);
    changed.elements = changed.elements.map(element => newElementWith(element, { version: 100, versionNonce: 100, index: "a9" as typeof element.index }));
    changed.elements.push(newElementWith<ExcalidrawElement>(convertToExcalidrawElements([rectangle("deleted")], { regenerateIds: false })[0]!, { isDeleted: true }));
    changed.appState = { zoom: { value: 3 } as NonNullable<SceneDocument["appState"]["zoom"]>, scrollX: 300, theme: "dark", exportScale: 4 };
    expect(semanticDocumentHash(changed)).toBe(before);
    expect(semanticDocumentHash({ ...original, elements: [...original.elements].reverse() })).not.toBe(before);
    expect(semanticDocumentHash({ ...original, futureDocument: { unknown: true } })).not.toBe(before);
    const extended = { ...original, appState: { ...original.appState } };
    Reflect.set(extended.appState, "futureState", { nested: [1] }); expect(semanticDocumentHash(extended)).not.toBe(before);
    expect(semanticDocumentHash({ ...original, files: imageFiles() })).toBe(before);
    const image = document([{ id: "image-element", type: "image", x: 0, y: 0, width: 30, height: 20, fileId: toBrandedType<FileId>("image"), status: "saved" }]);
    const savedImage = { ...image, files: imageFiles() }, modifiedFiles = imageFiles();
    modifiedFiles.image = { ...modifiedFiles.image!, dataURL: toBrandedType<BinaryFiles[string]["dataURL"]>("data:image/png;base64,BAUG") };
    expect(semanticDocumentHash({ ...image, files: modifiedFiles })).not.toBe(semanticDocumentHash(savedImage));
  });

  test("semantic hashes ignore binding reference order while preserving scene, saved order and custom arrays", async () => {
    const drawing = document([
      { ...rectangle("left"), customData: { sequence: [1, 2] }, label: { text: "Bound label" } },
      rectangle("right", 300),
      { id: "arrow", type: "arrow", x: 120, y: 40, start: { id: "left" }, end: { id: "right" } },
    ]);
    const container = drawing.elements.find(element => element.id === "left")!;
    expect(container.boundElements).toHaveLength(2);
    const originalOrder = structuredClone(container.boundElements), hash = new SemanticDocumentHash(), initial = hash.hash(drawing);
    const { serializeDocument } = await import("../engine/files");
    const saved = serializeDocument(drawing.elements, drawing.appState, drawing.files);
    const reordered = { ...drawing, elements: drawing.elements.map(element => element.id === container.id ? newElementWith(element, { boundElements: [...element.boundElements!].reverse() }) : element) };
    const reorderedOrder = structuredClone(reordered.elements[0]!.boundElements);
    expect(hash.hash(reordered)).toBe(initial);
    expect(container.boundElements).toEqual(originalOrder); expect(reordered.elements[0]!.boundElements).toEqual(reorderedOrder);
    expect(serializeDocument(drawing.elements, drawing.appState, drawing.files)).toBe(saved);
    const differentRelation = { ...drawing, elements: drawing.elements.map(element => element.id === container.id ? newElementWith(element, { boundElements: element.boundElements!.slice(1) }) : element) };
    expect(hash.hash(differentRelation)).not.toBe(initial);
    const differentCustomArray = { ...drawing, elements: drawing.elements.map(element => element.id === container.id ? newElementWith(element, { customData: { sequence: [2, 1] } }) : element) };
    expect(hash.hash(differentCustomArray)).not.toBe(initial);
  });

  test("baseline updates preserve redo and native changes clear it without leaking across reset", () => {
    let drawing = document(), history = new DocumentHistory(drawing);
    drawing = history.capture(document([rectangle("a")])).document;
    drawing = history.undo(drawing)!;
    drawing = history.capture({ ...drawing, appState: { selectedElementIds: {} } }, { action: CaptureUpdateAction.NEVER }).document;
    expect(history.canRedo).toBe(true);
    drawing = history.capture({ ...drawing, files: imageFiles() }).document;
    expect(history.canRedo).toBe(false); expect(history.size.undo).toBe(1);
    drawing = history.reset(document([rectangle("fresh")]));
    expect(history.size).toEqual({ undo: 0, redo: 0 }); expect(history.undo(drawing)).toBeNull();
  });
  test("source UI action capture matches an independent upstream Store and History", async () => {
    let drawing = document(), state: AppState = { ...getDefaultAppState(), width: 1280, height: 800, offsetLeft: 0, offsetTop: 0 };
    const native = new DocumentHistory(drawing), host = new Proxy({}, { get(_target, key) { throw new Error(`Unexpected Store host field ${String(key)}`); } });
    const store = new Store(host as ConstructorParameters<typeof Store>[0]), history = new History(store);
    store.onDurableIncrementEmitter.on(({ delta }) => history.record(delta));
    store.scheduleAction(CaptureUpdateAction.NEVER); store.commit(new Scene([]).getElementsMapIncludingDeleted(), state);
    drawing = document([rectangle("a")]); state = { ...state, selectedElementIds: { a: true } };
    native.capture(drawing, { appState: state }); store.scheduleCapture(); store.commit(new Scene(drawing.elements).getElementsMapIncludingDeleted(), state);
    for (const name of ["zoomIn", "selectAll"]) {
      const result = await performAction(name, undefined, { elements: drawing.elements, appState: state, files: drawing.files });
      if (!result.applied) throw new Error(`Source action ${name} was not applied`);
      state = result.appState; drawing = { ...drawing, elements: result.elements, appState: state };
      native.capture(drawing, { action: result.captureUpdate, appState: state });
      store.scheduleAction(result.captureUpdate); store.commit(new Scene(drawing.elements).getElementsMapIncludingDeleted(), state);
    }
    expect(native.size.undo).toBe(history.undoStack.length); expect(native.size.undo).toBe(1);
    const sourceUndo = history.undo(new Scene(drawing.elements).getElementsMapIncludingDeleted(), state)!;
    const nativeUndo = native.undo(drawing, state)!;
    expect(live(nativeUndo)).toHaveLength([...sourceUndo[0].values()].filter(element => !element.isDeleted).length);
    expect(nativeUndo.appState.zoom).toEqual(state.zoom);

    const fresh = document([rectangle("a")]), selected: AppState = { ...state, selectedElementIds: { a: true } };
    const selectionHistory = new DocumentHistory(fresh);
    const deselected = await performAction("deselect", undefined, { elements: fresh.elements, appState: selected, files: {} });
    if (!deselected.applied) throw new Error("Source deselect was not applied");
    selectionHistory.observeAppState(selected);
    selectionHistory.capture(fresh, { appState: deselected.appState, action: deselected.captureUpdate });
    expect(selectionHistory.size.undo).toBe(1);
    const restored = selectionHistory.undo(fresh, deselected.appState)!;
    expect(restored.appState.selectedElementIds).toEqual({ a: true }); expect(live(restored)).toHaveLength(1);
  });
  test("cached semantic hashes follow source in-place mutations and canonical saved metadata", async () => {
    const drawing = document([rectangle("a")]), hash = new SemanticDocumentHash(), before = hash.hash(drawing);
    const scene = new Scene(drawing.elements), element = scene.getNonDeletedElement("a")!;
    scene.mutateElement(element, { x: 20 });
    expect(hash.hash(drawing)).not.toBe(before);
    scene.mutateElement(element, { x: 0 }); expect(hash.hash(drawing)).toBe(before);
    const { serializeDocument, parseDocument } = await import("../engine/files");
    const saved = parseDocument(JSON.parse(serializeDocument(drawing.elements, drawing.appState, drawing.files)));
    expect(hash.hash(saved)).toBe(before);
    expect(hash.hash({ ...drawing, source: "an external editor", version: 1 })).toBe(before);
    drawing.elements[0] = newElementWith(element, { boundElements: [] });
    expect(hash.hash(drawing)).toBe(before);
  });

  test("cached image metadata preserves historical digests through in-place edits and missing files", async () => {
    const { parseDocument } = await import("../engine/files");
    const drawing = parseDocument({ type: "excalidraw", elements: [{
      id: "photo", type: "image", fileId: "image", x: 10, y: 20, width: 100, height: 80,
      seed: 1, version: 1, versionNonce: 1, updated: 1, status: "saved",
    }], files: { image: { id: "image", created: 1, mimeType: "image/png", dataURL: "data:image/png;base64,AQID", vendor: { label: "original" } } } });
    const hash = new SemanticDocumentHash(), file = drawing.files.image!, vendor = { label: "original" };
    Reflect.set(file, "vendor", vendor);
    // Recorded with the pre-cache implementation; recovery journals retain these hashes.
    const original = "2526483bda1753b3bf5303c313fcea7ef782e44baa93a5d9f32b1898c7eb2acc";
    expect(hash.hash(drawing)).toBe(original);
    drawing.appState.scrollX = 99;
    expect(hash.hash(drawing)).toBe(original);
    vendor.label = "updated";
    expect(hash.hash(drawing)).toBe("ce5ef100059aa32d107326b11a7bfbb12a0b86d672716693528f89bcfc5785bb");
    file.dataURL = parseDocument({ type: "excalidraw", elements: [], files: {
      image: { ...file, dataURL: "data:image/png;base64,BAUG" },
    } }).files.image!.dataURL;
    expect(hash.hash(drawing)).toBe("389fec32e2f591e46b5e69e9bb46d64ac8076b92fc8412037be4ec8ff353c60a");
    drawing.future = { ordered: [1, 2] };
    const extended = "b930dfe1444f5f703961530b45ba7189e37714a11d1602fb3769353aec6133e4";
    expect(hash.hash(drawing)).toBe(extended);
    drawing.files = {};
    expect(hash.hash(drawing)).toBe("b55af4d356501c869f833c3027c89667a32d36c5fbcba779a005676cc2fe30fc");
    drawing.files = { image: file };
    expect(hash.hash(drawing)).toBe(extended);
    drawing.files.alias = { ...file, id: toBrandedType<FileId>("alias-id") };
    expect(hash.hash(drawing)).toBe(extended);
    const photo = drawing.elements.find(isImageElement)!;
    const aliased = newElementWith(photo, { fileId: toBrandedType<FileId>("alias") });
    drawing.elements[0] = aliased;
    expect(hash.hash(drawing)).toBe("ec52ff14a1fa89e69473df69657ffba2a1a701dc08d34b2eea73659223798ae7");
    const deleted = newElementWith(aliased, { isDeleted: true });
    drawing.elements[0] = deleted;
    expect(hash.hash(drawing)).toBe("833567cf940164d01511d956e031d9d6a58f8a89f89f25bab64176ba0e49d9cb");
    drawing.elements[0] = newElementWith(deleted, { isDeleted: false, x: 50 });
    expect(hash.hash(drawing)).toBe("e1d1e7b75366296237b080d4c5013719a8109bb20b5ecfa8487bb23eafc0ab00");
  });

  test("compact history retains more than 100 edits and unknown state across native UI observation", () => {
    let drawing = document([rectangle("a")]);
    Reflect.set(drawing.appState, "futureState", { nested: ["preserved"] });
    const history = new DocumentHistory(drawing);
    for (let x = 1; x <= 125; x++) {
      if (x === 50) history.observeAppState({ ...getDefaultAppState(), width: 1280, height: 800, offsetLeft: 0, offsetTop: 0 });
      drawing = history.capture({ ...drawing, elements: [newElementWith(drawing.elements[0]!, { x })] }).document;
    }
    expect(history.size.undo).toBe(125);
    for (let x = 125; x > 0; x--) drawing = history.undo(drawing)!;
    expect(drawing.elements[0]!.x).toBe(0); expect(history.canUndo).toBe(false);
    expect(Reflect.get(drawing.appState, "futureState")).toEqual({ nested: ["preserved"] });
  });
});
