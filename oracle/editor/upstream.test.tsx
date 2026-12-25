/**
 * Records what upstream's own tests do to the `App`: the test file `REPLAY_UPSTREAM` runs with the events it fires
 * written down as the steps of a script, and what it changes without events as `set` steps. A case ends where the test
 * leaves the canvas, for a text field or a panel. A test goes on when an assertion fails, as what it asserts does not
 * matter here; the replay compares more.
 */
import "./screen";

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { vi } from "vitest";
import { TOOL_TYPE } from "@excalidraw/common";
import { setCustomTextMetricsProvider } from "@excalidraw/element";

import { CaptureUpdateAction } from "@excalidraw/history";
import { ActionManager } from "../../actions/manager";

import { configure, getConfig } from "@testing-library/react";

import { act, fireEvent, GlobalTestState, unmountComponent } from "../test-utils";
import { API } from "../helpers/api";
import { UI } from "../helpers/ui";
import { convertElementTypePopupAtom } from "../../components/ConvertElementTypePopup";
import { editorJotaiStore } from "../../editor-jotai";
import { arcUnitAtom } from "../../ellipseArcUnit";
import { contextMenu, statsPanel, statsPropertyOf, stylePanel } from "./panels";
import { actionsAsked, codeOf, imageSizes, Recorder } from "./recorder";

import type { AppState } from "../../types";
import type { Case } from "./recorder";

// Upstream looks for the clipboard when it loads, and offers to copy pictures if there is one.
await vi.hoisted(async () => {
  const { clipboard } = await import("./browser");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: clipboard });
  vi.stubGlobal("ClipboardItem", class { constructor(readonly data: Record<string, Blob>) {} });
});

const { h } = window;
const out = process.env.REPLAY_OUT!;
/** Such as `move`, or `element/resize`. */
const suite = process.env.REPLAY_UPSTREAM!;
const file = suite.split("/").at(-1)!;
const only = process.env.REPLAY_CASE;

/** Tests of a panel, with what it shows compared too. */
const WATCHES: { [file: string]: Case["watch"] } = {
  actionProperties: stylePanel, actionStyles: stylePanel, freedrawMode: stylePanel,
  actionElementLock: contextMenu, contextmenu: contextMenu, stats: statsPanel,
};
const watch = WATCHES[basename(suite)];

/** Tools and settings that a host page forces on the editor, which this one does not have, and what React batches. */
const SKIPPED = ["props.activeTool", "custom tool", "in the same React flush", "toggling `interaction`", "props.onDuplicate", "until an animated lock settles", "host-swapped duplicates", "dragging the label along the arrow"];

/** The state that `patch_state` in `replay_state_tests.blood` can set. */
const PATCHABLE = [
  "selectedElementIds", "previousSelectedElementIds", "selectedGroupIds", "editingGroupId", "croppingElementId", "editingFrame",
  "activeLockedId", "scrollX", "scrollY", "zoom", "gridSize", "gridStep", "gridModeEnabled", "objectsSnapModeEnabled",
  "viewModeEnabled", "zenModeEnabled", "penMode", "penDetected", "showHints", "theme", "boxSelectionMode", "inputDevice",
  "bindingPreference", "isBindingEnabled", "isMidpointSnappingEnabled", "preferredSelectionTool", "currentItemStrokeColor",
  "currentItemBackgroundColor", "currentItemFillStyle", "currentItemStrokeWidthKey", "currentItemStrokeStyle", "currentItemRoughness",
  "currentItemOpacity", "currentItemRoundness", "currentItemFontFamily", "currentItemFontSize", "currentItemTextAlign",
  "currentItemStartArrowhead", "currentItemEndArrowhead", "currentItemArrowType", "currentItemStrokeVariability",
  "currentItemStickynoteStrokeColor", "currentItemStickynoteBackgroundColor", "viewBackgroundColor",
  "scrollConstraints", "frameRendering", "width", "height", "offsetLeft", "offsetTop", "activeTool",
] as const satisfies readonly (keyof AppState)[];

