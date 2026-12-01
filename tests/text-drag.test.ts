import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { pointFrom, pointRotateRads } from "@excalidraw/math";
import { DocumentStore } from "../engine/document";
import { convertToExcalidrawElements, getDefaultAppState, type AppState, type ExcalidrawElement, type ExcalidrawTextElement } from "../engine/upstream";

const oracle = String.raw`
import { parseHTML } from 'linkedom';
import App from '@excalidraw/excalidraw/components/App';
import { DEFAULT_UI_OPTIONS, DEFAULT_IMAGE_OPTIONS } from '@excalidraw/excalidraw/appState';
import { createNativeCanvas, renderEnvironment, getDefaultAppState, getMinTextElementWidth } from './engine/upstream';
const cases = JSON.parse(await Bun.stdin.text());
const { document, window } = parseHTML('<html><body></body></html>');
Object.assign(window, {innerWidth:1000,innerHeight:800});
const create = document.createElement.bind(document);
document.createElement = (name,...args) => name === 'canvas' ? createNativeCanvas() : create(name,...args);
Object.defineProperty(globalThis,'document',{value:document,configurable:true});
const app = new App({ownerDocument:document,renderEnvironment:renderEnvironment(),UIOptions:DEFAULT_UI_OPTIONS,imageOptions:DEFAULT_IMAGE_OPTIONS,detectScroll:false,handleKeyboardGlobally:false,isCollaborating:false,aiEnabled:false});
app.setState = (update, callback) => { app.state = {...app.state,...(typeof update === 'function' ? update(app.state,app.props) : update)}; callback?.(); };
let requested = false;
app.text.handleTextWysiwyg = () => { requested = true; };
const geometry = text => text ? {x:text.x,y:text.y,width:text.width,height:text.height,autoResize:text.autoResize,containerId:text.containerId,textAlign:text.textAlign} : null;
const output = cases.map(input => {
  requested = false; app.textTool.cancel();
  app.state = {...getDefaultAppState(),...input.state,activeTool:{...getDefaultAppState().activeTool,type:'text',locked:input.locked??false},isBindingEnabled:!input.down.ctrl};
  app.scene.replaceAllElements(input.elements);
  const [gx,gy] = input.gridOrigin;
  const pointer = {origin:input.down,originInGrid:{x:gx,y:gy},lastCoords:{...input.down},boxSelection:{hasOccurred:false}};
  const event = (point,type) => ({type,clientX:(point.x+app.state.scrollX)*app.state.zoom.value,clientY:(point.y+app.state.scrollY)*app.state.zoom.value,ctrlKey:!!point.ctrl,metaKey:!!point.ctrl,altKey:!!point.alt,shiftKey:!!point.shift});
  app.textTool.handlePointerDown(event(input.down,'pointerdown'),pointer);
  const down = {textCount:app.scene.getNonDeletedElements().filter(e=>e.type==='text').length,requested};
  for (const point of input.moves) {
    pointer.lastCoords.x=point.x;pointer.lastCoords.y=point.y;app.state.isBindingEnabled=!point.ctrl;
    if (!app.textTool.handlePointerMove(event(point,'pointermove'),pointer)) app.maybeDragNewGenericElement(pointer,event(point,'pointermove'));
  }
  app.textTool.handlePointerUp(event(input.up,'pointerup'),pointer);
  const text = app.scene.getNonDeletedElements().find(e=>e.type==='text');
  return {down,geometry:geometry(text),tool:app.state.activeTool.type,locked:app.state.activeTool.locked};
});
console.log(JSON.stringify(output));process.exit(0);
`;
const container = () => convertToExcalidrawElements([{type:"rectangle",id:"container",x:100,y:100,width:500,height:400}],{regenerateIds:false});
const state: AppState = {...getDefaultAppState(),width:1000,height:800,offsetLeft:0,offsetTop:0};
type Point = { x:number; y:number; ctrl?:boolean; alt?:boolean; shift?:boolean };
const geometry = (text: ExcalidrawTextElement | undefined) => text ? {x:text.x,y:text.y,width:text.width,height:text.height,autoResize:text.autoResize,containerId:text.containerId,textAlign:text.textAlign} : null;
const text = (store: DocumentStore) => store.document.elements.find((element): element is ExcalidrawTextElement => element.type === "text" && !element.isDeleted);
function session(value: unknown) {
  if (!value || typeof value !== "object" || !("sessionId" in value) || typeof value.sessionId !== "string") throw new Error("Missing text edit handoff");
  return value.sessionId;
}
function store(elements: ExcalidrawElement[] = [], appState: AppState = state) {
  return new DocumentStore({type:"excalidraw",version:2,source:"test",elements:structuredClone(elements),appState,files:{}});
}

