import { expect, spyOn, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { DocumentStore } from "../engine/document";
import { parseDocument } from "../engine/files";
import { SceneHitTest } from "../engine/hit";
import { resolveTextHover } from "../engine/text-tool";
import { getDefaultAppState, type AppState, type ExcalidrawElement } from "../engine/upstream";

const editorInterface = { formFactor: "desktop", desktopUIMode: "full", userAgent: { isMobileDevice: false, platform: "unknown" }, isTouchScreen: false, canFitSidebar: true, isLandscape: true } as const;
const source = String.raw`
import { parseHTML } from 'linkedom';
import App from '@excalidraw/excalidraw/components/App';
import { DEFAULT_UI_OPTIONS, DEFAULT_IMAGE_OPTIONS } from '@excalidraw/excalidraw/appState';
import { createNativeCanvas, renderEnvironment, getDefaultAppState } from './engine/upstream';
const inputs=JSON.parse(await Bun.stdin.text());
const {document,window}=parseHTML('<html><body></body></html>');
Object.assign(window,{innerWidth:1280,innerHeight:800});
const create=document.createElement.bind(document);
document.createElement=(name,...args)=>name==='canvas'?createNativeCanvas():create(name,...args);
Object.defineProperty(globalThis,'document',{value:document,configurable:true});
const app=new App({ownerDocument:document,renderEnvironment:renderEnvironment(),UIOptions:DEFAULT_UI_OPTIONS,imageOptions:DEFAULT_IMAGE_OPTIONS,detectScroll:false,handleKeyboardGlobally:false,isCollaborating:false,aiEnabled:false});
app.setState=(update,callback)=>{app.state={...app.state,...(typeof update==='function'?update(app.state,app.props):update)};callback?.();};
const output=inputs.map(input=>{
 app.state={...getDefaultAppState(),...input.state};
 app.scene.replaceAllElements(structuredClone(input.elements));
 if('point' in input.hover){const p=input.hover.point;app.textTool.updateHover(p,{ctrlKey:!!p.ctrl,metaKey:!!p.ctrl});}
 else{app.lastPointerMoveEvent=input.hover.pointer;app.textTool.refresh(input.hover.modifiers);}
 return app.state.textToolHover;
});
console.log(JSON.stringify(output));process.exit(0);
`;

function fixture() {
  return parseDocument({ type: "excalidraw", version: 2, extension: { untouched: [1, 2] }, elements: [
    { id: "container", type: "rectangle", x: 20, y: 20, width: 80, height: 80, backgroundColor: "#ffffff" },
    { id: "text", type: "text", x: 300, y: 100, width: 120, height: 25, text: "Existing text", angle: Math.PI / 2 },
    { id: "arrow", type: "arrow", x: 200, y: 200, width: 200, height: 0, points: [[0, 0], [200, 0]] },
    { id: "frame-child", type: "rectangle", x: 20, y: 300, width: 100, height: 100, frameId: "frame" },
    { id: "frame", type: "frame", x: 80, y: 280, width: 150, height: 150 },
  ] });
}

test("read-only text hover matches actual App queries and refresh without repairing indices or mutating frozen elements", async () => {
  const elements = fixture().elements;
  Reflect.set(elements[0]!, "index", null);
  Reflect.set(elements[2]!, "index", elements[1]!.index);
  for (const element of elements) Object.freeze(element);
  const before = structuredClone(elements);
  const defaults = getDefaultAppState();
  const state: AppState = { ...defaults, width: 1280, height: 800, offsetLeft: 0, offsetTop: 0, activeTool: { ...defaults.activeTool, type: "text", customType: null } };
  const inputs: { elements: ExcalidrawElement[]; state: AppState; hover: Parameters<typeof resolveTextHover>[3] }[] = [];
  for (const point of [{ x: 60, y: 60 }, { x: 200, y: 200 }, { x: 300, y: 200 }, { x: 400, y: 200 }, { x: 70, y: 350 }, { x: -100, y: -100 }]) {
    for (const ctrl of [false, true]) for (const clip of [false, true]) inputs.push({ elements, state: { ...state, isBindingEnabled: !ctrl, frameRendering: { ...state.frameRendering, clip } }, hover: { point: { ...point, ctrl } } });
  }
  for (const pointerType of ["mouse", "pen", "touch"]) for (const zoom of [0.5, 1, 2]) inputs.push({ elements, state: { ...state, zoom: { value: zoom as AppState["zoom"]["value"] }, scrollX: 10, scrollY: 20 },
    hover: { pointer: { clientX: 70 * zoom, clientY: 80 * zoom, pointerType }, modifiers: { ctrlKey: false, metaKey: false } } });
  const child = Bun.spawn([process.execPath, "--no-install", "-e", source], { cwd: fileURLToPath(new URL("../", import.meta.url)), env: process.env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  child.stdin.write(JSON.stringify(inputs)); child.stdin.end();
  const [status, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
  const expected = JSON.parse(stdout) as AppState["textToolHover"][];
  for (const [index, input] of inputs.entries()) expect(resolveTextHover(elements, input.state, editorInterface, input.hover)).toEqual(expected[index]!);
  expect(elements).toEqual(before);
});

test("document text hover retains content and redo without copying the scene; failures and subsequent scene changes use fresh source queries", async () => {
  const store = new DocumentStore(fixture());
  try {
    await store.execute("create_elements", { elements: [{ id: "redo", type: "ellipse", x: 800, y: 800, width: 40, height: 40 }] });
    await store.execute("undo");
    await store.execute("set_tool", { tool: "text" });
    Reflect.set(store.document.elements[0]!, "index", null);
    const document = store.document, elements = document.elements, files = document.files, before = structuredClone(document), dirty = store.dirty;
    const copies = spyOn(globalThis, "structuredClone");
    try {
      await store.execute("ui.pointer", { phase: "move", x: 60, y: 60 });
      expect(store.ui.textToolHover).toEqual({ type: "container", elementId: "container" });
      expect(copies.mock.calls.some(([value]) => value === document || value === elements || value === files)).toBe(false);
    } finally { copies.mockRestore(); }
    expect(store.document.elements).toBe(elements); expect(store.document.elements).toEqual(before.elements);
    expect(store.document.extension).toEqual(before.extension); expect(store.dirty).toBe(dirty);
    const failed = structuredClone(store.document), ui = structuredClone(store.ui), revision = store.revision;
    const lookup = spyOn(SceneHitTest.prototype, "getElementAtPosition").mockImplementationOnce(() => { throw new Error("source hover lookup failed"); });
    try { await expect(store.execute("ui.pointer", { phase: "move", x: 61, y: 60, ctrl: true })).rejects.toThrow("source hover lookup failed"); }
    finally { lookup.mockRestore(); }
    expect(store.document).toEqual(failed); expect(store.ui).toEqual(ui); expect(store.revision).toBe(revision); expect(store.dirty).toBe(dirty);
    await store.execute("ui.pointer", { phase: "move", x: 400, y: 200 });
    expect(store.ui.textToolHover).toEqual({ type: "arrow", elementId: "arrow", anchor: "end" });
    await store.execute("ui.key", { key: "Control", ctrl: true }); expect(store.ui.textToolHover).toBeNull();
    await store.execute("ui.key", { key: "Control", phase: "up" });
    expect(store.ui.textToolHover).toEqual({ type: "arrow", elementId: "arrow", anchor: "end" });
    await store.execute("set_viewport", { scrollX: 100 });
    expect(store.ui.textToolHover).toEqual({ type: "arrow", elementId: "arrow", anchor: "label" });
    expect(await store.execute("redo")).toMatchObject({ changed: true });
    expect(store.document.elements.find(element => element.id === "redo")?.isDeleted).toBe(false);
    await store.execute("update_elements", { updates: [{ id: "arrow", fields: { isDeleted: true } }] });
    expect(store.ui.textToolHover).toBeNull();
  } finally { store.dispose(); }
});