const widths: Record<string, number> = existsSync(`${out}/widths.json`) ? JSON.parse(readFileSync(`${out}/widths.json`, "utf8")) : {};
const missing = new Set<string>();
const recorded: object[] = [];

let app: unknown = null;
let recorder: Recorder | null = null;
let current: { [key: string]: unknown } | null = null;
let stateThen: { [key: string]: string } = {};
let arcUnitThen = "percent";
let imagesThen = "{}";
let isPopupOpenThen = false;
let lineThen = "null";
let sceneThen = "";
let undoThen = 0;
let toolThen = "";
let before = [0, 0];
/** The test is somewhere a script cannot follow. */
let isLost = false;
let nested = 0;
let isRightDown = false;
let isOver = false;

/** By the clock and by the time that events carry, which some tests set. */
const clocks = () => [performance.now(), new Event("time").timeStamp];
const sceneNow = () => JSON.stringify(h.elements);
const patchNow = () => {
  const patch: { [key: string]: unknown } = {};
  for (const key of PATCHABLE) {
    const now = JSON.stringify(h.state[key]);
    if (now !== stateThen[key]) patch[key] = h.state[key];
    stateThen[key] = now;
  }
  const { elementId: id, isEditing } = h.state.selectedLinearElement ?? {};
  const line = JSON.stringify(id ? { id, isEditing } : null);
  if (line !== lineThen) patch.selectedLinearElement = JSON.parse(line);
  lineThen = line;
  const arcUnit = editorJotaiStore.get(arcUnitAtom);
  if (arcUnit !== arcUnitThen) patch.arcUnit = arcUnitThen = arcUnit;
  const images = JSON.stringify(imageSizes());
  if (images !== imagesThen) Object.assign(patch, imageSizes());
  imagesThen = images;
  return patch;
};

/** Tests open it without an event. */
const isPopupOpen = () => Boolean(editorJotaiStore.get(convertElementTypePopupAtom));

const finish = () => {
  if (current && recorder?.steps.length) recorded.push({ ...current, steps: recorder.steps, after: recorder.after });
  current = recorder = app = null;
  isRightDown = false;
};

const passed = () => {
  const wait = Math.round(Math.max(...clocks().map((now, i) => now - before[i]!)));
  return wait >= 16 && wait < 10_000 && { wait };
};

/** Starts a case when the test has a new editor, and writes down what it changed since the last event. */
const catchUp = () => {
  if (app !== h.app) {
    finish();
    const name = expect.getState().currentTestName!;
    app = h.app;
    isLost = Boolean(only && !name.includes(only)) || SKIPPED.some(part => name.includes(part)) || !h.app.isInteractionEnabled();
    if (isLost) return;
    recorder = new Recorder(watch);
    stateThen = {};
    lineThen = "null";
    arcUnitThen = "percent";
    imagesThen = "{}";
    isPopupOpenThen = false;
    followSketch();
    const state = patchNow();
    const elements = JSON.parse(sceneNow());
    h.app.store.scheduleAction(CaptureUpdateAction.NEVER);
    h.app.store.commit(h.app.scene.getElementsMapIncludingDeleted(), h.state);
    h.history.clear();
    const start = recorder.begin();
    // Drawn ids would be drawn again by the replayer. Names like "frame" are values of other properties too.
    const hasOwnNames = !elements.every(({ id }: { id: string }) => /^id\d+$/.test(id));
    current = { name, formFactor: h.app.editorInterface.formFactor, elements: hasOwnNames ? elements : recorder.rename(elements), state: recorder.patch(state as Partial<AppState>), before: start };
  } else if (!isLost && recorder) {
    const scene = sceneNow();
    const tool = h.state.activeTool.type;
    const isNewTool = tool !== toolThen;
    const state = patchNow();
    const isChanged = scene !== sceneThen;
    if (isChanged || Object.keys(state).length) {
      if (h.history.undoStack.length !== undoThen) { isLost = true; return; }
      // `CaptureUpdateAction.NEVER`: the store has taken the change in already.
      const { elements: seen } = h.app.store.snapshot;
      const versions = new Map((JSON.parse(sceneThen) as { id: string; version: number }[]).map(({ id, version }) => [id, version]));
      const isNever = isChanged && h.elements.every(({ id, version }) => versions.get(id) === version || seen.get(id)?.version === version);
      recorder.nameAll();
      recorder.write({
        do: "set", ...(isNewTool && { tool }), ...(isNever && { never: true }), ...(isChanged && { elements: recorder.rename(JSON.parse(scene)) }), state: recorder.patch(state as Partial<AppState>),
      });
    }
  }
  if (isPopupOpen() !== isPopupOpenThen) isLost = true;
};