test("text gestures match actual App controllers for centered clicks, threshold, signed width, Alt, grid and tool lock", async () => {
  const point = {x:350,y:300};
  const cases = [
    {elements:[],state,down:point,moves:[{x:430,y:300},{x:510,y:300}],up:{x:510,y:300},gridOrigin:[350,300]},
    {elements:container(),state,down:point,moves:[{x:390,y:300},{x:510,y:300}],up:{x:510,y:300},gridOrigin:[350,300]},
    {elements:container(),state,down:point,moves:[{x:300,y:300},{x:190,y:300}],up:{x:190,y:300},gridOrigin:[350,300]},
    {elements:[],state,down:point,moves:[{x:430,y:390,alt:true}],up:{x:430,y:390,alt:true},gridOrigin:[350,300]},
    {elements:container(),state,down:point,moves:[{x:360,y:340}],up:{x:360,y:340},gridOrigin:[350,300]},
    {elements:container(),state:{...state,zoom:{value:2 as AppState["zoom"]["value"]}},down:point,moves:[{x:368,y:300}],up:{x:368,y:300},gridOrigin:[350,300]},
    {elements:container(),state:{...state,zoom:{value:2 as AppState["zoom"]["value"]}},down:point,moves:[{x:369,y:300},{x:430,y:300}],up:{x:430,y:300},gridOrigin:[350,300],locked:true},
    {elements:[],state:{...state,gridModeEnabled:true,gridSize:24 as AppState["gridSize"]},down:{x:113,y:86},moves:[],up:{x:113,y:86},gridOrigin:[120,96]},
    {elements:container(),state,down:{...point,ctrl:true},moves:[{x:430,y:300,ctrl:true}],up:{x:430,y:300,ctrl:true},gridOrigin:[350,300]},
  ] satisfies {elements:ExcalidrawElement[];state:AppState;down:Point;moves:Point[];up:Point;gridOrigin:number[];locked?:boolean}[];
  const child=Bun.spawn([process.execPath,"-e",oracle],{cwd:fileURLToPath(new URL("../",import.meta.url)),env:process.env,stdin:"pipe",stdout:"pipe",stderr:"pipe"});
  child.stdin.write(JSON.stringify(cases));child.stdin.end();
  const [status,stdout,stderr]=await Promise.all([child.exited,new Response(child.stdout).text(),new Response(child.stderr).text()]);
  expect({status,stderr}).toEqual({status:0,stderr:""});
  const expected:unknown=JSON.parse(stdout), actual=[];
  for(const input of cases){
    const drawing=store(input.elements,input.state);
    await drawing.execute("set_tool",{tool:"text",locked:!!input.locked});
    const down=await drawing.execute("ui.pointer",{phase:"down",...input.down});
    const beforeUp={textCount:drawing.document.elements.filter(e=>e.type==="text"&&!e.isDeleted).length,requested:!!down&&typeof down==="object"&&"sessionId"in down};
    for(const point of input.moves)await drawing.execute("ui.pointer",{phase:"move",...point});
    const up=await drawing.execute("ui.pointer",{phase:"up",...input.up});
    session(up);
    actual.push({down:beforeUp,geometry:geometry(text(drawing)),tool:drawing.ui.tool,locked:drawing.ui.toolLocked});
  }
  expect<unknown>(actual).toEqual(expected);
});

