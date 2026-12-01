import { expect, spyOn, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { getDefaultAppState, Scene, type AppState, type ExcalidrawElement } from "../engine/upstream";
import type { Params } from "../engine/protocol";
import { generateFreehandLifecycle } from "../scripts/freehand-lifecycle";

// This imports the actual App, not the generated production branches. Each move is
// flushed separately, so both hosts receive the same delivered sample schedule.
const sourceOracle = String.raw`
import { parseHTML } from 'linkedom';
import App from '@excalidraw/excalidraw/components/App';
import { DEFAULT_UI_OPTIONS, DEFAULT_IMAGE_OPTIONS } from '@excalidraw/excalidraw/appState';
import { History } from '@excalidraw/history';
import { createNativeCanvas, renderEnvironment, getDefaultAppState } from './engine/upstream';
const inputs = JSON.parse(await Bun.stdin.text());
const { document, window } = parseHTML('<html><body><canvas></canvas></body></html>');
let frameId=0;
Object.assign(window, { innerWidth:1280, innerHeight:800, devicePixelRatio:1, requestAnimationFrame:()=>++frameId, cancelAnimationFrame(){} });
document.getSelection = () => null;
const create = document.createElement.bind(document);
document.createElement = (name,...args) => name === 'canvas' ? createNativeCanvas() : create(name,...args);
Object.defineProperty(globalThis,'document',{value:document,configurable:true});
const output = [];
for (const input of inputs) {
 const app = new App({ownerDocument:document,renderEnvironment:renderEnvironment(),UIOptions:DEFAULT_UI_OPTIONS,imageOptions:DEFAULT_IMAGE_OPTIONS,detectScroll:false,handleKeyboardGlobally:false,isCollaborating:false,aiEnabled:false});
 let updates=null;
 const applyState=(update,callback)=>{app.state={...app.state,...(typeof update==='function'?update(app.state,app.props):update)};callback?.();};
 app.setState = (update,callback) => {if(updates)updates.push([update,callback]);else applyState(update,callback);};
 app.state={...getDefaultAppState(),...input.state};
 app.scene.replaceAllElements(structuredClone(input.elements));
 app.visibleElements=app.scene.getNonDeletedElements();
 const store=app.store, history=new History(store);
 store.onDurableIncrementEmitter.on(increment=>history.record(increment.delta));
 const commit=action=>{store.scheduleAction(action);store.commit(app.scene.getElementsMapIncludingDeleted(),app.state);};
 commit('NEVER');
 let pointer;
 app.onPointerDownEmitter.on((_tool,state)=>{pointer=state;});
 const target=document.querySelector('canvas');
 // One DOM device retains its pointer ID. Wire IDs are per-contact generations,
 // deliberately distinct from the device ID so late transport events retire.
 const event=p=>({type:'pointer'+p.phase,pointerId:1,pointerType:p.pointerType??'mouse',clientX:p.x,clientY:p.y,pressure:p.pressure??0.5,button:p.button??0,buttons:p.phase==='up'?0:1,timeStamp:p.timeStamp??0,shiftKey:!!p.shift,altKey:!!p.alt,ctrlKey:!!p.ctrl,metaKey:!!p.ctrl,target,currentTarget:target,preventDefault(){},stopPropagation(){}});
 const snapshots=[];
 const snapshot=()=>({elements:structuredClone(app.scene.getElementsIncludingDeleted()),state:{penDetected:app.state.penDetected,penMode:app.state.penMode,currentItemStrokeVariability:app.state.currentItemStrokeVariability,lastPointerDownWith:app.state.lastPointerDownWith,newElement:app.state.newElement?.id??null,cursorButton:app.state.cursorButton,selectedElementIds:app.state.selectedElementIds,selectedGroupIds:app.state.selectedGroupIds,editingGroupId:app.state.editingGroupId,activeEmbeddable:app.state.activeEmbeddable,showHyperlinkPopup:app.state.showHyperlinkPopup,croppingElementId:app.state.croppingElementId,activeTool:app.state.activeTool.type}});
 for (const p of input.events) {
  if(p.viewportUpdate)app.state={...app.state,...p.viewportUpdate,zoom:{value:p.viewportUpdate.zoom??app.state.zoom.value}};
  updates=[];
  if (p.phase==='cleanup') app.maybeCleanupAfterMissingPointerUp(null);
  else if(p.phase==='key'){
   const input=p.input;
   const key={type:input.phase==='up'?'keyup':'keydown',key:input.key,code:input.key,ctrlKey:!!input.ctrl,metaKey:!!input.ctrl,shiftKey:!!input.shift,altKey:!!input.alt,repeat:false,target,preventDefault(){},stopPropagation(){}};
   if(input.phase==='up')app.onKeyUp(key);else app.onKeyDown(key);
  }
  else {
   const native=event(p), react={...native,nativeEvent:native};
   if(p.phase==='down') app.handleCanvasPointerDown(react);
   else if(p.phase==='move'){pointer.eventListeners.onMove(native);pointer.eventListeners.onMove.flush();}
   else if(p.phase==='cancel') app.handleCanvasPointerCancel(react);
   else pointer.eventListeners.onUp(native);
  }
  const pending=updates;updates=null;
  for(const [update,callback] of pending)applyState(update,callback);
  store.commit(app.scene.getElementsMapIncludingDeleted(),app.state);
  snapshots.push(snapshot());
 }
 const apply=result=>{
  if(!result)return null;
  app.scene.replaceAllElements(result[0]);app.state=result[1];commit('NEVER');
  return structuredClone(app.scene.getElementsIncludingDeleted());
 };
 const undone=apply(history.undo(app.scene.getElementsMapIncludingDeleted(),app.state));
 const redone=apply(history.redo(app.scene.getElementsMapIncludingDeleted(),app.state));
 output.push({snapshots,undone,redone});
}
console.log(JSON.stringify(output));process.exit(0);
`;

type Pointer = Params<"ui.pointer">;
type Fixture = { name: string; events: (Pointer | { phase: "cleanup" } | { phase: "key"; input: Params<"ui.key"> })[]; state?: Record<string, unknown>; elements?: Record<string, unknown>[]; viewport?: Params<"set_viewport">;
  viewChanges?: Record<number, Pick<Params<"set_viewport">, "zoom" | "scrollX" | "scrollY">> };
type SourceSnapshot = { elements: ExcalidrawElement[]; state: Pick<AppState, "penDetected" | "penMode" | "currentItemStrokeVariability" | "lastPointerDownWith" | "cursorButton" | "selectedElementIds" | "selectedGroupIds" | "editingGroupId" | "activeEmbeddable" | "showHyperlinkPopup" | "croppingElementId"> & { newElement: string | null; activeTool: string } };
type SourceResult = { snapshots: SourceSnapshot[]; undone: ExcalidrawElement[] | null; redone: ExcalidrawElement[] | null };
const owner = { clientId: "pen-source" };
const replacementContact: Fixture = { name: "replaced contact", events: [
  { phase: "down", x: 13, y: 17, pointerType: "pen", pointerId: 10, pressure: .2 },
  { phase: "move", x: 90, y: 50, pointerType: "pen", pointerId: 10, pressure: .9 },
  { phase: "down", x: 300, y: 300, pointerType: "pen", pointerId: 11, pressure: .6 },
  { phase: "up", x: 450, y: 350, pointerType: "pen", pointerId: 11, pressure: .1 },
] };

function content(elements: readonly ExcalidrawElement[]) {
  return elements.filter(element => !element.isDeleted).map(({ id, seed, versionNonce, updated, created, version, index, ...element }) => ({ ...Object.fromEntries(Object.entries(element).filter(([, value]) => value !== undefined)), id: element.type === "freedraw" ? "stroke" : id }));
}
async function setup(fixture: Fixture) {
  const store = new DocumentStore(parseDocument({ type: "excalidraw", version: 2, appState: fixture.state ?? {}, elements: fixture.elements ?? [], files: {}, retained: { value: 1 } }));
  await store.execute("set_tool", { tool: "freedraw" }, owner);
  if (fixture.viewport) await store.execute("set_viewport", fixture.viewport, owner);
  return store;
}
function sourceState(store: DocumentStore) {
  return { ...getDefaultAppState(), ...store.document.appState, width: store.ui.width, height: store.ui.height, offsetLeft: 0, offsetTop: 0,
    activeTool: { ...getDefaultAppState().activeTool, type: "freedraw", locked: store.ui.toolLocked }, selectedElementIds: Object.fromEntries(store.ui.selectedIds.map(id => [id, true])),
    zoom: { value: store.ui.zoom }, scrollX: store.ui.scrollX, scrollY: store.ui.scrollY,
    gridModeEnabled: store.ui.gridSize !== null, gridSize: store.ui.gridSize ?? 20, currentItemStrokeWidthKey: "medium", currentItemFillStyle: store.ui.style.fillStyle };
}
async function oracle(fixtures: Fixture[], stores: DocumentStore[]) {
  const inputs = fixtures.map((fixture, index) => {
    const store = stores[index]!;
    let view = { zoom: store.ui.zoom, scrollX: store.ui.scrollX, scrollY: store.ui.scrollY };
    return { elements: store.document.elements, state: sourceState(store), events: fixture.events.map((event, step) => {
      const viewportUpdate = fixture.viewChanges?.[step];
      view = { ...view, ...viewportUpdate };
      return event.phase === "cleanup" || event.phase === "key" || event.coordinateSpace === "viewport" ? { ...event, viewportUpdate }
        : { ...event, viewportUpdate, x: (event.x + view.scrollX) * view.zoom, y: (event.y + view.scrollY) * view.zoom };
    }) };
  });
  const child = Bun.spawn([process.execPath, "--no-install", "-e", sourceOracle], { cwd: fileURLToPath(new URL("../", import.meta.url)), env: process.env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  child.stdin.write(JSON.stringify(inputs)); child.stdin.end();
  const [status, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
  return JSON.parse(stdout) as SourceResult[];
}

test("single-contact samples and release match the actual pinned App, including first pen, pressure mode and dots", async () => {
  const fixtures: Fixture[] = [];
  for (const pointerType of [undefined, "mouse", "pen"] as const) for (const pressure of [undefined, 0, .5, 1]) {
    fixtures.push({ name: `${pointerType ?? "default mouse"} pressure ${pressure}`, events: [
      { phase: "down", x: 13, y: 17, pointerType, pressure },
      { phase: "move", x: 13, y: 17, pointerType, pressure: .9 },
      { phase: "move", x: 30, y: 45, pointerType, pressure: .25 },
      { phase: "move", x: 30, y: 45, pointerType, pressure: 0 },
      { phase: "move", x: 65, y: 21, pointerType, pressure: 1 },
      { phase: "up", x: 65, y: 21, pointerType, pressure: .7 },
    ] });
  }
  for (const pointerType of ["mouse", "pen"] as const) fixtures.push({ name: `dot ${pointerType}`, events: [
    { phase: "down", x: 13, y: 17, pointerType, pressure: 0 }, { phase: "up", x: 13, y: 17, pointerType, pressure: 0 },
  ] });
  fixtures.push({ name: "already detected pen preserves chosen constant width", state: { penDetected: true, currentItemStrokeVariability: "constant" }, events: [
    { phase: "down", x: 3, y: 7, pointerType: "pen", pressure: .2 }, { phase: "up", x: 17, y: 27, pointerType: "pen", pressure: .8 },
  ] });
  for (const coordinateSpace of ["scene", "viewport"] as const) fixtures.push({ name: `grid bypass and zoom/pan ${coordinateSpace}`, viewport: { zoom: 2, scrollX: 30, scrollY: -20, gridSize: 20 }, events: [
    { phase: "down", x: 13, y: 17, pointerType: "pen", coordinateSpace, pressure: .25 },
    { phase: "move", x: 77, y: 51, pointerType: "pen", coordinateSpace, pressure: .5, shift: true, alt: true },
    { phase: "up", x: 115, y: 77, pointerType: "pen", coordinateSpace, pressure: 1, ctrl: true },
  ] });
  fixtures.push({ name: "frame insertion remains anchored at source down frame", elements: [
    { id: "frame", type: "frame", x: 0, y: 0, width: 200, height: 200 },
  ], events: [{ phase: "down", x: 13, y: 17 }, { phase: "move", x: 350, y: 200 }, { phase: "up", x: 450, y: 250 }] });
  fixtures.push({ name: "actual finalize closes a freehand loop", events: [
    { phase: "down", x: 10, y: 10 }, { phase: "move", x: 70, y: 10 }, { phase: "move", x: 70, y: 70 },
    { phase: "move", x: 10, y: 70 }, { phase: "up", x: 12, y: 12 },
  ] });
  fixtures.push({ name: "viewport samples use current zoom and pan during a contact", viewChanges: { 2: { zoom: 2, scrollX: 30, scrollY: -20 } }, events: [
    { phase: "down", x: 13, y: 17, pointerType: "pen", coordinateSpace: "viewport", pressure: .2 },
    { phase: "move", x: 113, y: 67, pointerType: "pen", coordinateSpace: "viewport", pressure: .8 },
    { phase: "move", x: 213, y: 117, pointerType: "pen", coordinateSpace: "viewport", pressure: .5 },
    { phase: "up", x: 250, y: 170, pointerType: "pen", coordinateSpace: "viewport", pressure: .1 },
  ] });
  const stores = await Promise.all(fixtures.map(setup));
  try {
    const expected = await oracle(fixtures, stores);
    for (const [index, fixture] of fixtures.entries()) {
      const store = stores[index]!;
      for (const [step, event] of fixture.events.entries()) {
        if (fixture.viewChanges?.[step]) await store.execute("set_viewport", fixture.viewChanges[step], owner);
        if (event.phase === "cleanup") await store.releaseClient(owner.clientId); else await store.execute("ui.pointer", event, owner);
        const source = expected[index]!.snapshots[step]!;
        expect({ name: fixture.name, step, elements: content(store.document.elements) }).toEqual({ name: fixture.name, step, elements: content(source.elements) });
        expect(store.document.appState.penDetected ?? false).toBe(source.state.penDetected);
        expect(store.document.appState.currentItemStrokeVariability).toBe(source.state.currentItemStrokeVariability);
        expect(store.document.appState.cursorButton).toBe(source.state.cursorButton);
        expect(store.ui.selectedIds).toEqual(Object.keys(source.state.selectedElementIds));
        expect(store.document.elements.filter(element => element.type === "freedraw").map(element => element.version))
          .toEqual(source.elements.filter(element => element.type === "freedraw").map(element => element.version));
      }
      const released = content(store.document.elements);
      await store.execute("undo", {}, owner);
      expect(content(store.document.elements)).toEqual(content(expected[index]!.undone!));
      await store.execute("redo", {}, owner);
      expect(content(store.document.elements)).toEqual(content(expected[index]!.redone!));
      expect(content(store.document.elements)).toEqual(released);
    }
  } finally { stores.forEach(store => store.dispose()); }
});

test("freehand down clears an existing selection and its group state like the actual App", async () => {
  const fixtures: Fixture[] = [false, true].map(grouped => ({
    name: grouped ? "selected group" : "Pencil then Select All",
    elements: [{ id: "box", type: "rectangle", x: 10, y: 20, width: 100, height: 80, groupIds: grouped ? ["group"] : [] }],
    events: [
      { phase: "down", x: 300, y: 200, pointerType: "pen", pointerId: 1, pressure: .2 },
      { phase: "move", x: 340, y: 240, pointerType: "pen", pointerId: 1, pressure: .7 },
      { phase: "up", x: 400, y: 270, pointerType: "pen", pointerId: 1, pressure: .4 },
      { phase: "key", input: { key: "Delete", phase: "down" } },
    ],
  }));
  const stores = await Promise.all(fixtures.map(setup));
  try {
    for (const [index, store] of stores.entries()) {
      await store.execute("run_action", { name: "selectAll" }, owner);
      expect(store.ui.selectedIds).toEqual(["box"]);
      if (index === 1) store.document.appState = { ...store.document.appState, editingGroupId: "group", showHyperlinkPopup: "info" };
    }
    const expected = await oracle(fixtures, stores);
    for (const [index, fixture] of fixtures.entries()) {
      const store = stores[index]!;
      for (const [step, event] of fixture.events.entries()) {
        if (event.phase === "key") await store.execute("ui.key", event.input, owner);
        else await store.execute("ui.pointer", event, owner);
        const source = expected[index]!.snapshots[step]!;
        expect(content(store.document.elements)).toEqual(content(source.elements));
        expect(store.ui.selectedIds).toEqual(Object.keys(source.state.selectedElementIds));
        expect(store.ui.selectedGroupIds).toEqual(source.state.selectedGroupIds);
        expect(store.ui.editingGroupId).toBe(source.state.editingGroupId);
        for (const key of ["activeEmbeddable", "showHyperlinkPopup", "croppingElementId"] as const) {
          expect(store.document.appState[key]).toEqual(source.state[key]);
        }
      }
      expect(store.document.elements.filter(element => !element.isDeleted).map(element => element.type)).toEqual(["rectangle", "freedraw"]);
    }
  } finally { stores.forEach(store => store.dispose()); }
});

test("Escape during freehand matches the actual App and preserves the complete stroke until release", async () => {
  const fixture: Fixture = { name: "Escape mid-contact", events: [
    { phase: "down", x: 300, y: 200, pointerType: "pen", pointerId: 1, pressure: .2 },
    { phase: "move", x: 340, y: 240, pointerType: "pen", pointerId: 1, pressure: .7 },
    { phase: "key", input: { key: "Escape", phase: "down" } },
    { phase: "key", input: { key: "Escape", phase: "up" } },
    { phase: "move", x: 380, y: 260, pointerType: "pen", pointerId: 1, pressure: .9 },
    { phase: "up", x: 400, y: 270, pointerType: "pen", pointerId: 1, pressure: .4 },
  ] };
  const store = await setup(fixture);
  try {
    const [expected] = await oracle([fixture], [store]);
    for (const [step, event] of fixture.events.entries()) {
      if (event.phase === "key") {
        const before = structuredClone(store.document), revision = store.revision;
        expect(await store.execute("ui.key", event.input, owner)).toMatchObject({ handled: false, revision });
        expect(store.document).toEqual(before);
      } else await store.execute("ui.pointer", event, owner);
      const source = expected!.snapshots[step]!;
      expect(content(store.document.elements)).toEqual(content(source.elements));
      expect(store.ui.tool).toBe(source.state.activeTool);
      expect(store.hasPendingGesture).toBe(!!source.state.newElement);
    }
    expect(store.document.elements[0]).toMatchObject({ type: "freedraw", points: [[0, 0], [40, 40], [80, 60], [100, 70]] });
    await store.execute("undo", {}, owner); expect(content(store.document.elements)).toEqual(content(expected!.undone!));
    await store.execute("redo", {}, owner); expect(content(store.document.elements)).toEqual(content(expected!.redone!));
    const completed = content(store.document.elements);
    await store.execute("ui.pointer", { phase: "down", x: 500, y: 300, pointerType: "pen", pointerId: 2 }, owner);
    await store.execute("ui.pointer", { phase: "move", x: 550, y: 350, pointerType: "pen", pointerId: 2 }, owner);
    await store.execute("cancel_gesture", {}, owner);
    expect(store.hasPendingGesture).toBe(false); expect(content(store.document.elements)).toEqual(completed);
    await store.execute("undo", {}, owner); expect(content(store.document.elements)).toEqual(content(expected!.undone!));
  } finally { store.dispose(); }
});

test("actual App cancellation and missing-up cleanup commit the delivered terminal event, with one undo and redo", async () => {
  const down: Pointer = { phase: "down", x: 13, y: 17, pointerType: "pen", pointerId: 1, coordinateSpace: "viewport", pressure: .2 };
  const move: Pointer = { ...down, phase: "move", x: 180, y: 80, pressure: .8 };
  const fixtures: Fixture[] = [
    { name: "platform cancellation uses terminal pressure and position", events: [down, move, { ...move, phase: "cancel", x: 250, y: 100, pressure: .1 }] },
    { name: "owner disconnect replays original pointerdown", events: [down, move, { phase: "cleanup" }] },
    { name: "native focus-regain down-event cancel matches null cleanup", events: [down, move, { ...down, phase: "cancel" }] },
    { name: "canceled stationary dot", events: [down, { ...down, phase: "cancel" }] },
    { name: "cleanup converts original viewport coords with the current view", viewChanges: { 2: { zoom: 2, scrollX: 30, scrollY: -20 } }, events: [down, move, { phase: "cleanup" }] },
  ];
  const stores = await Promise.all(fixtures.map(setup));
  try {
    const expected = await oracle(fixtures, stores);
    for (const [index, fixture] of fixtures.entries()) {
      const store = stores[index]!;
      for (const [step, event] of fixture.events.entries()) {
        if (fixture.viewChanges?.[step]) await store.execute("set_viewport", fixture.viewChanges[step], owner);
        if (event.phase === "cleanup") await store.releaseClient(owner.clientId); else await store.execute("ui.pointer", event, owner);
        expect({ name: fixture.name, elements: content(store.document.elements) }).toEqual({ name: fixture.name, elements: content(expected[index]!.snapshots[step]!.elements) });
      }
      expect(store.hasPendingGesture).toBe(false);
      expect(content(store.document.elements)).toHaveLength(1);
      await store.execute("undo", {}, owner);
      expect(content(store.document.elements)).toEqual(content(expected[index]!.undone!));
      expect(await store.execute("undo", {}, owner)).toMatchObject({ changed: false });
      await store.execute("redo", {}, owner);
      expect(content(store.document.elements)).toEqual(content(expected[index]!.redone!));
    }
    expect(content(stores[1]!.document.elements)).toEqual(content(stores[2]!.document.elements));
  } finally { stores.forEach(store => store.dispose()); }
});

test("a new contact completes the missing release at its down event and the next pen uses the detected default", async () => {
  const store = await setup(replacementContact);
  try {
    const [expected] = await oracle([replacementContact], [store]);
    for (const [step, event] of replacementContact.events.entries()) {
      await store.execute("ui.pointer", event, owner);
      const source = expected!.snapshots[step]!;
      expect(content(store.document.elements)).toEqual(content(source.elements));
      expect(store.document.appState.currentItemStrokeVariability).toBe(source.state.currentItemStrokeVariability);
      expect(store.document.appState.penDetected).toBe(source.state.penDetected);
      expect(store.document.appState.cursorButton).toBe(source.state.cursorButton);
      expect(!!store.document.appState.newElement).toBe(!!source.state.newElement);
      expect(store.ui.tool).toBe(source.state.activeTool);
    }
  } finally { store.dispose(); }
});

test("native missed-up replacement retains per-contact atomic undo instead of the source event's captured orphan draft", async () => {
  const store = await setup(replacementContact);
  try {
    const [expected] = await oracle([replacementContact], [store]);
    for (const event of replacementContact.events) await store.execute("ui.pointer", event, owner);
    const completedFirst = content(store.document.elements.slice(0, 1));
    // Actual App Store commits after the replacement down, so its capture
    // contains both completed stroke 1 and the newly inserted stroke 2 draft.
    const sourceUndone = expected!.undone!.filter(element => !element.isDeleted);
    expect(sourceUndone).toHaveLength(2);
    expect(sourceUndone[1]).toMatchObject({ type: "freedraw", points: [[0, 0]], width: 0, height: 0 });
    await store.execute("undo", {}, owner);
    expect(content(store.document.elements)).toEqual(completedFirst);
    await store.execute("undo", {}, owner); expect(content(store.document.elements)).toEqual([]);
    expect(await store.execute("undo", {}, owner)).toMatchObject({ changed: false });
    await store.execute("redo", {}, owner); await store.execute("redo", {}, owner);
    expect(content(store.document.elements)).toEqual(content(expected!.redone!));
  } finally { store.dispose(); }
});

test("contact identities reject foreign injection and ignore stale samples, releases and cancellations without state changes", async () => {
  const store = await setup({ name: "identity", events: [] });
  const pen: Pointer = { phase: "down", x: 10, y: 20, pointerType: "pen", pointerId: 1, pressure: .3, coordinateSpace: "viewport" };
  try {
    await store.execute("ui.pointer", pen, owner);
    for (const phase of ["down", "move", "up", "cancel"] as const) await expect(store.execute("ui.pointer", { ...pen, phase }, { clientId: "foreign" })).rejects.toMatchObject({ code: "BUSY" });
    await store.execute("ui.pointer", { ...pen, phase: "move", x: 100 }, owner);
    const before = structuredClone(store.document), revision = store.revision;
    for (const event of [
      { ...pen, phase: "down" }, { ...pen, phase: "up", pointerId: 0 }, { ...pen, phase: "cancel", pointerId: 2 },
      { ...pen, phase: "move", pointerId: undefined }, { ...pen, phase: "up", pointerType: "mouse" },
    ]) expect(await store.execute("ui.pointer", event, owner)).toMatchObject({ ignored: true, revision });
    expect(store.document).toEqual(before);
    await store.execute("cancel_gesture", {}, owner);
    expect(store.hasPendingGesture).toBe(false); expect(content(store.document.elements)).toEqual([]);
    expect(await store.execute("undo", {}, owner)).toMatchObject({ changed: false });
    await store.execute("ui.pointer", { ...pen, pointerId: 2 }, owner);
    const second = structuredClone(store.document), secondRevision = store.revision;
    for (const phase of ["move", "up", "cancel", "down"] as const) expect(await store.execute("ui.pointer", { ...pen, phase }, owner)).toMatchObject({ ignored: true, revision: secondRevision });
    expect(store.document).toEqual(second);
    await store.execute("set_tool", { tool: "rectangle" }, owner);
    const ended = structuredClone(store.document), endedRevision = store.revision;
    for (const phase of ["move", "up", "cancel"] as const) expect(await store.execute("ui.pointer", { ...pen, pointerId: 2, phase }, owner)).toMatchObject({ ignored: true, revision: endedRevision });
    expect(await store.execute("ui.pointer_moves", { moves: [{ x: 10, y: 20, pointerType: "pen", pointerId: 2 }] }, owner)).toMatchObject({ ignored: true });
    expect(store.document).toEqual(ended);
  } finally { store.dispose(); }
});

test("pen wire validates safe contact IDs, finite samples, coordinate space and complete touch identity", async () => {
  const store = await setup({ name: "boundary", events: [] });
  try {
    const before = structuredClone(store.document), revision = store.revision;
    for (const invalid of [
      { pointerId: -1 }, { pointerId: .5 }, { pointerId: Number.MAX_SAFE_INTEGER + 1 }, { pointerId: Infinity },
      { pointerType: "stylus" }, { coordinateSpace: "screen" }, { pressure: -0.1 }, { pressure: 1.1 }, { x: Infinity },
    ]) await expect(store.execute("ui.pointer", { phase: "down", x: 1, y: 2, ...invalid }, owner)).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    await expect(store.execute("ui.pointer", { phase: "down", x: 1, y: 2, pointerType: "touch" }, owner)).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    expect(store.document).toEqual(before); expect(store.revision).toBe(revision);
  } finally { store.dispose(); }
});

test("pen chunks and single delivery both match the independent App schedule and reuse one Scene per chunk", async () => {
  const down: Pointer = { phase: "down", x: 13, y: 17, pointerType: "pen", pointerId: 1, coordinateSpace: "viewport", pressure: .2 };
  const moves = Array.from({ length: 141 }, (_, index) => ({ x: 13 + Math.floor(index / 3) * 7, y: 17 + Math.floor(index / 3) % 9 * 5,
    pointerType: "pen" as const, pointerId: 1, coordinateSpace: "viewport" as const, pressure: [0, .5, 1][index % 3], timeStamp: index * 2 }));
  const up: Pointer = { ...moves.at(-1)!, phase: "up", pressure: 0 };
  const fixture: Fixture = { name: "same delivered sample schedule", events: [down, ...moves.map(move => ({ ...move, phase: "move" as const })), up] };
  const individual = await setup(fixture), batched = await setup(fixture);
  try {
    const [expected] = await oracle([fixture], [individual]);
    await individual.execute("ui.pointer", down, owner); await batched.execute("ui.pointer", down, owner);
    for (let offset = 0; offset < moves.length; offset += 64) {
      const chunk = moves.slice(offset, offset + 64);
      for (const [index, move] of chunk.entries()) {
        await individual.execute("ui.pointer", { ...move, phase: "move" }, owner);
        expect(content(individual.document.elements)).toEqual(content(expected!.snapshots[1 + offset + index]!.elements));
      }
      const constructions = spyOn(Scene.prototype, "replaceAllElements");
      try {
        await batched.execute("ui.pointer_moves", { moves: chunk }, owner);
        expect(constructions).toHaveBeenCalledTimes(1);
      } finally { constructions.mockRestore(); }
      expect(content(batched.document.elements)).toEqual(content(expected!.snapshots[offset + chunk.length]!.elements));
      expect(batched.revision).toBe(individual.revision);
    }
    for (const store of [individual, batched]) {
      await store.execute("ui.pointer", up, owner);
      expect(content(store.document.elements)).toEqual(content(expected!.snapshots.at(-1)!.elements));
      await store.execute("undo", {}, owner); expect(content(store.document.elements)).toEqual(content(expected!.undone!));
      expect(await store.execute("undo", {}, owner)).toMatchObject({ changed: false });
      await store.execute("redo", {}, owner); expect(content(store.document.elements)).toEqual(content(expected!.redone!));
    }
  } finally { individual.dispose(); batched.dispose(); }
});

test("numeric failures during movement, release, cancel and disconnect roll back the entire stroke and preserve redo", async () => {
  for (const mode of ["move", "up", "cancel", "disconnect", "geometry", "conversion"] as const) {
    const store = await setup({ name: mode, events: [] });
    const down: Pointer = { phase: "down", x: 13, y: 17, pointerType: "pen", pointerId: 1, pressure: .2 };
    try {
      await store.execute("create_elements", { elements: [{ id: "redo", type: "rectangle", x: 10, y: 20, width: 30, height: 40 }] }, owner);
      await store.execute("undo", {}, owner);
      const before = structuredClone(store.document);
      await store.execute("ui.pointer", down, owner);
      await store.execute("ui.pointer_moves", { moves: [{ x: 70, y: 30, pointerType: "pen", pointerId: 1, pressure: .8 }] }, owner);
      const stroke = store.document.elements.find(element => element.type === "freedraw")!;
      if (mode === "geometry") {
        await store.execute("ui.pointer", { ...down, phase: "move", x: 1e308 }, owner);
        await expect(store.execute("ui.pointer", { ...down, phase: "move", x: -1e308 }, owner)).rejects.toMatchObject({ code: "INVALID_PARAMS" });
      } else if (mode === "conversion") {
        await store.execute("set_viewport", { zoom: .05 }, owner);
        await expect(store.execute("ui.pointer", { ...down, phase: "move", coordinateSpace: "viewport", x: Number.MAX_VALUE }, owner)).rejects.toMatchObject({ code: "INVALID_PARAMS" });
      } else {
        Reflect.set(stroke, "version", Number.MAX_SAFE_INTEGER);
        await expect(mode === "disconnect" ? store.releaseClient(owner.clientId) : store.execute("ui.pointer", { ...down, phase: mode, x: 110, y: 70, pressure: 1 }, owner))
          .rejects.toMatchObject({ code: "VERSION_EXHAUSTED" });
      }
      expect(store.hasPendingGesture).toBe(false);
      expect(store.document.elements).toEqual(before.elements);
      expect(store.document.retained).toEqual(before.retained);
      expect(store.dirty).toBe(false);
      expect(await store.execute("undo", {}, owner)).toMatchObject({ changed: false });
      expect(await store.execute("redo", {}, owner)).toMatchObject({ changed: true });
      expect(store.document.elements.find(element => element.id === "redo")?.isDeleted).toBe(false);
      const revision = store.revision;
      expect(await store.execute("ui.pointer", { ...down, phase: "cancel" }, owner)).toMatchObject({ ignored: true, revision });
    } finally { store.dispose(); }
  }
});

test("freehand build output is fresh and extraction rejects a changed source branch", async () => {
  const source = await Bun.file(new URL("../upstream/excalidraw/packages/excalidraw/components/App.tsx", import.meta.url)).text();
  expect(generateFreehandLifecycle(source)).toBe(await Bun.file(new URL("../engine/freehand-lifecycle.generated.ts", import.meta.url)).text());
  expect(() => generateFreehandLifecycle(source.replace("const simulatePressure = event.pressure === 0.5;", "const simulatePressure = true;"))).toThrow("source hash changed");
  expect(() => generateFreehandLifecycle(source.replace('if (newElement.type === "freedraw")', 'if (newElement.type === "rectangle")'))).toThrow("exactly one match");
});