/** Tests hand points to a sketch without moving the pointer, and lose a release by asking for what makes up for it. */
const followSketch = () => {
  const { trail } = h.app.drawShape;
  const addPoint = trail.addPointToPath.bind(trail);
  trail.addPointToPath = (x, y, ...rest) => {
    if (nested) addPoint(x, y, ...rest);
    else fireEvent.pointerMove(GlobalTestState.interactiveCanvas, { clientX: x, clientY: y });
  };
  const own = h.app as unknown as { maybeCleanupAfterMissingPointerUp(event: PointerEvent | null): void };
  const cleanUp = own.maybeCleanupAfterMissingPointerUp;
  own.maybeCleanupAfterMissingPointerUp = event => {
    if (nested) cleanUp(event);
    else played(null, () => { cleanUp(event); });
  };
};

const settled = () => {
  sceneThen = sceneNow();
  patchNow();
  isPopupOpenThen = isPopupOpen();
  toolThen = h.state.activeTool.type;
  undoThen = h.history.undoStack.length;
  before = clocks();
};

/** An action that the test ran within an `act` of its own, which holds back what React does until it is over. */
let acted: Exclude<Step, null> | null = null;
const writeActed = () => {
  if (acted) recorder?.write(acted);
  if (acted) settled();
  acted = null;
};

type Step = { [key: string]: unknown; do: string } | null;
/** Plays a step with the events the test meant, or lets the event through where there is no step for it. */
const played = (step: Step | (() => Step), play: () => void | (() => void)[]) => {
  if (nested || isOver) return play();
  writeActed();
  catchUp();
  const waited = passed();
  nested++;
  try {
    let events: void | (() => void)[] = [];
    act(() => { events = play(); });
    for (const event of events ?? []) act(event);
  } finally {
    nested--;
  }
  const what = typeof step === "function" ? step() : step;
  if (isLost) return;
  if (!what) {
    // A button that changes nothing but settings, which the next step starts with.
    isLost = !recorder?.isAsNoted();
    return;
  }
  recorder?.write({ ...what, ...waited });
  settled();
};

/** Works a control of the interface: the step is the actions that came of it. */
const worked = (play: () => void, via?: "contextMenu") => {
  let asked: ReturnType<typeof actionsAsked>;
  played(() => {
    asked.stop();
    return asked.actions.length ? { do: "actions", via, actions: asked.actions } : null;
  }, () => { asked = actionsAsked(play); });
};

/** Before the editor is gone. Tests of a panel often only look at it after they changed the state. */
const atEnd = () => {
  if (watch && !isLost && document.querySelector(".excalidraw")) {
    played({ do: "wait" }, () => {});
  }
  writeActed();
  finish();
  isOver = true;
};

const modsOf = (event: any = {}) => ["shift", "ctrl", "alt"].filter(mod => event[`${mod}Key`] || (mod === "ctrl" && event.metaKey)).join(" ") || undefined;
const isCanvas = (target: unknown) => target === GlobalTestState.interactiveCanvas;
const original = { ...fireEvent };