test("drag geometry and typed content share one history entry and native handoff happens on pointer-up", async () => {
  const drawing=store(container());
  await drawing.execute("set_tool",{tool:"text"});
  const before=structuredClone(drawing.document);
  expect(await drawing.execute("ui.pointer",{phase:"down",x:350,y:300})).toMatchObject({textGesture:true,pointerPhase:"down"});
  expect(drawing.document.elements).toEqual(before.elements);
  expect(drawing.document.files).toEqual(before.files);expect(drawing.dirty).toBe(false);
  expect(drawing.ui.textToolHover).toEqual({type:"container",elementId:"container"});
  await drawing.execute("ui.pointer",{phase:"move",x:510,y:300});
  expect(drawing.ui.textSizing).toMatchObject({x:350,y:300,width:160,height:25});
  expect(await drawing.execute("get_state")).toMatchObject({canUndo:false});
  const up=await drawing.execute("ui.pointer",{phase:"up",x:510,y:300}), id=session(up);
  expect(drawing.ui.textSizing).toBeNull();
  await drawing.execute("update_text",{sessionId:id,text:"A label long enough to wrap within the dragged width"});
  expect(text(drawing)?.text).toContain("\n");expect(text(drawing)?.width).toBe(160);expect(text(drawing)?.containerId).toBeNull();
  await drawing.execute("finish_text_edit",{sessionId:id});
  const typed=geometry(text(drawing));
  await drawing.execute("undo");
  expect(drawing.document.elements.filter(e=>!e.isDeleted)).toEqual(before.elements);
  expect(drawing.dirty).toBe(false);expect(await drawing.execute("undo")).toMatchObject({changed:false});
  await drawing.execute("redo");expect(geometry(text(drawing))).toEqual(typed);
});

test("pending and free text drags cancel safely, preserve redo, and cannot erase another client's edit", async () => {
  const drawing=store(container());
  await drawing.execute("create_elements",{elements:[{type:"ellipse",id:"redo",x:800,y:0,width:100,height:100}]});await drawing.execute("undo");
  await drawing.execute("set_tool",{tool:"text"});
  await drawing.execute("ui.pointer",{phase:"down",x:350,y:300},{clientId:"human"});
  await expect(drawing.execute("ui.pointer",{phase:"move",x:510,y:300},{clientId:"other"})).rejects.toMatchObject({code:"BUSY"});
  await drawing.execute("cancel_gesture",{},{clientId:"human"});
  expect(text(drawing)).toBeUndefined();
  await drawing.execute("redo");expect(drawing.document.elements.some(e=>e.id==="redo"&&!e.isDeleted)).toBe(true);
  await drawing.execute("set_tool",{tool:"text"});
  await drawing.execute("ui.pointer",{phase:"down",x:350,y:300},{clientId:"human"});
  await drawing.execute("ui.pointer",{phase:"move",x:510,y:300},{clientId:"human"});
  await drawing.execute("create_elements",{elements:[{type:"rectangle",id:"agent",x:900,y:0,width:100,height:100}]},{clientId:"other"});
  await drawing.execute("ui.pointer",{phase:"up",x:510,y:300},{clientId:"human"});
  expect(text(drawing)).toBeUndefined();expect(drawing.document.elements.some(e=>e.id==="agent"&&!e.isDeleted)).toBe(true);
  await drawing.execute("undo");expect(drawing.document.elements.some(e=>e.id==="agent"&&!e.isDeleted)).toBe(false);
});

