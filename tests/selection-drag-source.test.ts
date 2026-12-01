import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { createNativeCanvas, getDefaultAppState, type ExcalidrawElement } from "../engine/upstream";

const source = String.raw`
import { parseHTML } from 'linkedom';
import App from '@excalidraw/excalidraw/components/App';
import { DEFAULT_UI_OPTIONS, DEFAULT_IMAGE_OPTIONS } from '@excalidraw/excalidraw/appState';
import { SnapCache } from '@excalidraw/excalidraw/snapping';
import { History } from '@excalidraw/history';
import { Store, createNativeCanvas, renderEnvironment, getDefaultAppState, LinearElementEditor, isLinearElement } from './engine/upstream';
const inputs = JSON.parse(await Bun.stdin.text());
const { document, window } = parseHTML('<html><body></body></html>');
Object.assign(window, { innerWidth:1280, innerHeight:800 });
const create = document.createElement.bind(document);
document.createElement = (name,...args) => name === 'canvas' ? createNativeCanvas() : create(name,...args);
Object.defineProperty(globalThis,'document',{value:document,configurable:true});
const app = new App({ownerDocument:document,renderEnvironment:renderEnvironment(),UIOptions:DEFAULT_UI_OPTIONS,imageOptions:DEFAULT_IMAGE_OPTIONS,detectScroll:false,handleKeyboardGlobally:false,isCollaborating:false,aiEnabled:false});
app.setState = (update,callback) => {app.state={...app.state,...(typeof update==='function'?update(app.state,app.props):update)};callback?.();};
const output=inputs.map(input=>{
 SnapCache.destroy();
 app.state={...getDefaultAppState(),...input.state};
 app.scene.replaceAllElements(structuredClone(input.elements));
 const selected=app.scene.getSelectedElements(app.state);
 if(selected.length===1&&isLinearElement(selected[0]))app.state={...app.state,selectedLinearElement:new LinearElementEditor(selected[0],app.scene.getNonDeletedElementsMap())};
 for (const [id,size] of Object.entries(input.images??{})) app.imageCache.set(id,{image:{naturalWidth:size.width,naturalHeight:size.height}});
 const store=new Store(app), history=new History(store);
 store.onDurableIncrementEmitter.on(increment=>history.record(increment.delta));
 const commit=action=>{store.scheduleAction(action);store.commit(app.scene.getElementsMapIncludingDeleted(),app.state);};
 commit('NEVER');
 const hit = app.scene.getNonDeletedElement(input.hitId);
 const pointer={origin:input.down,originInGrid:input.down,lastCoords:input.down,withCmdOrCtrl:false,originalElements:new Map(structuredClone(input.elements).map(el=>[el.id,el])),hit:{element:hit,allHitElements:hit?[hit]:[],hasHitCommonBoundingBoxOfSelectedElements:input.selected.length>1,hasBeenDuplicated:false,wasAddedToSelection:false,cycleTarget:null},drag:{hasOccurred:false,offset:null,origin:input.down,lastOffset:{x:0,y:0},blockDragging:false},boxSelection:{hasOccurred:false},resize:{isResizing:false,handleType:false},eventListeners:{}};
 const event=p=>({type:'pointerup',pointerId:1,pointerType:'mouse',clientX:p.x,clientY:p.y,shiftKey:!!p.shift,altKey:!!p.alt,ctrlKey:!!p.ctrl,metaKey:!!p.ctrl});
 const snapshots=[];
 for(const p of input.moves){
  app.selectionTool.handleSelectionDragOnPointerMove(event(p),pointer,p,app.scene.getNonDeletedElementsMap());
  snapshots.push(structuredClone(app.scene.getElementsIncludingDeleted()));
 }
 app.onPointerUpFromPointerDownHandler(pointer)(event(input.up??input.moves.at(-1)));
 snapshots.push(structuredClone(app.scene.getElementsIncludingDeleted()));
 commit('IMMEDIATELY');
 const apply=result=>{
  if(!result)return null;
  app.scene.replaceAllElements(result[0]);app.state=result[1];commit('NEVER');
  return structuredClone(app.scene.getElementsIncludingDeleted());
 };
 const undone=apply(history.undo(app.scene.getElementsMapIncludingDeleted(),app.state));
 const redone=apply(history.redo(app.scene.getElementsMapIncludingDeleted(),app.state));
 return {snapshots,undone,redone};
});
console.log(JSON.stringify(output));process.exit(0);
`;

function content(elements: readonly ExcalidrawElement[]) {
  return elements.filter(element => !element.isDeleted).map(({ version, versionNonce, updated, ...element }) => element);
}

async function setup(elements: Record<string, unknown>[], selected: string[], gridSize?: number, files?: Record<string, unknown>) {
  const store = new DocumentStore(parseDocument({ type: "excalidraw", version: 2, source: "selection-drag-test", extension: { retained: true }, appState: {}, elements, files }));
  await store.execute("select", { ids: selected });
  if (gridSize) await store.execute("set_viewport", { gridSize });
  return store;
}