for (const [name, phase] of [["pointerDown", "down"], ["pointerMove", "move"], ["pointerUp", "up"], ["pointerCancel", "cancel"]] as const) {
  fireEvent[name] = ((target: Element, event: any = {}) => {
    if (nested || !isCanvas(target)) return nested ? original[name](target, event) : played(null, () => { original[name](target, event); });
    const { clientX: x = 0, clientY: y = 0, pointerType, pointerId, button, buttons } = event;
    if (button === 2) isRightDown = phase === "down";
    const options = {
      ...(button > 0 && { button }), ...(pointerType && pointerType !== "mouse" && { device: pointerType }),
      ...(pointerId > 1 && { id: pointerId }), ...(buttons !== undefined && { buttons }), mods: modsOf(event),
    };
    played({ do: phase, x, y, ...options }, () => (recorder ?? new Recorder()).pointerEvents(phase, x, y, options));
    return true;
  }) as any;
}
// The pointer events say where the mouse is; see `Recorder.pointerEvents`.
fireEvent.mouseMove = ((target: Element, event: any) => (nested || !(target as unknown === document) ? original.mouseMove(target, event) : true)) as any;
fireEvent.doubleClick = ((target: Element, event: any = {}) => {
  if (nested || !isCanvas(target)) return original.doubleClick(target, event);
  fireEvent.pointerDown(target, event);
  fireEvent.pointerUp(target, event);
  const { clientX: x = 0, clientY: y = 0 } = event;
  for (const phase of ["down", "up"] as const) {
    const options = { clicks: 2, mods: modsOf(event) };
    played({ do: phase, x, y, ...options }, () => (recorder ?? new Recorder()).pointerEvents(phase, x, y, options));
  }
  return true;
}) as any;
fireEvent.contextMenu = ((target: Element, event: any = {}) => {
  if (nested || !isCanvas(target)) return original.contextMenu(target, event);
  // The press has asked for the menu already.
  if (isRightDown) return true;
  fireEvent.pointerDown(target, { ...event, button: 2, buttons: 2 });
  return fireEvent.pointerUp(target, { ...event, button: 2, buttons: 0 });
}) as any;
fireEvent.wheel = ((target: Element, event: any = {}) => {
  if (nested) return original.wheel(target, event);
  const { clientX: x = 0, clientY: y = 0, deltaX: dx = 0, deltaY: dy = 0, deltaMode, buttons } = event;
  played(isCanvas(target) && !deltaMode ? { do: "wheel", x, y, dx, dy, buttons, mods: modsOf(event) } : null, () => { original.wheel(target, event); });
  return true;
}) as any;
/** What was typed into a field of the stats panel and not entered yet. */
let typed: { property: string; text: string } | null = null;

for (const name of ["keyDown", "keyUp"] as const) {
  fireEvent[name] = ((target: Element, event: any = {}) => {
    if (nested) return original[name](target, event);
    if (name === "keyDown" && event.key === "Enter" && typed && statsPropertyOf(target)) {
      played({ do: "stats", ...typed, by: "enter" }, () => { original[name](target, event); });
      typed = null;
      return true;
    }
    const code = event.code ?? codeOf(event.key ?? "");
    const key = event.key ?? /^(?:Key|Digit)(.)$/.exec(code)?.[1]?.toLowerCase() ?? code;
    const isFor = h.app.props.handleKeyboardGlobally && [document, window, document.body].includes(target as any);
    played(isFor ? { do: "key", key, code, ...(name === "keyUp" && { up: true }), ...(event.repeat && { repeat: true }), mods: modsOf(event) } : null, () => {
      original[name](target, { ...event, key, code });
    });
    return true;
  }) as any;
}
fireEvent.click = ((target: Element, event: any) => {
  if (nested) return original.click(target, event);
  if (target?.matches?.(".App-toolbar__extra-tools-trigger")) return original.click(target, event);
  const button = /^toolbar-(\w+)$/.exec(target?.getAttribute?.("data-testid") ?? "")?.[1];
  const tool = Object.values(TOOL_TYPE).find(type => type.toLowerCase() === button?.toLowerCase());
  // A radio button that is on already.
  if (tool === h.state.activeTool.type) return original.click(target, event);
  const step = button === "lock" ? { do: "key", key: "q", code: "KeyQ" } : tool ? { do: "tool", tool } : null;
  if (step || isCanvas(target)) played(step, () => { original.click(target, event); });
  else worked(() => { original.click(target, event); }, target.closest?.(".context-menu") ? "contextMenu" : undefined);
  return true;
}) as any;
fireEvent.change = ((target: Element, event: any) => {
  if (nested) return original.change(target, event);
  const property = statsPropertyOf(target);
  if (property) typed = { property, text: String(event?.target?.value) };
  worked(() => { original.change(target, event); });
  return true;
}) as any;

