import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { DocumentStore } from "../engine/document";
import { getDefaultAppState, type ExcalidrawElement } from "../engine/upstream";

const source = String.raw`
import { parseHTML } from 'linkedom';
import App from '@excalidraw/excalidraw/components/App';
import { DEFAULT_UI_OPTIONS, DEFAULT_IMAGE_OPTIONS } from '@excalidraw/excalidraw/appState';
import { SnapCache } from '@excalidraw/excalidraw/snapping';
import { History } from '@excalidraw/history';
import { Store, createNativeCanvas, renderEnvironment, getDefaultAppState } from './engine/upstream';
const inputs = JSON.parse(await Bun.stdin.text());
const { document, window } = parseHTML('<html><body></body></html>');
Object.assign(window, { innerWidth: 1280, innerHeight: 800 });
const create = document.createElement.bind(document);
document.createElement = (name, ...args) => name === 'canvas' ? createNativeCanvas() : create(name, ...args);
Object.defineProperty(globalThis, 'document', { value: document, configurable: true });
const app = new App({ ownerDocument: document, renderEnvironment: renderEnvironment(), UIOptions: DEFAULT_UI_OPTIONS, imageOptions: DEFAULT_IMAGE_OPTIONS, detectScroll: false, handleKeyboardGlobally: false, isCollaborating: false, aiEnabled: false });
const output = inputs.map(input => {
  SnapCache.destroy();
  const callbacks = [];
  app.setState = (update, callback) => {
    app.state = { ...app.state, ...(typeof update === 'function' ? update(app.state, app.props) : update) };
    if (callback) callbacks.push(callback);
  };
  app.state = { ...getDefaultAppState(), ...input.state };
  app.scene.replaceAllElements(structuredClone(input.elements));
  app.store = new Store(app);
  const history = new History(app.store);
  app.store.onDurableIncrementEmitter.on(increment => history.record(increment.delta));
  const commit = action => {
    if (action) app.store.scheduleAction(action);
    app.store.commit(app.scene.getElementsMapIncludingDeleted(), app.state);
  };
  commit('NEVER');
  let handoff = null;
  app.text.startTextEditing = options => { handoff = { text: options.textElement.originalText, selection: options.initialSelection }; };
  const hit = app.scene.getNonDeletedElement(input.id);
  const pointer = {
    origin: input.down, originInGrid: input.down, lastCoords: input.down, withCmdOrCtrl: false,
    originalElements: new Map(structuredClone(input.elements).map(element => [element.id, element])),
    hit: { element: hit, allHitElements: [hit], hasHitCommonBoundingBoxOfSelectedElements: false, hasBeenDuplicated: false, wasAddedToSelection: false, cycleTarget: null, advancedListMarkers: [], editedTextId: null },
    drag: { hasOccurred: false, offset: null, origin: input.down, lastOffset: { x: 0, y: 0 }, blockDragging: false },
    boxSelection: { hasOccurred: false }, resize: { isResizing: false, handleType: false }, eventListeners: {},
  };
  const event = (point, type) => ({ type, pointerId: 1, pointerType: 'mouse', clientX: (point.x + app.state.scrollX) * app.state.zoom.value + app.state.offsetLeft, clientY: (point.y + app.state.scrollY) * app.state.zoom.value + app.state.offsetTop, altKey: true, ctrlKey: false, metaKey: false, shiftKey: false });
  const snapshots = [];
  for (const point of input.moves) {
    app.selectionTool.handleSelectionDragOnPointerMove(event(point, 'pointermove'), pointer, point, app.scene.getNonDeletedElementsMap());
    snapshots.push(structuredClone(app.scene.getElementsIncludingDeleted()));
  }
  app.onPointerUpFromPointerDownHandler(pointer)(event(input.up, 'pointerup'));
  commit();
  // React runs setState callbacks after componentDidUpdate commits the preceding scene.
  while (callbacks.length) {
    for (const callback of callbacks.splice(0)) callback();
    commit();
  }
  snapshots.push(structuredClone(app.scene.getElementsIncludingDeleted()));
  const apply = action => {
    const result = history[action](app.scene.getElementsMapIncludingDeleted(), app.state);
    if (!result) throw new Error('Missing source history step: ' + action);
    app.scene.replaceAllElements(result[0]); app.state = result[1]; commit('NEVER');
    return structuredClone(app.scene.getElementsIncludingDeleted());
  };
  return { snapshots, handoff, history: ['undo', 'undo', 'redo', 'redo'].map(apply) };
});
console.log(JSON.stringify(output)); process.exit(0);
`;