test("existing text edits on down while endpoint text drags keep the real source binding in one undo", async () => {
  const existing=store(convertToExcalidrawElements([{type:"text",id:"existing",x:50,y:50,text:"Edit me"}],{regenerateIds:false}));
  await existing.execute("set_tool",{tool:"text"});
  const down=await existing.execute("ui.pointer",{phase:"down",x:55,y:55});
  expect(down).toMatchObject({elementId:"existing",initialSelection:{kind:"point",x:55,y:55}});session(down);
  const drawing=store(convertToExcalidrawElements([{type:"arrow",id:"arrow",x:100,y:200,width:200,height:0}],{regenerateIds:false}));
  await drawing.execute("set_tool",{tool:"text",locked:true});
  await drawing.execute("ui.pointer",{phase:"down",x:300,y:200});
  const anchor=text(drawing);if(!anchor)throw new Error("Missing endpoint draft");
  const y=anchor.y;
  await drawing.execute("ui.pointer",{phase:"move",x:500,y:400});
  expect(text(drawing)?.y).toBe(y);expect(text(drawing)?.autoResize).toBe(false);
  const up=await drawing.execute("ui.pointer",{phase:"up",x:500,y:400}), id=session(up);
  expect(drawing.ui.tool).toBe("text");expect(drawing.ui.toolLocked).toBe(true);
  await drawing.execute("update_text",{sessionId:id,text:"Endpoint label"});await drawing.execute("finish_text_edit",{sessionId:id});
  const arrow=drawing.document.elements.find(e=>e.id==="arrow");if(arrow?.type!=="arrow")throw new Error("Missing arrow");
  expect(arrow.endBinding?.elementId).toBe(text(drawing)?.id);
  await drawing.execute("undo");expect(text(drawing)).toBeUndefined();
  const undone=drawing.document.elements.find(e=>e.id==="arrow");if(undone?.type!=="arrow")throw new Error("Missing arrow");expect(undone.endBinding).toBeNull();
});


test("switching tools and exhausted source counters discard the whole untyped text gesture", async () => {
  const drawing=store(container());
  await drawing.execute("set_tool",{tool:"text"});
  await drawing.execute("ui.pointer",{phase:"down",x:350,y:300});
  await drawing.execute("ui.pointer",{phase:"move",x:510,y:300});
  await drawing.execute("set_tool",{tool:"rectangle"});
  await drawing.execute("ui.pointer",{phase:"up",x:510,y:300});
  expect(text(drawing)).toBeUndefined();expect(drawing.ui.tool).toBe("rectangle");
  expect(await drawing.execute("get_state")).toMatchObject({canUndo:false,dirty:false,ui:{textSizing:null,textToolHover:null}});
  const exhausted=store(container().map(element=>({...element,version:Number.MAX_SAFE_INTEGER})));
  const before=structuredClone(exhausted.document.elements);
  await exhausted.execute("set_tool",{tool:"text"});
  await exhausted.execute("ui.pointer",{phase:"down",x:350,y:300});
  await expect(exhausted.execute("ui.pointer",{phase:"up",x:350,y:300})).rejects.toMatchObject({code:"VERSION_EXHAUSTED"});
  expect(exhausted.document.elements).toEqual(before);expect(exhausted.ui.textSessionId).toBeUndefined();
  expect(await exhausted.execute("get_state")).toMatchObject({canUndo:false,dirty:false,ui:{textSizing:null,textToolHover:null}});
});

