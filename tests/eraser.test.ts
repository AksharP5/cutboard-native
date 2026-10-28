import { expect, test } from "bun:test";
import { NativeEraser, eraseElements } from "../engine/eraser";
import { DocumentHistory, semanticDocumentHash } from "../engine/history";
import type { SceneDocument } from "../engine/files";
import {
  addElementsToFrame, convertToExcalidrawElements, getDefaultAppState, isArrowElement,
  isFrameLikeElement, isTextElement, Scene, syncInvalidIndices, renderEnvironment, pointFrom,
  type AppState, type ExcalidrawElementSkeleton, type LocalPoint,
} from "../engine/upstream";

const rectangle = (id: string, x = 40, y = 40) => ({
  id, type: "rectangle" as const, x, y, width: 80, height: 60,
  backgroundColor: "#ff0000", fillStyle: "solid" as const,
});
function drawing(skeletons: ExcalidrawElementSkeleton[]): SceneDocument {
  const elements = convertToExcalidrawElements(skeletons, { regenerateIds: false, renderEnvironment: renderEnvironment() });
  syncInvalidIndices(elements);
  return { type: "excalidraw", version: 2, source: "eraser-test", elements, files: {}, appState: {} };
}
const context = (scene: Scene, patch: Partial<AppState> = {}) => ({
  scene, visibleElements: scene.getNonDeletedElements(),
  state: { ...getDefaultAppState(), width: 1000, height: 800, offsetLeft: 0, offsetTop: 0, ...patch },
});
const liveIds = (document: SceneDocument) => document.elements.filter(element => !element.isDeleted).map(element => element.id);

test("source eraser catches fast segment crossings and commits one undoable deletion", () => {
  let document = drawing([{ ...rectangle("crossed"), width: 20, height: 20 }]);
  const before = semanticDocumentHash(document), history = new DocumentHistory(document);
  const scene = new Scene(document.elements), eraser = new NativeEraser(context(scene));
  eraser.start(0, 50);
  expect(eraser.move(100, 50)).toEqual(["crossed"]);
  expect(liveIds(document)).toEqual(["crossed"]);
  expect(history.canUndo).toBe(false);

  expect(eraseElements(scene, eraser.finish())).toEqual(["crossed"]);
  document = history.capture({ ...document, elements: [...scene.getElementsIncludingDeleted()] }).document;
  expect(liveIds(document)).toEqual([]); expect(history.size).toEqual({ undo: 1, redo: 0 });
  document = history.undo(document)!;
  expect(semanticDocumentHash(document)).toBe(before); expect(history.canUndo).toBe(false);
  document = history.redo(document)!; expect(liveIds(document)).toEqual([]);
});

test("source trail expands groups and bound labels, skips locked shapes, and Alt restores pending deletion", () => {
  const document = drawing([
    { ...rectangle("container"), groupIds: ["group"], label: { text: "Bound" } },
    { ...rectangle("groupmate", 300), groupIds: ["group"] },
    { ...rectangle("locked"), locked: true },
  ]);
  const label = document.elements.find(isTextElement)!;
  const initial = structuredClone(document), scene = new Scene(document.elements), eraser = new NativeEraser(context(scene));
  eraser.start(0, 70);
  expect(new Set(eraser.move(150, 70))).toEqual(new Set(["container", "groupmate", label.id]));
  expect(eraser.move(0, 70, true)).toEqual([]);
  expect(eraser.finish()).toEqual([]); expect(document).toEqual(initial);

  eraser.start(0, 70); eraser.move(150, 70); eraser.cancel();
  expect(eraser.pendingIds).toEqual([]); expect(eraser.finish()).toEqual([]);
  expect(document).toEqual(initial);
});

test("source erasure clears reciprocal arrow bindings and deletes frame contents with their labels", () => {
  for (const target of ["left", "arrow"] as const) {
    const document = drawing([
      { ...rectangle("left"), label: { text: "Label" } }, rectangle("right", 400),
      { id: "arrow", type: "arrow", x: 120, y: 70, points: [pointFrom<LocalPoint>(0, 0), pointFrom<LocalPoint>(280, 0)], start: { id: "left" }, end: { id: "right" } },
    ]);
    const scene = new Scene(document.elements), arrow = scene.getElement("arrow");
    if (!isArrowElement(arrow)) throw new Error("Missing bound arrow");
    expect(arrow.startBinding?.elementId).toBe("left"); expect(arrow.endBinding?.elementId).toBe("right");
    const label = scene.getNonDeletedElements().find(isTextElement)!;
    const ids = target === "left" ? [target, label.id] : [target];
    expect(new Set(eraseElements(scene, ids))).toEqual(new Set(ids));
    if (target === "left") {
      expect(arrow.startBinding).toBeNull(); expect(arrow.endBinding?.elementId).toBe("right");
      expect(scene.getElement(label.id)?.isDeleted).toBe(true);
    } else {
      for (const id of ["left", "right"]) expect(scene.getElement(id)?.boundElements?.some(bound => bound.id === "arrow")).toBe(false);
    }
  }

  let document = drawing([
    { id: "frame", type: "frame", x: 0, y: 0, width: 250, height: 200, children: [] },
    { ...rectangle("child"), label: { text: "Inside" } }, rectangle("outside", 400),
  ]);
  const frame = document.elements.find(isFrameLikeElement)!;
  document.elements = addElementsToFrame(document.elements, document.elements.filter(element => element.id === "child" || isTextElement(element)), frame);
  const before = semanticDocumentHash(document), history = new DocumentHistory(document), scene = new Scene(document.elements);
  const ids = eraseElements(scene, [frame.id]);
  expect(new Set(ids)).toEqual(new Set(document.elements.filter(element => element.id === "frame" || element.frameId === "frame").map(element => element.id)));
  document = history.capture({ ...document, elements: [...scene.getElementsIncludingDeleted()] }).document;
  expect(liveIds(document)).toEqual(["outside"]);
  document = history.undo(document)!; expect(semanticDocumentHash(document)).toBe(before);
});

test("native trail frames use upstream outlines and zero-distance clicks accept all source point hits", () => {
  const document = drawing([rectangle("first"), rectangle("second")]), scene = new Scene(document.elements);
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "document");
  const eraser = new NativeEraser(context(scene));
  expect(Object.getOwnPropertyDescriptor(globalThis, "document")).toEqual(descriptor);
  eraser.start(0, 70);
  for (let x = 10; x <= 100; x += 10) eraser.move(x, 70);
  const frame = eraser.frame();
  expect(frame.active).toBe(true); expect(frame.outlines[0]!.length).toBeGreaterThan(4);
  expect(frame.outlines.flat(2).every(Number.isFinite)).toBe(true);
  eraser.cancel(); expect(eraser.frame()).toEqual({ active: false, outlines: [] });

  eraser.start(50, 50);
  expect(eraser.finish(["first", "second"])).toEqual(["first", "second"]);
  expect(liveIds(document)).toEqual(["first", "second"]);
});
