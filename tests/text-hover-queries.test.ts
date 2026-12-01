import { expect, spyOn, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { SceneHitTest } from "../engine/hit";
import { NativeTextTool } from "../engine/text-tool";
import { getDefaultAppState, newElementWith, type AppState, type ExcalidrawElement } from "../engine/upstream";

const editorInterface = { formFactor: "desktop", desktopUIMode: "full", userAgent: { isMobileDevice: false, platform: "unknown" }, isTouchScreen: false, canFitSidebar: true, isLandscape: true } as const;
const state = (patch: Partial<AppState> = {}): AppState => {
  const defaults = getDefaultAppState();
  return { ...defaults, width: 1000, height: 800, offsetLeft: 0, offsetTop: 0, activeTool: { ...defaults.activeTool, type: "text", customType: null }, ...patch };
};
const elements = (input: unknown[]) => parseDocument({ type: "excalidraw", version: 2, elements: input }).elements;
const frameScene = () => elements([
  { id: "frame", type: "frame", x: 100, y: 100, width: 200, height: 200 },
  { id: "child", type: "rectangle", x: 10, y: 120, width: 80, height: 40, frameId: "frame" },
]);
const point = { x: 50, y: 140 };

test("one hover or refresh shares its hit lookup across source per-element callbacks, then releases it", () => {
  const scene = elements(Array.from({ length: 100 }, (_, index) => ({ id: `box-${index}`, type: "rectangle", x: index * 200, y: 0, width: 100, height: 100 })));
  const tool = new NativeTextTool(scene, state(), point, editorInterface);
  const before = structuredClone(tool.scene.getElementsIncludingDeleted());
  const reads = spyOn(tool.scene, "getElementsIncludingDeleted");
  try {
    tool.hover({ x: -100, y: -100 });
    expect(reads).toHaveBeenCalledTimes(1);
    tool.hover({ x: -100, y: -100 });
    expect(reads).toHaveBeenCalledTimes(2);
    tool.refresh({ clientX: 50, clientY: 50, pointerType: "mouse" }, { ctrlKey: false, metaKey: false });
    expect(reads).toHaveBeenCalledTimes(3);
    expect(tool.state.textToolHover).toEqual({ type: "container", elementId: "box-0" });
    expect<readonly ExcalidrawElement[]>(scene).toEqual(before);
  } finally { reads.mockRestore(); }
});

test("state replacement within a source query invalidates the shared hit lookup", () => {
  const tool = new NativeTextTool(frameScene(), state(), point, editorInterface);
  const original = SceneHitTest.prototype.getElementAtPosition;
  const lookup = spyOn(SceneHitTest.prototype, "getElementAtPosition").mockImplementationOnce(function (this: SceneHitTest, ...args) {
    const hit = original.apply(this, args);
    expect(hit).toBeNull();
    tool.state = { ...tool.state, frameRendering: { ...tool.state.frameRendering, clip: false } };
    return hit;
  });
  const reads = spyOn(tool.scene, "getElementsIncludingDeleted");
  try {
    tool.hover(point);
    expect(tool.state.textToolHover).toEqual({ type: "container", elementId: "child" });
    expect(reads).toHaveBeenCalledTimes(2);
  } finally { lookup.mockRestore(); reads.mockRestore(); }
});

test("scene replacement and mutation within source callbacks invalidate the shared hit lookup", () => {
  for (const change of ["replace", "mutate"] as const) {
    const tool = new NativeTextTool(frameScene(), state(), point, editorInterface);
    const [frame, child] = tool.scene.getElementsIncludingDeleted();
    if (!frame || !child) throw new Error("Missing frame fixture");
    const original = SceneHitTest.prototype.getElementAtPosition;
    const lookup = spyOn(SceneHitTest.prototype, "getElementAtPosition").mockImplementationOnce(function (this: SceneHitTest, ...args) {
      const hit = original.apply(this, args);
      expect(hit).toBeNull();
      if (change === "replace") tool.scene.replaceAllElements([newElementWith(frame, { x: 0 }), child]);
      else tool.scene.mutateElement(frame, { x: 0 });
      return hit;
    });
    const reads = spyOn(tool.scene, "getElementsIncludingDeleted");
    try {
      tool.hover(point);
      expect(tool.state.textToolHover).toEqual({ type: "container", elementId: "child" });
      expect(reads).toHaveBeenCalledTimes(2);
    } finally { lookup.mockRestore(); reads.mockRestore(); }
  }
});

test("a thrown source callback releases the lookup before retry with unchanged state and scene", () => {
  const tool = new NativeTextTool(frameScene(), state(), point, editorInterface);
  const before = structuredClone(tool.scene.getElementsIncludingDeleted());
  const original = SceneHitTest.prototype.getElementAtPosition;
  const failure = new Error("source hit callback failed");
  const lookup = spyOn(SceneHitTest.prototype, "getElementAtPosition").mockImplementationOnce(function (this: SceneHitTest, ...args) {
    original.apply(this, args);
    throw failure;
  });
  const reads = spyOn(tool.scene, "getElementsIncludingDeleted");
  try {
    expect(() => tool.hover(point)).toThrow(failure);
    expect(reads).toHaveBeenCalledTimes(1);
    tool.hover(point);
    expect(reads).toHaveBeenCalledTimes(2);
    expect(tool.state.textToolHover).toBeNull();
    expect(tool.scene.getElementsIncludingDeleted()).toEqual(before);
  } finally { lookup.mockRestore(); reads.mockRestore(); }
});

test("later hover and stationary-pointer refresh observe scene membership, clipping, zoom and binding changes", () => {
  const tool = new NativeTextTool(frameScene(), state(), point, editorInterface);
  tool.hover(point);
  expect(tool.state.textToolHover).toBeNull();
  tool.state = { ...tool.state, frameRendering: { ...tool.state.frameRendering, clip: false } };
  tool.hover(point);
  expect(tool.state.textToolHover).toEqual({ type: "container", elementId: "child" });
  const [frame, child] = tool.scene.getElementsIncludingDeleted();
  if (!frame || !child) throw new Error("Missing frame fixture");
  tool.scene.replaceAllElements([frame, newElementWith(child, { isDeleted: true })]);
  tool.hover(point);
  expect(tool.state.textToolHover).toBeNull();
  tool.scene.replaceAllElements(elements([{ id: "arrow", type: "arrow", x: 0, y: 100, width: 300, height: 0, points: [[0, 0], [300, 0]] }]));
  tool.hover({ x: 300, y: 100 });
  expect(tool.state.textToolHover).toEqual({ type: "arrow", elementId: "arrow", anchor: "end" });
  tool.syncView({ ...tool.state, isBindingEnabled: false });
  tool.refresh({ clientX: 300, clientY: 100, pointerType: "mouse" }, { ctrlKey: true, metaKey: true });
  expect(tool.state.textToolHover).toBeNull();
  tool.syncView({ ...tool.state, isBindingEnabled: true, zoom: { value: 2 as AppState["zoom"]["value"] } });
  tool.refresh({ clientX: 300, clientY: 200, pointerType: "mouse" }, { ctrlKey: false, metaKey: false });
  expect(tool.state.textToolHover).toEqual({ type: "arrow", elementId: "arrow", anchor: "label" });
});

// Run the real App in a separate in-memory process so its DOM host cannot affect other tests.
const source = String.raw`
import { parseHTML } from 'linkedom';
import App from '@excalidraw/excalidraw/components/App';
import { getFontString } from '@excalidraw/common';
import { DEFAULT_UI_OPTIONS, DEFAULT_IMAGE_OPTIONS } from '@excalidraw/excalidraw/appState';
import { createNativeCanvas, renderEnvironment, getDefaultAppState, getMinTextElementWidth } from './engine/upstream';
const inputs = JSON.parse(await Bun.stdin.text());
const { document, window } = parseHTML('<html><body></body></html>');
Object.assign(window, { innerWidth:1000, innerHeight:800 });
const create = document.createElement.bind(document);
document.createElement = (name,...args) => name === 'canvas' ? createNativeCanvas() : create(name,...args);
Object.defineProperty(globalThis,'document',{value:document,configurable:true});
const app = new App({ownerDocument:document,renderEnvironment:renderEnvironment(),UIOptions:DEFAULT_UI_OPTIONS,imageOptions:DEFAULT_IMAGE_OPTIONS,detectScroll:false,handleKeyboardGlobally:false,isCollaborating:false,aiEnabled:false});
app.setState = (update,callback) => {app.state={...app.state,...(typeof update==='function'?update(app.state,app.props):update)};callback?.();};
let edit=null;
app.text.handleTextWysiwyg=(element,options)=>{edit={elementId:element.id,options};};
const output=inputs.map(input=>{
 app.textTool.cancel();edit=null;
 app.state={...getDefaultAppState(),...input.state};
 app.scene.replaceAllElements(structuredClone(input.elements));
 const point=input.down;
 const pointer={origin:point,originInGrid:point,lastCoords:{...point},boxSelection:{hasOccurred:false}};
 const event=(p,type)=>({type,clientX:(p.x+app.state.scrollX)*app.state.zoom.value,clientY:(p.y+app.state.scrollY)*app.state.zoom.value,ctrlKey:!!p.ctrl,metaKey:!!p.ctrl,altKey:!!p.alt,shiftKey:!!p.shift});
 const snapshots=[];
 app.textTool.updateHover(point,event(point,'pointermove'));
 snapshots.push({elements:structuredClone(app.scene.getElementsIncludingDeleted()),state:app.state,edit});
 if(input.hoverOnly)return snapshots;
 app.textTool.handlePointerDown(event(point,'pointerdown'),pointer);
 snapshots.push({elements:structuredClone(app.scene.getElementsIncludingDeleted()),state:app.state,edit});
 for(const p of input.moves){
  pointer.lastCoords.x=p.x;pointer.lastCoords.y=p.y;
  if(!app.textTool.handlePointerMove(event(p,'pointermove'),pointer))app.maybeDragNewGenericElement(pointer,event(p,'pointermove'));
  snapshots.push({elements:structuredClone(app.scene.getElementsIncludingDeleted()),state:app.state,edit});
 }
 app.textTool.handlePointerUp(event(input.up,'pointerup'),pointer);
 const text=app.state.newElement;
 if(text?.type==='text'&&!edit){
  if(text.width<getMinTextElementWidth(getFontString(text),text.lineHeight,app.renderEnvironment))app.scene.mutateElement(text,{autoResize:true});
  app.text.handleTextWysiwyg(text,{isExistingElement:true});
 }
 snapshots.push({elements:app.scene.getElementsIncludingDeleted(),state:app.state,edit});
 return snapshots;
});
console.log(JSON.stringify(output));process.exit(0);
`;

type Snapshot = { elements: readonly ExcalidrawElement[]; state: AppState; edit: NativeTextTool["edit"] };
function comparable(value: Snapshot, initial: readonly ExcalidrawElement[]) {
  const initialIds = new Set(initial.map(element => element.id));
  const ids = new Map(value.elements.filter(element => !initialIds.has(element.id)).map((element, index) => [element.id, `created-${index}`]));
  const normalized = JSON.parse(JSON.stringify({ elements: value.elements.map(element => {
    const before = initial.find(item => item.id === element.id);
    // Creation/mutation regenerates these values independently in each process; compare the source version counter exactly.
    if (before?.version === element.version) return element;
    const { versionNonce, updated, ...stable } = element;
    if (before) return stable;
    const { seed, created, ...createdElement } = stable;
    return createdElement;
  }), hover: value.state.textToolHover, tool: value.state.activeTool, selected: value.state.selectedElementIds,
    editing: value.state.editingTextElement?.id ?? null, draft: value.state.newElement?.id ?? null, snapLines: value.state.snapLines, edit: value.edit,
  }, (_key, item) => typeof item === "string" ? ids.get(item) ?? item : item)) as unknown;
  return normalized;
}

test("hover, text press, signed drag and endpoint binding match actual App source geometry, versions and edit options", async () => {
  const container = elements([{ id: "box", type: "rectangle", x: 100, y: 100, width: 500, height: 400 }]);
  const arrow = elements([{ id: "arrow", type: "arrow", x: 0, y: 100, width: 300, height: 0, points: [[0, 0], [300, 0]] }]);
  const center = { x: 350, y: 300 };
  const cases = [
    { elements: container, down: center, moves: [], up: center },
    { elements: container, down: center, moves: [{ x: 390, y: 300 }, { x: 190, y: 300 }], up: { x: 190, y: 300 } },
    { elements: container, state: state({ isBindingEnabled: false }), down: { ...center, ctrl: true }, moves: [{ x: 510, y: 390, alt: true, ctrl: true }], up: { x: 510, y: 390, alt: true, ctrl: true } },
    { elements: arrow, down: { x: 300, y: 100 }, moves: [{ x: 460, y: 100 }], up: { x: 460, y: 100 } },
    { elements: arrow, down: { x: 0, y: 100 }, moves: [{ x: -160, y: 100 }], up: { x: -160, y: 100 } },
    { elements: frameScene(), down: point, moves: [], up: point },
    { elements: elements([{ id: "text", type: "text", x: 100, y: 100, width: 120, height: 25, text: "Existing", angle: Math.PI / 2 }]), down: { x: 160, y: 112 }, moves: [], up: { x: 160, y: 112 } },
    { elements: elements([{ id: "inner", type: "diamond", x: 100, y: 100, width: 100, height: 100 }, { id: "outer", type: "rectangle", x: 0, y: 0, width: 300, height: 300 }]), down: { x: 150, y: 150 }, moves: [], up: { x: 150, y: 150 }, hoverOnly: true },
  ].map(input => ({ state: state(), ...input }));
  const child = Bun.spawn([process.execPath, "--no-install", "-e", source], { cwd: fileURLToPath(new URL("../", import.meta.url)), env: process.env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  child.stdin.write(JSON.stringify(cases)); child.stdin.end();
  const [status, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
  const expected = JSON.parse(stdout) as Snapshot[][];
  for (const [index, input] of cases.entries()) {
    const tool = new NativeTextTool(structuredClone(input.elements), structuredClone(input.state), input.down, editorInterface);
    const actual: Snapshot[] = [];
    const capture = () => actual.push(structuredClone({ elements: tool.scene.getElementsIncludingDeleted(), state: tool.state, edit: tool.edit }));
    tool.hover(input.down); capture();
    if (!input.hoverOnly) {
      tool.down(input.down); capture();
      for (const move of input.moves) { tool.move(move); capture(); }
      tool.up(input.up); capture();
    }
    expect(actual.map(value => comparable(value, input.elements))).toEqual(expected[index]!.map(value => comparable(value, input.elements)));
  }
});

test("document hover and source-query failure preserve exact content, versions, dirty state and redo", async () => {
  const store = new DocumentStore(parseDocument({ type: "excalidraw", version: 2, source: "hover-query-test", extension: { retained: true }, elements: frameScene(), files: {}, appState: {} }));
  try {
    await store.execute("create_elements", { elements: [{ id: "redo", type: "rectangle", x: 500, y: 500, width: 100, height: 100 }] });
    await store.execute("undo");
    await store.execute("set_tool", { tool: "text" });
    const before = structuredClone(store.document), dirty = store.dirty;
    await store.execute("ui.pointer", { phase: "move", ...point });
    expect(store.document.elements).toEqual(before.elements);
    expect(store.document.files).toEqual(before.files);
    expect(store.document.extension).toEqual(before.extension);
    expect(store.dirty).toBe(dirty);
    const revision = store.revision, ui = structuredClone(store.ui), beforeFailure = structuredClone(store.document);
    const failure = new Error("source lookup failed");
    const lookup = spyOn(SceneHitTest.prototype, "getElementAtPosition").mockImplementationOnce(() => { throw failure; });
    try { await expect(store.execute("ui.pointer", { phase: "move", x: 51, y: 140 })).rejects.toThrow(failure); }
    finally { lookup.mockRestore(); }
    expect(store.document).toEqual(beforeFailure);
    expect(store.revision).toBe(revision);
    expect(store.ui).toEqual(ui);
    expect(store.dirty).toBe(dirty);
    await store.execute("redo");
    expect(store.document.elements.some(element => element.id === "redo" && !element.isDeleted)).toBe(true);
  } finally { store.dispose(); }
});