test("the source reset handle unwraps rotated text while preserving alignment anchors and one undo", async () => {
  const { getTextAutoResizeHandle } = await import("@excalidraw/excalidraw/textAutoResizeHandle");
  for (const textAlign of ["left", "center", "right"] as const) {
    const elements=convertToExcalidrawElements([{type:"text",id:"text",x:100,y:100,text:"one two three\nfour five six",textAlign}],{regenerateIds:false});
    const element=elements[0];if(element?.type!=="text")throw new Error("Invalid text fixture");
    const drawing=store([{...element,width:120,height:50,autoResize:false,originalText:"one two three four five six",angle:Math.PI/4 as typeof element.angle}]);
    await drawing.execute("select",{ids:[element.id]});
    const before=text(drawing)!;
    const ratio=textAlign==="left"?0:textAlign==="center"?0.5:1;
    const anchor = (el: ExcalidrawTextElement) => pointRotateRads(
      pointFrom(el.x + el.width * ratio, el.y),
      pointFrom(el.x + el.width / 2, el.y + el.height / 2),
      el.angle,
    );
    const handle=getTextAutoResizeHandle(before,drawing.ui.zoom,"desktop");if(!handle)throw new Error("Missing source handle");
    expect(await drawing.execute("ui.pointer",{phase:"down",x:handle.center[0],y:handle.center[1]})).toMatchObject({textAutoResize:true,handled:true});
    const after=text(drawing)!;
    expect(after.autoResize).toBe(true);expect(after.text).toBe(after.originalText);expect(after.width).not.toBe(before.width);
    expect(anchor(after)[0]).toBeCloseTo(anchor(before)[0], 6);
    expect(anchor(after)[1]).toBeCloseTo(anchor(before)[1], 6);
    expect(drawing.ui.selectedIds).toEqual([element.id]);
    await drawing.execute("ui.pointer",{phase:"up",x:handle.center[0],y:handle.center[1]});
    await drawing.execute("undo");expect(text(drawing)?.autoResize).toBe(false);expect(text(drawing)?.width).toBe(120);expect(drawing.dirty).toBe(false);
    expect(await drawing.execute("undo")).toMatchObject({changed:false});
  }
});

test("reset during text editing keeps its lease, rejects foreign clicks, and checkpoints before later typing", async () => {
  const { getTextAutoResizeHandle } = await import("@excalidraw/excalidraw/textAutoResizeHandle");
  const elements=convertToExcalidrawElements([{type:"text",id:"text",x:100,y:100,text:"Before"}],{regenerateIds:false});
  const element=elements[0];if(element?.type!=="text")throw new Error("Invalid text fixture");
  const drawing=store([{...element,width:120,autoResize:false}]), owner={clientId:"human"};
  const id=session(await drawing.execute("begin_text_edit",{id:element.id},owner));
  const content="one two three four five six";
  await drawing.execute("update_text",{sessionId:id,text:content},owner);
  expect(text(drawing)?.text).toContain("\n");
  const handle=getTextAutoResizeHandle(text(drawing)!,drawing.ui.zoom,"desktop");if(!handle)throw new Error("Missing source handle");
  const before=await drawing.snapshot();
  await expect(drawing.execute("ui.pointer",{phase:"down",x:handle.center[0],y:handle.center[1]},{clientId:"other"})).rejects.toMatchObject({code:"BUSY"});
  expect(await drawing.snapshot()).toEqual(before);
  await expect(drawing.execute("run_action",{name:"autoResize",data:{id:"other"}},owner)).rejects.toMatchObject({code:"INVALID_PARAMS"});
  expect(await drawing.execute("ui.pointer",{phase:"down",x:handle.center[0],y:handle.center[1]},owner)).toMatchObject({textAutoResize:true,handled:true});
  expect(drawing.ui.textSessionId).toBe(id);expect(text(drawing)?.autoResize).toBe(true);expect(text(drawing)?.text).toBe(content);
  await drawing.execute("ui.pointer",{phase:"up",x:handle.center[0],y:handle.center[1]},owner);expect(drawing.ui.textSessionId).toBe(id);
  await drawing.execute("update_text",{sessionId:id,text:`${content} later`},owner);
  await drawing.execute("finish_text_edit",{sessionId:id},owner);
  await drawing.execute("undo");expect(text(drawing)?.originalText).toBe(content);expect(text(drawing)?.autoResize).toBe(true);
  await drawing.execute("undo");expect(text(drawing)?.originalText).toBe("Before");expect(text(drawing)?.autoResize).toBe(false);
});