const box = (id: string, x = 13, y = 17) => ({ id, type: "rectangle", x, y, width: 80, height: 80, backgroundColor: "#ffffff", customData: { retained: id } });

test("selection drag uses actual App axis locking, grid placement, simultaneous binding updates and frame policy", async () => {
  type Fixture = { name: string; elements: Record<string, unknown>[]; selected: string[]; down?: { x: number; y: number }; up?: { x: number; y: number }; hitId?: string; gridSize?: number; editingGroupId?: string; croppingElementId?: string; files?: Record<string, unknown>; images?: Record<string, { width: number; height: number }>; moves: { x: number; y: number; ctrl?: boolean; shift?: boolean }[] };
  const fixtures: Fixture[] = [
    { name: "horizontal Shift", elements: [box("a")], selected: ["a"], moves: [{ x: 97, y: 65, shift: true }] },
    { name: "vertical Shift", elements: [box("a")], selected: ["a"], moves: [{ x: 65, y: 117, shift: true }] },
    { name: "release uses last movement", elements: [box("a")], selected: ["a"], moves: [{ x: 80, y: 90 }], up: { x: 100, y: 100 } },
    { name: "grid and Ctrl bypass", elements: [box("a")], selected: ["a"], gridSize: 20, moves: [{ x: 67, y: 69 }, { x: 71, y: 77, ctrl: true }] },
    { name: "group grid", elements: [{ ...box("a"), groupIds: ["g"] }, { ...box("b", 163, 27), groupIds: ["g"] }], selected: ["a", "b"], gridSize: 20, moves: [{ x: 67, y: 69 }] },
    { name: "frame contents", elements: [box("a"), { ...box("b", 200, 200), frameId: "f" }, { id: "f", type: "frame", x: 150, y: 150, width: 200, height: 200 }], selected: ["f"], hitId: "f", down: { x: 150, y: 230 }, moves: [{ x: 183, y: 259, shift: true }] },
    { name: "locked frame excluded", elements: [box("a"), { id: "f", type: "frame", x: 200, y: 0, width: 300, height: 300, locked: true }], selected: ["a"], moves: [{ x: 270, y: 100 }] },
    { name: "occluded frame excluded", elements: [box("a"), { id: "f", type: "frame", x: 200, y: 0, width: 300, height: 300 }, { ...box("cover", 200, 0), width: 300, height: 300 }], selected: ["a"], moves: [{ x: 270, y: 100 }] },
    { name: "nested group exits frame", elements: [{ ...box("a"), groupIds: ["inner", "outer"], frameId: "f" }, { ...box("b", 113, 17), groupIds: ["inner", "outer"], frameId: "f" }, { id: "f", type: "frame", x: 0, y: 0, width: 200, height: 200 }], selected: ["a"], editingGroupId: "inner", moves: [{ x: 370, y: 300 }] },
  ];
  for (const elbowed of [false, true]) {
    const seed = new DocumentStore();
    try {
      await seed.execute("create_elements", { elements: [box("a"), box("b", 313)] });
      const { arrowId } = await seed.execute("connect", { fromId: "a", toId: "b", elbowed, label: "Bound label" }) as { arrowId: string };
      for (const selection of ["all", "nodes", "arrow"]) {
        fixtures.push({ name: `${elbowed ? "elbow" : "straight"} ${selection}`, elements: seed.document.elements.map(element => ({ ...element })), selected: selection === "all" ? ["a", "b", arrowId] : selection === "nodes" ? ["a", "b"] : [arrowId],
          down: selection === "arrow" ? { x: 130, y: 57 } : { x: 53, y: 57 }, hitId: selection === "arrow" ? arrowId : "a", moves: selection === "arrow" ? [{ x: 200, y: 137 }] : [{ x: 83, y: 87 }] });
      }
    } finally { seed.dispose(); }
  }
  const png = createNativeCanvas(200, 160).toDataURL("image/png");
  for (const angle of [0, Math.PI / 4]) for (const scale of [[1, 1], [-1, 1]]) fixtures.push({ name: `crop ${angle} ${scale[0]}`, selected: ["image"], hitId: "image", croppingElementId: "image",
    elements: [{ id: "image", type: "image", x: 100, y: 100, width: 100, height: 80, angle, scale, fileId: "pixels", status: "saved", crop: { x: 50, y: 40, width: 100, height: 80, naturalWidth: 200, naturalHeight: 160 } }],
    files: { pixels: { id: "pixels", mimeType: "image/png", created: 1, dataURL: png } }, images: { pixels: { width: 200, height: 160 } },
    down: { x: 150, y: 140 }, moves: [{ x: 170, y: 150, shift: true }, { x: 500, y: 500 }, { x: 490, y: 490 }] });
  const stores: DocumentStore[] = [];
  try {
    for (const fixture of fixtures) {
      const store = await setup(fixture.elements, fixture.selected, fixture.gridSize, fixture.files);
      if (fixture.editingGroupId) store.document.appState = { ...store.document.appState, editingGroupId: fixture.editingGroupId };
      if (fixture.croppingElementId) store.document.appState = { ...store.document.appState, croppingElementId: fixture.croppingElementId };
      stores.push(store);
    }
    const inputs = fixtures.map((fixture, index) => {
      const store = stores[index]!;
      return { ...fixture, down: fixture.down ?? { x: 53, y: 57 }, hitId: fixture.hitId ?? "a", elements: store.document.elements,
        state: { ...getDefaultAppState(), ...store.document.appState, width: 1280, height: 800, offsetLeft: 0, offsetTop: 0, selectedElementIds: Object.fromEntries(fixture.selected.map(id => [id, true])) } };
    });
    const child = Bun.spawn([process.execPath, "--no-install", "-e", source], { cwd: fileURLToPath(new URL("../", import.meta.url)), env: process.env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    child.stdin.write(JSON.stringify(inputs)); child.stdin.end();
    const [status, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
    const expected = JSON.parse(stdout) as { snapshots: ExcalidrawElement[][]; undone: ExcalidrawElement[] | null; redone: ExcalidrawElement[] | null }[];
    for (const [index, input] of inputs.entries()) {
      const store = stores[index]!, before = content(store.document.elements);
      await store.execute("ui.pointer", { phase: "down", ...input.down });
      for (const [moveIndex, move] of input.moves.entries()) {
        await store.execute("ui.pointer", { phase: "move", ...move });
        expect({ name: input.name, elements: content(store.document.elements) }).toEqual({ name: input.name, elements: content(expected[index]!.snapshots[moveIndex]!) });
      }
      await store.execute("ui.pointer", { phase: "up", ...(input.up ?? input.moves.at(-1)!) });
      expect({ name: input.name, elements: content(store.document.elements) }).toEqual({ name: input.name, elements: content(expected[index]!.snapshots.at(-1)!) });
      expect(store.document.extension).toEqual({ retained: true });
      if (expected[index]!.undone) {
        await store.execute("undo"); expect(content(store.document.elements)).toEqual(content(expected[index]!.undone!));
        expect(content(store.document.elements)).toEqual(before);
        await store.execute("redo"); expect(content(store.document.elements)).toEqual(content(expected[index]!.redone!));
      } else expect(await store.execute("undo")).toMatchObject({ changed: false });
    }
  } finally { stores.forEach(store => store.dispose()); }
});

test("source drag failure and explicit cancellation restore all elements and preserve redo and ownership", async () => {
  const store = await setup([box("a"), box("b", 163)], ["a", "b"]);
  try {
    await store.execute("update_elements", { updates: [{ id: "a", fields: { x: 20 } }] });
    await store.execute("undo");
    const before = structuredClone(store.document.elements);
    await store.execute("ui.pointer", { phase: "down", x: 53, y: 57 }, { clientId: "owner" });
    await expect(store.execute("ui.pointer", { phase: "move", x: 97, y: 65 }, { clientId: "foreign" })).rejects.toMatchObject({ code: "BUSY" });
    await store.execute("ui.pointer", { phase: "move", x: 97, y: 65, shift: true }, { clientId: "owner" });
    await store.execute("cancel_gesture", {}, { clientId: "owner" });
    expect(store.document.elements).toEqual(before);
    await store.execute("ui.pointer", { phase: "down", x: 53, y: 57 }, { clientId: "owner" });
    const element = store.document.elements.find(element => element.id === "b")!;
    Reflect.set(element, "version", Number.MAX_SAFE_INTEGER);
    await expect(store.execute("ui.pointer", { phase: "move", x: 97, y: 65 }, { clientId: "owner" })).rejects.toThrow();
    expect(store.document.elements).toEqual(before);
    expect(store.hasPendingGesture).toBe(false);
    await store.execute("redo"); expect(store.document.elements.find(element => element.id === "a")?.x).toBe(20);
  } finally { store.dispose(); }
});

test("a completed drag back to its origin preserves redo and creates no content history", async () => {
  const store = await setup([box("a")], ["a"]);
  try {
    await store.execute("update_elements", { updates: [{ id: "a", fields: { strokeColor: "#ff0000" } }] });
    await store.execute("undo");
    const before = content(store.document.elements);
    await store.execute("ui.pointer", { phase: "down", x: 53, y: 57 });
    await store.execute("ui.pointer", { phase: "move", x: 93, y: 87 });
    await store.execute("ui.pointer", { phase: "move", x: 53, y: 57 });
    await store.execute("ui.pointer", { phase: "up", x: 53, y: 57 });
    expect(content(store.document.elements)).toEqual(before); expect(store.dirty).toBe(false);
    expect(await store.execute("undo")).toMatchObject({ changed: false });
    expect(await store.execute("redo")).toMatchObject({ changed: true });
    expect(store.document.elements[0]?.strokeColor).toBe("#ff0000");
  } finally { store.dispose(); }
});