function content(elements: readonly ExcalidrawElement[], originalId: string) {
  return JSON.parse(JSON.stringify(elements.filter(element => !element.isDeleted).map(({ id, seed, version, versionNonce, updated, created, ...element }) => ({ ...element, id: id === originalId ? "original" : "duplicate" })))) as unknown;
}

test("Alt-list duplication matches actual App movement, release, marker history and text handoff across viewport transforms", async () => {
  const stores: DocumentStore[] = [];
  try {
    const inputs = [];
    for (const viewport of [{ zoom: 1, scrollX: 0, scrollY: 0 }, { zoom: 2, scrollX: 100, scrollY: -50 }]) {
      for (const moves of [[{ x: 70, y: 52 }], [{ x: 70, y: 52 }, { x: 90, y: 82 }]]) {
        const store = new DocumentStore(); stores.push(store);
        await store.execute("add_text", { text: "1. First", x: 0, y: 0 });
        await store.execute("set_viewport", viewport);
        const id = store.document.elements[0]!.id;
        await store.execute("select", { ids: [id] });
        inputs.push({ id, elements: structuredClone(store.document.elements), down: { x: 30, y: 12 }, moves, up: { x: 100, y: 92 },
          state: { ...getDefaultAppState(), ...store.document.appState, ...viewport, zoom: { value: viewport.zoom }, width: 1280, height: 800, offsetLeft: 17, offsetTop: 29, selectedElementIds: { [id]: true } } });
      }
    }
    const child = Bun.spawn([process.execPath, "--no-install", "-e", source], { cwd: fileURLToPath(new URL("../", import.meta.url)), env: process.env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    child.stdin.write(JSON.stringify(inputs)); child.stdin.end();
    const [status, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
    const expected = JSON.parse(stdout) as { snapshots: ExcalidrawElement[][]; handoff: { text: string; selection: { start: number; end: number } }; history: ExcalidrawElement[][] }[];
    for (const [index, input] of inputs.entries()) {
      const store = stores[index]!, actual = expected[index]!;
      await store.execute("ui.pointer", { phase: "down", ...input.down, alt: true });
      for (const [moveIndex, move] of input.moves.entries()) {
        await store.execute("ui.pointer", { phase: "move", ...move, alt: true });
        expect(content(store.document.elements, input.id)).toEqual(content(actual.snapshots[moveIndex]!, input.id));
      }
      const result = await store.execute("ui.pointer", { phase: "up", ...input.up, alt: true }) as { sessionId: string; elementId: string };
      expect(result).toMatchObject({ text: actual.handoff.text, initialSelection: { kind: "range", ...actual.handoff.selection } });
      expect(actual.handoff).toEqual({ text: "2. First", selection: { start: 3, end: 8 } });
      expect(content(store.document.elements, input.id)).toEqual(content(actual.snapshots.at(-1)!, input.id));
      const [x, y] = input.moves.length === 1 ? [40, 40] : [60, 70];
      expect(store.document.elements.find(element => element.id === result.elementId)).toMatchObject({ x, y });
      await store.execute("finish_text_edit", { sessionId: result.sessionId, cancel: true });
      for (const [historyIndex, action] of ["undo", "undo", "redo", "redo"].entries()) {
        await store.execute(action);
        expect(content(store.document.elements, input.id)).toEqual(content(actual.history[historyIndex]!, input.id));
      }
    }
  } finally { stores.forEach(store => store.dispose()); }
});