test("new text reset captures pending creation and typing in the same upstream history entry", async () => {
  const { Store, Scene, CaptureUpdateAction, newElementWith, refreshTextDimensions, renderEnvironment } = await import("../engine/upstream");
  const { History } = await import("@excalidraw/history");
  const { actionTextAutoResize } = await import("@excalidraw/excalidraw/actions/actionTextAutoResize");
  const drawing=store();
  await drawing.execute("set_tool",{tool:"text"});
  await drawing.execute("ui.pointer",{phase:"down",x:100,y:100});
  await drawing.execute("ui.pointer",{phase:"move",x:260,y:100});
  const id=session(await drawing.execute("ui.pointer",{phase:"up",x:260,y:100}));
  const draft=text(drawing);if(!draft)throw new Error("Missing dragged text draft");

  const scene=new Scene([]), environment=renderEnvironment();
  let sourceState=structuredClone(state);
  const host=new Proxy({scene,renderEnvironment:environment,get state(){return sourceState;}},{get(target,key,receiver){
    if(!Reflect.has(target,key))throw new Error(`Unexpected source history host ${String(key)}`);
    return Reflect.get(target,key,receiver);
  }}) as unknown as Parameters<typeof actionTextAutoResize.perform>[3];
  const sourceStore=new Store(host), history=new History(sourceStore);
  sourceStore.onDurableIncrementEmitter.on(({delta})=>history.record(delta));
  const commit=()=>sourceStore.commit(scene.getElementsMapIncludingDeleted(),sourceState);
  sourceStore.scheduleAction(CaptureUpdateAction.NEVER);commit();
  scene.replaceAllElements([structuredClone(draft)]);
  const sourceText=()=>{
    const element=scene.getNonDeletedElement(draft.id);
    if(!element||element.type!=="text")throw new Error("Missing source text draft");
    return element;
  };
  sourceState={...sourceState,editingTextElement:sourceText()};commit();
  const type=async(value:string)=>{
    const current=sourceText();
    scene.replaceAllElements([newElementWith(current,{originalText:value,...refreshTextDimensions(current,null,scene.getElementsMapIncludingDeleted(),value,1000,environment)})]);
    sourceState={...sourceState,editingTextElement:sourceText()};commit();
    await drawing.execute("update_text",{sessionId:id,text:value});
  };
  const content="one two three four five six";
  await type(content);expect(history.undoStack).toHaveLength(0);
  const reset=actionTextAutoResize.perform(scene.getElementsIncludingDeleted(),sourceState,sourceText(),host);
  if(reset===false||reset instanceof Promise||!reset.elements)throw new Error("Missing source reset result");
  scene.replaceAllElements(reset.elements);sourceState={...sourceState,...reset.appState};
  sourceStore.scheduleAction(reset.captureUpdate);commit();
  await drawing.execute("run_action",{name:"autoResize"});
  expect(history.undoStack).toHaveLength(1);
  await type(`${content} later`);expect(history.undoStack).toHaveLength(1);
  sourceState={...sourceState,editingTextElement:null,newElement:null,selectedElementIds:{[draft.id]:true}};
  sourceStore.scheduleCapture();commit();await drawing.execute("finish_text_edit",{sessionId:id});
  expect(history.undoStack).toHaveLength(2);

  const live=(elements:readonly ExcalidrawElement[])=>elements.flatMap(element=>element.type==="text"&&!element.isDeleted?[{...geometry(element),text:element.text,originalText:element.originalText}]:[]);
  expect(live(drawing.document.elements)).toEqual(live(scene.getElementsIncludingDeleted()));
  for(const method of ["undo","undo","redo","redo"] as const){
    const result=history[method](scene.getElementsMapIncludingDeleted(),sourceState);
    if(result){scene.replaceAllElements([...result[0].values()]);sourceState=result[1];}commit();
    await drawing.execute(method);
    expect(live(drawing.document.elements)).toEqual(live(scene.getElementsIncludingDeleted()));
    if(method==="undo"&&history.undoStack.length===1)expect(text(drawing)).toMatchObject({originalText:content,autoResize:true});
    if(method==="undo"&&history.undoStack.length===0)expect(text(drawing)).toBeUndefined();
  }
});
