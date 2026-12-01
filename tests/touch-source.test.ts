import { expect, spyOn, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { getDefaultAppState, Scene, type AppState, type ExcalidrawElement } from "../engine/upstream";
import type { Params } from "../engine/protocol";
import { generateTouchLifecycle } from "../scripts/touch-lifecycle";

// Actual pinned App + Store + History, in a child with no native UI or file server.
// Its window listeners and nested batched setState queue are independent of the
// production extraction. Each pointer event and subsequent TouchEvent commits.
const sourceOracle = String.raw`
import { parseHTML } from 'linkedom';
import App from '@excalidraw/excalidraw/components/App';
import { DEFAULT_UI_OPTIONS, DEFAULT_IMAGE_OPTIONS } from '@excalidraw/excalidraw/appState';
import { History } from '@excalidraw/history';
import { createNativeCanvas, renderEnvironment, getDefaultAppState } from './engine/upstream';
const inputs=JSON.parse(await Bun.stdin.text());
const nativeSetTimeout=globalThis.setTimeout, nativeClearTimeout=globalThis.clearTimeout;
const {document,window}=parseHTML('<html><body><canvas></canvas></body></html>');
const listeners=new Map();let frameId=0;
void window.addEventListener;
Object.assign(window,{innerWidth:1280,innerHeight:800,devicePixelRatio:1,
 setTimeout:nativeSetTimeout,clearTimeout:nativeClearTimeout,
 requestAnimationFrame:()=>++frameId,cancelAnimationFrame(){},
 addEventListener(name,fn){const set=listeners.get(name)??new Set();set.add(fn);listeners.set(name,set);},
 removeEventListener(name,fn){listeners.get(name)?.delete(fn);}
});
document.getSelection=()=>null;
const create=document.createElement.bind(document);
document.createElement=(name,...args)=>name==='canvas'?createNativeCanvas():create(name,...args);
Object.defineProperty(globalThis,'document',{value:document,configurable:true});
const output=[];
for(const input of inputs){
 listeners.clear();App.resetTapTwice();
 const app=new App({ownerDocument:document,renderEnvironment:renderEnvironment(),UIOptions:DEFAULT_UI_OPTIONS,imageOptions:DEFAULT_IMAGE_OPTIONS,detectScroll:false,handleKeyboardGlobally:false,isCollaborating:false,aiEnabled:false});
 let updates=null;
 const flush=()=>{
  while(updates.length){
   const [update,callback]=updates.shift();
   const patch=typeof update==='function'?update(app.state,app.props):update;
   if(patch)app.state={...app.state,...patch};
   callback?.();
  }
  updates=null;
 };
 app.setState=(update,callback)=>{
  if(updates){updates.push([update,callback]);return;}
  updates=[[update,callback]];flush();
 };
 app.state={...getDefaultAppState(),...input.state};
 app.scene.replaceAllElements(structuredClone(input.elements));
 app.visibleElements=app.scene.getNonDeletedElements();
 const textEdits=[];let eventStep=-1;
 if(input.captureTextEdits)app.text.handleTextWysiwyg=(element,options)=>textEdits.push({step:eventStep,element:structuredClone(element),options});
 app.onTouchEnd({touches:[]});
 const store=app.store,history=new History(store);
 store.onDurableIncrementEmitter.on(increment=>history.record(increment.delta));
 const commit=()=>store.commit(app.scene.getElementsMapIncludingDeleted(),app.state);
 store.scheduleAction('NEVER');commit();
 const run=fn=>{updates=[];fn();flush();commit();};
 const target=document.querySelector('canvas'),contacts=new Map();
 const native=p=>({type:'pointer'+p.phase,pointerId:p.pointerId,pointerType:p.pointerType??'touch',clientX:p.x,clientY:p.y,pressure:p.pressure??.5,button:p.button??0,buttons:['up','cancel'].includes(p.phase)?0:1,timeStamp:p.timeStamp??0,shiftKey:!!p.shift,altKey:!!p.alt,ctrlKey:!!p.ctrl,metaKey:!!p.ctrl,target,currentTarget:target,preventDefault(){},stopPropagation(){}});
 const emit=(type,event)=>{for(const listener of [...listeners.get(type)??[]]){listener(event);listener.flush?.();}};
 const snapshot=()=>({elements:structuredClone(app.scene.getElementsIncludingDeleted()),laserPoints:app.laserTrails.localTrail.getCurrentTrail()?.originalPoints.map(([x,y])=>[x,y])??null,state:{zoom:app.state.zoom,scrollX:app.state.scrollX,scrollY:app.state.scrollY,penDetected:app.state.penDetected,penMode:app.state.penMode,currentItemStrokeVariability:app.state.currentItemStrokeVariability,lastPointerDownWith:app.state.lastPointerDownWith,newElement:app.state.newElement?.id??null,cursorButton:app.state.cursorButton,selectedElementIds:app.state.selectedElementIds,previousSelectedElementIds:app.state.previousSelectedElementIds,selectedGroupIds:app.state.selectedGroupIds,editingGroupId:app.state.editingGroupId,selectedLinearElement:app.state.selectedLinearElement,activeEmbeddable:app.state.activeEmbeddable,activeTool:app.state.activeTool.type},history:{undo:history.undoStack.length,redo:history.redoStack.length}});
 const snapshots=[],pointerBoundaries=[];
 for(const [step,p] of input.events.entries()){
  eventStep=step;
  if(p.viewportUpdate)app.state={...app.state,...p.viewportUpdate,zoom:{value:p.viewportUpdate.zoom??app.state.zoom.value}};
  if(p.phase==='cleanup')run(()=>app.maybeCleanupAfterMissingPointerUp(null));
  else if(p.phase==='key')run(()=>{
   const k=p.input,event={key:k.key==='space'?' ':k.key,code:k.key==='space'?'Space':k.key,target,shiftKey:!!k.shift,altKey:!!k.alt,ctrlKey:!!k.ctrl,metaKey:!!k.ctrl,preventDefault(){},stopPropagation(){}};
   if(k.phase==='up')app.onKeyUp(event);else app.onKeyDown(event);
  });
  else if(p.phase==='blur')run(()=>emit('blur',{}));
  else{
   const event=native(p),react={...event,nativeEvent:event};
   if(p.phase==='down')contacts.set(p.pointerId,event);
   if(p.phase==='move')contacts.set(p.pointerId,event);
   run(()=>{
    if(p.phase==='down')app.handleCanvasPointerDown(react);
    else if(p.phase==='move'){app.handleCanvasPointerMove(react);emit('pointermove',event);}
    else if(p.phase==='cancel')app.handleCanvasPointerCancel(react);
    else {app.handleCanvasPointerUp(react);emit('pointerup',event);}
   });
   pointerBoundaries.push(snapshot());
   if(['up','cancel'].includes(p.phase))contacts.delete(p.pointerId);
   const touches=[...contacts.values()].filter(event=>event.pointerType==='touch');
   if(event.pointerType==='touch'&&p.phase==='down')run(()=>app.onTouchStart({touches,preventDefault(){}}));
   if(event.pointerType==='touch'&&p.phase==='up')run(()=>app.onTouchEnd({touches}));
  }
  snapshots.push(snapshot());
 }
 const apply=result=>{if(!result)return null;app.scene.replaceAllElements(result[0]);app.state=result[1];store.scheduleAction('NEVER');commit();return structuredClone(app.scene.getElementsIncludingDeleted());};
 const undone=apply(history.undo(app.scene.getElementsMapIncludingDeleted(),app.state));
 const redone=apply(history.redo(app.scene.getElementsMapIncludingDeleted(),app.state));
 output.push({snapshots,pointerBoundaries,undone,redone,textEdits});
 app.maybeCleanupAfterMissingPointerUp(null);app.onTouchEnd({touches:[]});app.laserTrails.stop();app.viewport.destroy();app.resetShouldCacheIgnoreZoomDebounced.cancel();
}
console.log(JSON.stringify(output));process.exit(0);
`;

type Pointer = Params<"ui.pointer">;
type Fixture = { name: string; tool?: Params<"set_tool">["tool"]; state?: Partial<AppState>; elements?: Record<string, unknown>[]; selectedIds?: string[];
  viewport?: Params<"set_viewport">; events: (Pointer | { phase: "cleanup" } | { phase: "key"; input: Params<"ui.key"> })[]; captureTextEdits?: boolean;
  viewChanges?: Record<number, Pick<Params<"set_viewport">, "zoom" | "scrollX" | "scrollY">> };
type SourceState = Pick<AppState, "zoom" | "scrollX" | "scrollY" | "penDetected" | "penMode" | "currentItemStrokeVariability" | "lastPointerDownWith" | "cursorButton" | "selectedElementIds" | "previousSelectedElementIds" | "selectedGroupIds" | "editingGroupId" | "selectedLinearElement" | "activeEmbeddable"> & { newElement: string | null; activeTool: string };
type SourceSnapshot = { elements: ExcalidrawElement[]; laserPoints: [number, number][] | null; state: SourceState; history: { undo: number; redo: number } };
type SourceResult = { snapshots: SourceSnapshot[]; pointerBoundaries: SourceSnapshot[]; undone: ExcalidrawElement[] | null; redone: ExcalidrawElement[] | null; textEdits: { step: number; element: ExcalidrawElement; options: { isExistingElement: boolean } }[] };
const owner = { clientId: "touch-source" };
const touch = (phase: Pointer["phase"], pointerId: number, x: number, y = 100, extra: Partial<Pointer> = {}): Pointer => ({ phase, pointerId, pointerType: "touch", coordinateSpace: "viewport", x, y, ...extra });
function content(elements: readonly ExcalidrawElement[]) {
  return elements.filter(element => !element.isDeleted).map(({ id, seed, versionNonce, updated, created, version, index, ...element }) => ({ ...Object.fromEntries(Object.entries(element).filter(([, value]) => value !== undefined)), id: element.type === "freedraw" ? "stroke" : id }));
}
async function setup(fixture: Fixture) {
  const document = parseDocument({ type: "excalidraw", version: 2, source: "touch-fixture", elements: fixture.elements ?? [], appState: {}, files: {}, retained: { future: true } });
  const store = new DocumentStore(document);
  await store.execute("set_tool", { tool: fixture.tool ?? "selection" }, owner);
  if (fixture.viewport) await store.execute("set_viewport", fixture.viewport, owner);
  Object.assign(store.document.appState, fixture.state);
  if (fixture.selectedIds) await store.execute("select", { ids: fixture.selectedIds }, owner);
  return store;
}
async function oracle(fixtures: Fixture[], stores: DocumentStore[]) {
  const inputs = fixtures.map((fixture, index) => {
    const store = stores[index]!, defaults = getDefaultAppState();
    return { elements: store.document.elements, captureTextEdits: fixture.captureTextEdits, state: { ...defaults, ...store.document.appState,
      currentItemFillStyle: store.ui.style.fillStyle, currentItemStrokeWidthKey: "medium",
      width: store.ui.width, height: store.ui.height, offsetLeft: 0, offsetTop: 0, viewModeEnabled: store.ui.viewMode,
      zoom: { value: store.ui.zoom }, scrollX: store.ui.scrollX, scrollY: store.ui.scrollY,
      activeTool: { ...defaults.activeTool, type: store.ui.tool, locked: store.ui.toolLocked },
      selectedElementIds: Object.fromEntries(store.ui.selectedIds.map(id => [id, true])),
    }, events: fixture.events.map((event, step) => ({ ...event, viewportUpdate: fixture.viewChanges?.[step] })) };
  });
  const child = Bun.spawn([process.execPath, "--no-install", "-e", sourceOracle], { cwd: fileURLToPath(new URL("../", import.meta.url)), env: process.env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  child.stdin.write(JSON.stringify(inputs)); child.stdin.end();
  const [status, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
  return JSON.parse(stdout) as SourceResult[];
}
async function deliver(store: DocumentStore, fixture: Fixture, step: number) {
  if (fixture.viewChanges?.[step]) await store.execute("set_viewport", fixture.viewChanges[step], owner);
  const event = fixture.events[step]!;
  if (event.phase === "cleanup") return store.releaseClient(owner.clientId);
  if (event.phase === "key") return store.execute("ui.key", event.input, owner);
  return store.execute("ui.pointer", event, owner);
}
function compare(store: DocumentStore, source: SourceSnapshot, name: string) {
  expect({ name, content: content(store.document.elements) }).toEqual({ name, content: content(source.elements) });
  expect({ zoom: store.ui.zoom, scrollX: store.ui.scrollX, scrollY: store.ui.scrollY }).toEqual({ zoom: source.state.zoom.value, scrollX: source.state.scrollX, scrollY: source.state.scrollY });
  expect(store.ui.selectedIds).toEqual(Object.keys(source.state.selectedElementIds).filter(id => source.state.selectedElementIds[id]));
}

test("actual App two-contact numbers, fractional viewport, scale clamps and penMode pan", async () => {
  const events = [touch("down", 1, 100), touch("down", 2, 300), touch("move", 2, 350), touch("move", 1, 150), touch("up", 2, 350), touch("up", 1, 150)];
  const fixtures: Fixture[] = [
    { name: "selection numeric", events },
    { name: "freedraw numeric", tool: "freedraw", events },
    { name: "penMode freehand keeps zoom", tool: "freedraw", state: { penMode: true }, events },
    { name: "penMode selection still zooms", state: { penMode: true }, events },
    { name: "fractional zoom and viewport change", viewport: { zoom: 1.333333, scrollX: 17.125, scrollY: -6.75, scale: 1.25 }, viewChanges: { 3: { zoom: .75, scrollX: 30.5, scrollY: -20.25 } }, events },
    { name: "clamp and round", events: [touch("down", 1, 100), touch("down", 2, 300), touch("move", 2, 9000, 250), touch("move", 2, 100.000001, 100), touch("up", 2, 100), touch("up", 1, 100)] },
  ];
  const stores = await Promise.all(fixtures.map(setup));
  try {
    const expected = await oracle(fixtures, stores);
    expect(expected[0]!.snapshots[2]!.state).toMatchObject({ zoom: { value: 1.25 }, scrollX: -5, scrollY: -20 });
    expect(expected[0]!.snapshots[3]!.state).toMatchObject({ zoom: { value: 1 }, scrollX: 95, scrollY: 0 });
    expect(expected[2]!.snapshots[2]!.state).toMatchObject({ zoom: { value: 1 }, scrollX: 50, scrollY: 0 });
    expect(expected[2]!.snapshots[3]!.state).toMatchObject({ zoom: { value: 1 }, scrollX: 100, scrollY: 0 });
    for (const [index, fixture] of fixtures.entries()) for (const step of fixture.events.keys()) {
      await deliver(stores[index]!, fixture, step); compare(stores[index]!, expected[index]!.snapshots[step]!, `${fixture.name}:${step}`);
    }
  } finally { stores.forEach(store => store.dispose()); }
});

test("single touch freehand geometry, pressure, dots, frame insertion and current-viewport conversion match App", async () => {
  const fixtures: Fixture[] = [
    { name: "default pressure and repeated samples", tool: "freedraw", events: [touch("down", 1, 13, 17), touch("move", 1, 13, 17), touch("move", 1, 77, 51), touch("move", 1, 77, 51), touch("up", 1, 115, 77, { pressure: .8 })] },
    { name: "dot", tool: "freedraw", events: [touch("down", 1, 13, 17), touch("up", 1, 13, 17)] },
    { name: "pressure and view change", tool: "freedraw", viewChanges: { 2: { zoom: 2, scrollX: 30, scrollY: -20 } }, events: [touch("down", 1, 13, 17, { pressure: .2 }), touch("move", 1, 113, 67, { pressure: .9 }), touch("move", 1, 213, 117, { pressure: .4 }), touch("up", 1, 250, 170, { pressure: 0 })] },
    { name: "down frame membership", tool: "freedraw", elements: [{ id: "frame", type: "frame", x: 0, y: 0, width: 200, height: 200 }], events: [touch("down", 1, 13, 17), touch("move", 1, 350, 200), touch("up", 1, 450, 250)] },
  ];
  const stores = await Promise.all(fixtures.map(setup));
  try {
    const expected = await oracle(fixtures, stores);
    for (const [index, fixture] of fixtures.entries()) {
      const store = stores[index]!;
      for (const step of fixture.events.keys()) { await deliver(store, fixture, step); compare(store, expected[index]!.snapshots[step]!, `${fixture.name}:${step}`); }
      await store.execute("undo", {}, owner); expect(content(store.document.elements)).toEqual(content(expected[index]!.undone!));
      await store.execute("redo", {}, owner); expect(content(store.document.elements)).toEqual(content(expected[index]!.redone!));
    }
  } finally { stores.forEach(store => store.dispose()); }
});

test("second-contact cleanup appends the terminal before the 8/9/10 spike threshold and captures only the source event boundary", async () => {
  const fixtures: Fixture[] = [];
  for (const points of [8, 9, 10]) for (const firstLift of [1, 2]) {
    const events = [touch("down", 1, 10, 20), ...Array.from({ length: points - 1 }, (_, index) => touch("move", 1, 20 + index * 10, 25 + index * 3)), touch("down", 2, 300, 200),
      touch("up", firstLift, firstLift === 1 ? 90 : 300, 200), touch("move", firstLift === 1 ? 2 : 1, 500, 250), touch("up", firstLift === 1 ? 2 : 1, 500, 250)];
    fixtures.push({ name: `${points} points, lift ${firstLift}`, tool: "freedraw", events });
  }
  for (const firstType of ["pen", "touch"] as const) fixtures.push({ name: `${firstType} first mixed`, tool: "freedraw", events: [
    touch("down", 1, 10, 20, { pointerType: firstType, pressure: .2 }), touch("move", 1, 80, 60, { pointerType: firstType, pressure: .7 }),
    touch("down", 2, 300, 200, { pointerType: firstType === "pen" ? "touch" : "pen", pressure: .5 }),
    touch("move", 2, 350, 220, { pointerType: firstType === "pen" ? "touch" : "pen" }),
    touch("up", firstType === "pen" ? 2 : 1, 300, 200),
    touch("up", firstType === "pen" ? 1 : 2, 80, 60, { pointerType: "pen" }),
  ] });
  const stores = await Promise.all(fixtures.map(setup));
  try {
    const expected = await oracle(fixtures, stores);
    for (const [index, fixture] of fixtures.entries()) {
      const store = stores[index]!;
      for (const step of fixture.events.keys()) {
        await deliver(store, fixture, step); compare(store, expected[index]!.snapshots[step]!, `${fixture.name}:${step}`);
      }
      const secondDown = fixture.events.findIndex((event, i) => i > 0 && event.phase === "down");
      const retained = expected[index]!.snapshots[secondDown]!.elements.filter(element => !element.isDeleted && element.type === "freedraw");
      if (index < 6) {
        if (fixture.name.startsWith("8 ")) expect(retained).toHaveLength(0);
        else expect(retained[0]).toMatchObject({ points: expect.arrayContaining([[290, 180]]) });
      }
      await store.execute("undo", {}, owner);
      expect(content(store.document.elements)).toEqual(content(expected[index]!.undone ?? expected[index]!.snapshots.at(-1)!.elements));
      expect(await store.execute("undo", {}, owner)).toMatchObject({ changed: false });
      if (expected[index]!.redone) { await store.execute("redo", {}, owner); expect(content(store.document.elements)).toEqual(content(expected[index]!.redone!)); }
    }
  } finally { stores.forEach(store => store.dispose()); }
});

test("actual TouchEvents clear and restore previous selection, groups and active embeds; cancel does not restore", async () => {
  const fixtures: Fixture[] = [];
  for (const grouped of [false, true]) for (const hit of [false, true]) for (const terminal of ["up", "cancel"] as const) {
    fixtures.push({ name: `${grouped ? "group" : "element"} ${hit ? "hit" : "empty"} ${terminal}`, selectedIds: ["box"],
      elements: [{ id: "box", type: "rectangle", x: 100, y: 100, width: 100, height: 80, groupIds: grouped ? ["g"] : [] }],
      state: { editingGroupId: grouped ? "g" : null, activeEmbeddable: { element: { id: "box" } as ExcalidrawElement, state: "active" } as AppState["activeEmbeddable"] },
      events: [touch("down", 1, hit ? 100 : 400, hit ? 140 : 300), touch("down", 2, 600, 300), touch(terminal, 2, 600, 300), touch("up", 1, 400, 300)] });
  }
  const stores = await Promise.all(fixtures.map(setup));
  try {
    const expected = await oracle(fixtures, stores);
    for (const [index, fixture] of fixtures.entries()) for (const step of fixture.events.keys()) {
      const store = stores[index]!; await deliver(store, fixture, step); const source = expected[index]!.snapshots[step]!;
      compare(store, source, `${fixture.name}:${step}`);
      expect({ name: `${fixture.name}:${step}`, previous: store.document.appState.previousSelectedElementIds ?? {} }).toEqual({ name: `${fixture.name}:${step}`, previous: source.state.previousSelectedElementIds });
      expect(store.document.appState.selectedGroupIds ?? {}).toEqual(source.state.selectedGroupIds);
      expect(store.document.appState.editingGroupId ?? null).toBe(source.state.editingGroupId);
      expect(store.document.appState.activeEmbeddable ?? null).toEqual(source.state.activeEmbeddable);
    }
  } finally { stores.forEach(store => store.dispose()); }
});

test("hand and view-mode single-contact pan transition to source pinch; third contacts and coincident pairs keep literal source baselines", async () => {
  const pan = [touch("down", 1, 100), touch("move", 1, 150, 125), touch("down", 2, 350, 125), touch("move", 2, 400, 150), touch("up", 1, 150, 125), touch("move", 2, 450, 200), touch("up", 2, 450, 200)];
  const fixtures: Fixture[] = [{ name: "hand", tool: "hand", events: pan }, { name: "view mode", state: { viewModeEnabled: true }, events: pan }];
  for (const moveThird of [false, true]) fixtures.push({ name: `third contact moves ${moveThird}`, events: [touch("down", 1, 100), touch("down", 2, 300), touch("down", 3, 500),
    ...(moveThird ? [touch("move", 3, 550)] : []), touch("up", 3, 550), touch("move", 2, 350), touch("up", 2, 350), touch("down", 4, 300), touch("move", 4, 350), touch("up", 1, 100), touch("up", 4, 350)] });
  fixtures.push({ name: "coincident", events: [touch("down", 1, 100), touch("down", 2, 100), touch("move", 2, 300), touch("up", 1, 100), touch("up", 2, 300)] });
  const stores = await Promise.all(fixtures.map(setup));
  try {
    for (const [index, fixture] of fixtures.entries()) if (fixture.state?.viewModeEnabled) await stores[index]!.execute("set_interface", { viewMode: true }, owner);
    const expected = await oracle(fixtures, stores);
    for (const [index, fixture] of fixtures.entries()) for (const step of fixture.events.keys()) {
      await deliver(stores[index]!, fixture, step); compare(stores[index]!, expected[index]!.snapshots[step]!, `${fixture.name}:${step}`);
    }
    expect(stores[2]!.ui.zoom).not.toBe(stores[3]!.ui.zoom);
    expect(stores[4]!.ui.zoom).toBe(1);
  } finally { stores.forEach(store => store.dispose()); }
});

test("navigation and removed incidental strokes preserve saved content, dirty state and an existing redo branch", async () => {
  for (const tool of ["selection", "freedraw", "hand"] as const) {
    const fixture: Fixture = { name: tool, tool, events: [] }, store = await setup(fixture);
    try {
      await store.execute("create_elements", { elements: [{ id: "redo", type: "rectangle", x: 10, y: 20, width: 30, height: 40 }] }, owner);
      await store.execute("undo", {}, owner);
      const before = content(store.document.elements);
      expect(store.dirty).toBe(false);
      for (const event of [touch("down", 1, 100), touch("down", 2, 300), touch("move", 2, 350), touch("move", 1, 150), touch("up", 2, 350), touch("up", 1, 150)]) await store.execute("ui.pointer", event, owner);
      expect(content(store.document.elements)).toEqual(before); expect(store.dirty).toBe(false);
      expect(await store.execute("undo", {}, owner)).toMatchObject({ changed: false });
      expect(await store.execute("redo", {}, owner)).toMatchObject({ changed: true });
      expect(store.document.elements.find(element => element.id === "redo")?.isDeleted).toBe(false);
      expect(store.document.retained).toEqual({ future: true });
    } finally { store.dispose(); }
  }
});

test("whole contact session lease, stale generations, semantic retirement, focus cleanup and explicit rollback preserve viewport", async () => {
  const store = await setup({ name: "lease", tool: "freedraw", state: { penMode: true }, events: [] });
  try {
    await store.execute("ui.pointer", touch("down", 1, 100), owner);
    expect(store.hasPendingGesture).toBe(false);
    for (const phase of ["down", "move", "up", "cancel"] as const) await expect(store.execute("ui.pointer", touch(phase, 1, 100), { clientId: "foreign" })).rejects.toMatchObject({ code: "BUSY" });
    await expect(store.execute("cancel_gesture", {}, { clientId: "foreign" })).rejects.toMatchObject({ code: "BUSY" });
    await store.execute("ui.pointer", touch("down", 2, 300), owner);
    await store.execute("ui.pointer_moves", { moves: [touch("move", 2, 350), touch("move", 1, 150)].map(({ phase, ...sample }) => sample) }, owner);
    expect(store.ui.scrollX).toBe(100);
    const revision = store.revision, before = structuredClone(store.document);
    for (const event of [touch("down", 1, 90), touch("move", 3, 700), touch("cancel", 3, 700), touch("move", 1, 700, 100, { pointerType: "pen" })]) expect(await store.execute("ui.pointer", event, owner)).toMatchObject({ ignored: true, revision });
    expect(store.document).toEqual(before);
    await store.execute("get_scene", {}, owner); await store.execute("get_selection", {}, owner); await store.execute("set_viewport", { width: 1100, height: 700, scale: 1.25 }, owner);
    await store.execute("ui.pointer", touch("move", 1, 200), owner); expect(store.ui.scrollX).toBe(150);
    const viewport = { zoom: store.ui.zoom, scrollX: store.ui.scrollX, scrollY: store.ui.scrollY };
    await store.execute("cancel_gesture", {}, owner);
    expect({ zoom: store.ui.zoom, scrollX: store.ui.scrollX, scrollY: store.ui.scrollY }).toEqual(viewport);
    const retired = store.revision;
    for (const phase of ["down", "move", "up", "cancel"] as const) expect(await store.execute("ui.pointer", touch(phase, 2, 700), owner)).toMatchObject({ ignored: true, revision: retired });
    expect(await store.execute("ui.pointer_moves", { moves: [{ x: 50, y: 50, pointerType: "touch", pointerId: 1 }] }, owner)).toMatchObject({ ignored: true, revision: retired });
    await store.execute("ui.pointer", touch("down", 3, 100), owner); await store.execute("set_tool", { tool: "hand" }, owner);
    expect(await store.execute("ui.pointer", touch("move", 3, 800), owner)).toMatchObject({ ignored: true });
    await store.execute("ui.pointer", touch("down", 4, 100), owner); await store.execute("ui.pointer", touch("move", 4, 200), owner);
    const releaseView = store.ui.scrollX;
    await store.releaseClient(owner.clientId); expect(store.ui.scrollX).toBe(releaseView);
    expect(await store.execute("ui.pointer", touch("up", 4, 800), owner)).toMatchObject({ ignored: true });
  } finally { store.dispose(); }
  const fixture: Fixture = { name: "focus cleanup", tool: "freedraw", events: [touch("down", 1, 10, 20), touch("move", 1, 150, 70), { phase: "cleanup" }] };
  const cleanup = await setup(fixture), canceled = await setup(fixture);
  try {
    const [expected] = await oracle([fixture], [cleanup]);
    for (const step of fixture.events.keys()) await deliver(cleanup, fixture, step);
    for (const event of [touch("down", 1, 10, 20), touch("move", 1, 150, 70), touch("cancel", 1, 10, 20)]) await canceled.execute("ui.pointer", event, owner);
    expect(content(cleanup.document.elements)).toEqual(content(expected!.snapshots.at(-1)!.elements));
    expect(content(canceled.document.elements)).toEqual(content(cleanup.document.elements));
    for (const store of [cleanup, canceled]) expect(await store.execute("ui.pointer", touch("move", 1, 600), owner)).toMatchObject({ ignored: true });
  } finally { cleanup.dispose(); canceled.dispose(); }
});

test("alternating raw chunks preserve App sample order with zero navigation Scenes or capture copies, and one freehand Scene", async () => {
  const moves = Array.from({ length: 137 }, (_, index) => touch("move", index % 2 + 1, (index % 2 ? 300 : 100) + Math.floor(index / 2) * 2.25, 100 + index % 7, { shift: index % 2 === 0, ctrl: index % 3 === 0, timeStamp: index * 8 }));
  const fixture: Fixture = { name: "ordered contacts", tool: "hand", events: [touch("down", 1, 100), touch("down", 2, 300), ...moves, touch("up", 1, 250), touch("up", 2, 450)] };
  const individual = await setup(fixture), batched = await setup(fixture);
  try {
    const [expected] = await oracle([fixture], [individual]);
    for (const event of fixture.events.slice(0, 2)) if (event.phase !== "cleanup") {
      await individual.execute("ui.pointer", event, owner); await batched.execute("ui.pointer", event, owner);
    }
    const capture = spyOn(batched as unknown as { capture: () => unknown }, "capture");
    const scenes = spyOn(Scene.prototype, "replaceAllElements");
    try {
      for (let start = 0; start < moves.length; start += 64) {
        const chunk = moves.slice(start, start + 64);
        for (const [offset, event] of chunk.entries()) {
          await individual.execute("ui.pointer", event, owner); compare(individual, expected!.snapshots[start + offset + 2]!, `move ${start + offset}`);
        }
        const result = await batched.execute("ui.pointer_moves", { moves: chunk.map(({ phase, ...sample }) => sample) }, owner);
        expect(result).toMatchObject({ viewport: { zoom: individual.ui.zoom, scrollX: individual.ui.scrollX, scrollY: individual.ui.scrollY } });
        expect(batched.revision).toBe(individual.revision);
      }
      expect(scenes).toHaveBeenCalledTimes(0); expect(capture).toHaveBeenCalledTimes(0);
    } finally { scenes.mockRestore(); capture.mockRestore(); }
    const revision = batched.revision;
    await expect(batched.execute("ui.pointer_moves", { moves: moves.slice(0, 65).map(({ phase, ...sample }) => sample) }, owner)).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    expect(batched.revision).toBe(revision);
  } finally { individual.dispose(); batched.dispose(); }
  const freehand = await setup({ name: "freehand chunk", tool: "freedraw", events: [] });
  try {
    await freehand.execute("ui.pointer", touch("down", 1, 10, 20), owner);
    const scenes = spyOn(Scene.prototype, "replaceAllElements");
    try {
      await freehand.execute("ui.pointer_moves", { moves: Array.from({ length: 64 }, (_, index) => ({ pointerId: 1, pointerType: "touch", coordinateSpace: "viewport", x: 20 + index, y: 30 + index })) }, owner);
      expect(scenes).toHaveBeenCalledTimes(1);
    } finally { scenes.mockRestore(); }
    await freehand.execute("ui.pointer", touch("up", 1, 100, 120), owner);
  } finally { freehand.dispose(); }
});

test("touch source generation is fresh and refuses a changed source lifecycle", async () => {
  const source = await Bun.file(new URL("../upstream/excalidraw/packages/excalidraw/components/App.tsx", import.meta.url)).text();
  expect(generateTouchLifecycle(source)).toBe(await Bun.file(new URL("../engine/touch-lifecycle.generated.ts", import.meta.url)).text());
  expect(() => generateTouchLifecycle(source.replace("(2 * deltaX) / zoomValue", "deltaX / zoomValue"))).toThrow("source hash changed");
  expect(() => generateTouchLifecycle(source.replace('event.touches.length === 2', 'event.touches.length === 3'))).toThrow("exactly one match");
});

test("touch tool admission, enlarged source handles and pending text/bucket cancellation follow actual App", async () => {
  const fixtures: Fixture[] = [
    { name: "touch handle outside mouse hitbox", selectedIds: ["box"], elements: [{ id: "box", type: "rectangle", x: 100, y: 100, width: 100, height: 80 }], events: [touch("down", 1, 89, 89), touch("move", 1, 69, 79), touch("up", 1, 69, 79)] },
    { name: "selected text touch stays selection", selectedIds: ["text"], elements: [{ id: "text", type: "text", x: 100, y: 100, width: 160, height: 25, text: "Touch selection" }], events: [touch("down", 1, 140, 108), touch("up", 1, 140, 108)] },
    ...(["freedraw", "rectangle", "bucketfill"] as const).map(tool => ({ name: `${tool} penMode suppresses touch drawing`, tool, state: { penMode: true }, events: [touch("down", 1, 300, 200), touch("move", 1, 400, 250), touch("up", 1, 400, 250)] })),
    ...(["text", "bucketfill"] as const).map(tool => ({ name: `${tool} second touch cancels pending click`, tool, elements: [{ id: "container", type: "rectangle", x: 50, y: 50, width: 100, height: 100 }], events: [touch("down", 1, 100), touch("down", 2, 300), touch("move", 2, 350), touch("up", 2, 350), touch("up", 1, 100)] })),
  ];
  const stores = await Promise.all(fixtures.map(setup));
  try {
    const expected = await oracle(fixtures, stores);
    for (const [index, fixture] of fixtures.entries()) for (const step of fixture.events.keys()) {
      await deliver(stores[index]!, fixture, step); compare(stores[index]!, expected[index]!.snapshots[step]!, `${fixture.name}:${step}`);
      expect(stores[index]!.ui.editingTextId).toBeUndefined();
    }
  } finally { stores.forEach(store => store.dispose()); }
});

test("empty-canvas text hands off exactly once on source second-down cleanup with its request and geometry intact", async () => {
  const fixture: Fixture = { name: "empty text second contact", tool: "text", captureTextEdits: true,
    events: [touch("down", 1, 100), touch("down", 2, 300), touch("move", 2, 350), touch("up", 2, 350), touch("up", 1, 100)] };
  const store = await setup(fixture);
  try {
    const [source] = await oracle([fixture], [store]);
    expect(source!.textEdits).toHaveLength(1);
    const request = source!.textEdits[0]!;
    expect(request.step).toBe(1);
    expect(request.options).toEqual({ isExistingElement: true });
    expect(request.element).toMatchObject({ type: "text", text: "", x: 100, y: 87.5, width: 8, height: 25, autoResize: true });
    const normalizeText = (elements: readonly ExcalidrawElement[]) => content(elements.map(element => ({ ...element, id: "text" })));
    let sessionId: string | undefined;
    for (const step of fixture.events.keys()) {
      const result = await deliver(store, fixture, step);
      expect(normalizeText(store.document.elements)).toEqual(normalizeText(source!.snapshots[step]!.elements));
      if (step === 1) {
        expect(result).toMatchObject({ sessionId: expect.any(String), elementId: store.document.elements[0]!.id, text: "", initialSelection: { kind: "all" }, pointerPhase: "down" });
        expect(normalizeText(store.document.elements)).toEqual(normalizeText([request.element]));
        sessionId = store.ui.textSessionId;
      } else expect(result).not.toHaveProperty("sessionId");
      if (step > 1) expect(store.ui.textSessionId).toBe(sessionId);
    }
  } finally { store.dispose(); }
});

test("raw laser follows App movement, view-mode capture and second-contact cleanup, then stops animating", async () => {
  const fixtures: Fixture[] = [];
  for (const viewMode of [false, true]) for (const terminal of ["up", "cancel"] as const) {
    fixtures.push({ name: `${viewMode ? "view" : "edit"} laser ${terminal}`, tool: "laser", events: [touch("down", 1, 100), touch("move", 1, 250, 150), touch(terminal, 1, 250, 150)] });
  }
  fixtures.push({ name: "laser second contact retires first", tool: "laser", events: [touch("down", 1, 100), touch("move", 1, 250, 150), touch("down", 2, 400, 250), touch("up", 2, 400, 250), touch("move", 1, 500, 300), touch("up", 1, 500, 300)] });
  const stores = await Promise.all(fixtures.map(setup));
  try {
    for (const index of [2, 3]) await stores[index]!.execute("set_interface", { viewMode: true }, owner);
    const expected = await oracle(fixtures, stores);
    for (const [index, fixture] of fixtures.entries()) {
      const store = stores[index]!;
      expect(expected[index]!.snapshots[1]!.laserPoints).toEqual([[100, 100], [250, 150]]);
      expect(expected[index]!.snapshots.at(-1)!.laserPoints).toBeNull();
      for (const step of fixture.events.keys()) {
        await deliver(store, fixture, step);
        compare(store, expected[index]!.snapshots[step]!, `${fixture.name}:${step}`);
        if (step === 1) expect(store.ui.laserOutlines?.some(outline => outline.some(([x]) => x > 150))).toBe(true);
      }
      expect(store.dirty).toBe(false);
      expect((await store.snapshot()).canUndo).toBe(false);
    }
    await Bun.sleep(1100);
    for (const store of stores) {
      expect(await store.execute("ui.animate", {}, owner)).toMatchObject({ active: false });
      expect(store.ui.laserActive).toBe(false);
      expect(store.ui.laserOutlines).toEqual([]);
    }
  } finally { for (const store of stores) store.dispose(); }
});

test("Space touch uses actual AppPan, releases by owner and disconnect, and resumes normal drawing", async () => {
  const fixture: Fixture = { name: "Space pan then rectangle", tool: "rectangle", events: [
    { phase: "key", input: { key: "space", phase: "down" } },
    touch("down", 1, 100), touch("move", 1, 200, 150),
    { phase: "key", input: { key: "space", phase: "up" } },
    touch("move", 1, 220, 160), touch("up", 1, 220, 160),
    touch("down", 2, 300, 250), touch("move", 2, 400, 300), touch("up", 2, 400, 300),
  ] };
  const store = await setup(fixture);
  try {
    const [expected] = await oracle([fixture], [store]);
    for (const step of fixture.events.keys()) {
      await deliver(store, fixture, step);
      const source = expected!.snapshots[step]!;
      expect([store.ui.zoom, store.ui.scrollX, store.ui.scrollY]).toEqual([source.state.zoom.value, source.state.scrollX, source.state.scrollY]);
      const geometry = (elements: readonly ExcalidrawElement[]) => elements.filter(element => !element.isDeleted).map(({ type, x, y, width, height, angle }) => ({ type, x, y, width, height, angle }));
      expect(geometry(store.document.elements)).toEqual(geometry(source.elements));
    }
    expect(store.ui.scrollX).toBe(120); expect(store.ui.scrollY).toBe(60);
    expect(store.document.elements.filter(element => !element.isDeleted)).toHaveLength(1);
    await store.execute("undo", {}, owner);
    await store.execute("set_tool", { tool: "rectangle" }, owner);
    await store.execute("ui.key", { key: "space", phase: "down" }, owner);
    await store.execute("ui.key", { key: "space", phase: "up" }, { clientId: "other" });
    await store.execute("ui.pointer", touch("down", 3, 100), owner);
    await store.execute("ui.pointer", touch("move", 3, 150), owner);
    await store.execute("ui.pointer", touch("up", 3, 150), owner);
    expect(store.ui.scrollX).toBe(170);
    await store.releaseClient(owner.clientId);
    await store.execute("ui.pointer", touch("down", 4, 300), owner);
    await store.execute("ui.pointer", touch("move", 4, 400, 150), owner);
    await store.execute("ui.pointer", touch("up", 4, 400, 150), owner);
    expect(store.ui.scrollX).toBe(170);
    expect(store.document.elements.filter(element => !element.isDeleted)).toHaveLength(1);
  } finally { store.dispose(); }
});

test("touch pan snapshots reuse body layers while pinch still refreshes zoom-dependent rendering", async () => {
  const store = await setup({ name: "pan preparation", tool: "hand", events: [], elements: Array.from({ length: 100 }, (_, index) => ({ id: `box-${index}`, type: "rectangle", x: index * 50, y: 100, width: 30, height: 30 })) });
  const snapshot = async () => {
    const value = await store.snapshot(undefined, false);
    if (!("layers" in value)) throw new Error("Expected full snapshot");
    return value;
  };
  try {
    const initial = await snapshot();
    await store.execute("set_viewport", { scrollX: 25, scrollY: 10 }, owner);
    expect((await snapshot()).layers).toBe(initial.layers);
    await store.execute("ui.pointer", touch("down", 1, 100), owner);
    const before = await snapshot();
    await store.execute("ui.pointer", touch("move", 1, 125, 110), owner);
    const after = await snapshot();
    expect(after.layers).toBe(before.layers);
    expect([store.ui.scrollX, store.ui.scrollY]).toEqual([50, 20]);
    await store.execute("ui.pointer", touch("down", 2, 325, 110), owner);
    await store.execute("ui.pointer", touch("move", 2, 425, 110), owner);
    expect(store.ui.zoom).toBe(1.5);
    expect((await snapshot()).layers).not.toBe(after.layers);
    expect(store.dirty).toBe(false);
  } finally { store.dispose(); }
});