const { updateInput } = UI;
UI.updateInput = (input, value) => {
  const property = statsPropertyOf(input);
  const isEdited = property && input.value !== String(value);
  played(isEdited ? { do: "stats", property, text: String(value), by: "blur" } : null, () => { updateInput(input, value); });
};

/** Dragging the label of a field of the stats panel. */
let isDraggingLabel = false;
for (const [name, drag] of [["pointerDown", "start"], ["pointerMove", "move"], ["pointerUp", "end"]] as const) {
  const onCanvas = fireEvent[name];
  fireEvent[name] = ((target: Element, event: any = {}) => {
    const property = !nested && drag === "start" && target.matches?.(".drag-input-label") ? statsPropertyOf(target) : undefined;
    if (nested || (!property && !(isDraggingLabel && target as unknown === window))) return onCanvas(target, event);
    isDraggingLabel = drag !== "end";
    const at = drag === "move" ? { x: event.clientX ?? 0, ...(event.shiftKey && { shift: true }) } : {};
    played({ do: "stats", drag, ...(property && { property }), ...at }, () => { original[name](target, event); });
    return true;
  }) as any;
}

for (const change of ["updateScene", "setAppState", "setElements", "updateElement"] as const) {
  const make = API[change] as (...args: any[]) => any;
  API[change] = ((...args: any[]) => {
    writeActed();
    return make(...args);
  }) as any;
}

const { executeAction } = ActionManager.prototype;
ActionManager.prototype.executeAction = function (this: ActionManager, action, source, value) {
  const play = () => { executeAction.call(this, action, source, value as any); };
  if (nested || isOver) return play();
  writeActed();
  catchUp();
  const waited = passed();
  nested++;
  play();
  nested--;
  const hasValue = value != null && !("clipboardData" in Object(value));
  if (!isLost) acted = { do: "action", name: action.name, ...(hasValue && { value }), ...waited };
} as typeof executeAction;
for (const name of ["touchStart", "touchMove", "touchEnd", "drop", "input", "paste"] as const) {
  fireEvent[name] = ((target: Element, event: any) => {
    if (nested) return original[name](target, event);
    played(null, () => { original[name](target, event); });
    return true;
  }) as any;
}

const ending = (run: any) => new Proxy(run, {
  apply: (target, self, args) => target.apply(self, args.map((arg: unknown) => (typeof arg !== "function" ? arg : async (...given: unknown[]) => {
    try { await arg(...given); } finally { atEnd(); }
  }))),
});
Object.assign(globalThis, { it: ending(it), test: ending(test) });

// Snapshots differ in this setting, and a test that throws records no further. `waitFor` repeats what throws.
const strict = globalThis.expect;
const { asyncWrapper } = getConfig();
let waits = 0;
configure({
  asyncWrapper: async wait => {
    waits++;
    try { return await asyncWrapper(wait); } finally { waits--; }
  },
});
globalThis.expect = new Proxy(strict, { apply: (_, __, [value, message]) => (waits ? strict : strict.soft)(value, message) });

beforeEach(() => {
  isOver = false;
  // A failed snapshot leaves the editor of the test before.
  unmountComponent();
  setCustomTextMetricsProvider({
    getLineWidth(text, font) {
      const key = `${font}\n${text}`;
      const width = widths[key];
      if (width !== undefined) return width;
      missing.add(key);
      return text.length * parseFloat(font) * 0.5;
    },
  });
});

await import(/* @vite-ignore */ `${process.cwd()}/packages/excalidraw/tests/${suite}.test.tsx`);

afterEach(finish);
afterAll(() => {
  writeFileSync(`${out}/${file}.json`, `${JSON.stringify(recorded)}\n`);
  writeFileSync(`${out}/${file}.missing.json`, JSON.stringify([...missing]));
});
