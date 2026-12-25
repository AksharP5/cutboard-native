/**
 * Records what upstream's own tests do to the `App`: the test file `REPLAY_UPSTREAM` runs with the events it fires
 * written down as the steps of a script, and what it changes without events as `set` steps. A case ends where the test
 * leaves the canvas, for a text field or a panel. A test goes on when an assertion fails, as what it asserts does not
 * matter here; the replay compares more.
 */
import "./screen";

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { TOOL_TYPE } from "@excalidraw/common";
import { setCustomTextMetricsProvider } from "@excalidraw/element";
import { flushSync } from "react-dom";

import { CaptureUpdateAction } from "@excalidraw/history";

import { configure, getConfig } from "@testing-library/react";

import { act, fireEvent, GlobalTestState } from "../test-utils";
import { convertElementTypePopupAtom } from "../../components/ConvertElementTypePopup";
import { editorJotaiStore } from "../../editor-jotai";
import { arcUnitAtom } from "../../ellipseArcUnit";
import { codeOf, imageSizes, Recorder } from "./recorder";

import type { AppState } from "../../types";

const { h } = window;
const out = process.env.REPLAY_OUT!;
/** Such as `move`, or `element/resize`. */
const suite = process.env.REPLAY_UPSTREAM!;
const file = suite.split("/").at(-1)!;
const only = process.env.REPLAY_CASE;

/** What no person can do: settings that a host page forces, what React batches, and changes undone before the next event. */
const UNREACHABLE = ["props.activeTool", "custom tool", "in the same React flush", "toggling `interaction`", "props.onDuplicate", "until an animated lock settles",
  "once the selection changed", "drops plain text instead of binding the endpoint"];
/** The view follows the caret out of sight in a browser, and jsdom has no caret to follow. */
const TALLER_THAN_VIEW = ["when height is updated while editing the text", "shrink a bound-text container using a custom font"];
/** Looks at the label before the timer that finishes the line. `texting` has what is left after it. */
const BEFORE_TIMER = ["should return correct position for arrow with even points"];
const SKIPPED = [...UNREACHABLE, ...TALLER_THAN_VIEW, ...BEFORE_TIMER];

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
let areaListening: HTMLTextAreaElement | null = null;
let areaThen: { area?: HTMLTextAreaElement | null; value: string; from: number; to: number } = { value: "", from: 0, to: 0 };
let toolThen = "";
let before = [0, 0];
/** The test is somewhere a script cannot follow. */
let isLost = false;
let nested = 0;
let isDown = false;
let performed: { [key: string]: unknown; do: string } | null = null;
let isRightDown = false;
let isToolDragged = false;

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

/** A test that sets the text or the selection of the text area by itself: written, and selected, in the script. */
const catchUpText = () => {
  const area = recorder?.typing;
  if (!area) return;
  const { value, selectionStart, selectionEnd } = area;
  const bytes = (end: number) => new TextEncoder().encode(value.slice(0, end)).length;
  if (value !== areaThen.value) {
    original.input(area);
    area.setSelectionRange(selectionStart, selectionEnd);
    recorder!.write({ do: "write", text: value });
    settled();
    // Where a script leaves the caret after writing.
    areaThen = { ...areaThen, value, from: value.length, to: value.length };
  }
  if (selectionStart !== areaThen.from || selectionEnd !== areaThen.to) {
    recorder!.write({ do: "select", from: bytes(selectionStart), to: bytes(selectionEnd) });
    settled();
  }
};

/** Starts a case when the test has a new editor, and writes down what it changed since the last event. */
const catchUp = () => {
  if (app !== h.app) {
    finish();
    const name = expect.getState().currentTestName!;
    app = h.app;
    isLost = Boolean(only && !name.includes(only)) || SKIPPED.some(part => name.includes(part)) || !h.app.isInteractionEnabled();
    if (isLost) return;
    recorder = new Recorder();
    watchActions();
    stateThen = {};
    // What earlier cases tapped is kept in the module.
    (h.app.constructor as unknown as { resetTapTwice(): void }).resetTapTwice();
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
    catchUpText();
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
  const area = recorder?.typing;
  if (area !== areaThen.area) requestAnimationFrame(() => { areaListening = area ?? null; });
  areaThen = { area, value: area?.value ?? "", from: area?.selectionStart ?? 0, to: area?.selectionEnd ?? 0 };
  before = clocks();
};

/** What a button of a panel, or the test itself, makes the action manager do. */
const watchActions = () => {
  const { actionManager } = h.app;
  for (const action of Object.values(actionManager.actions)) {
    if (!action || "watched" in action.perform) continue;
    const { perform } = action;
    const watched = (...args: Parameters<typeof perform>) => {
      performed ??= { do: "action", name: action.name, ...(args[2] !== null && args[2] !== undefined && { value: args[2] }) };
      return perform(...args);
    };
    action.perform = Object.assign(watched, { watched: true });
  }
  if (Object.hasOwn(actionManager, "executeAction")) return;
  const execute = actionManager.executeAction.bind(actionManager);
  actionManager.executeAction = ((...args: Parameters<typeof execute>) => {
    if (nested) return execute(...args);
    // The test calls it in an `act` of its own, which would hold back what follows from it.
    played("action", () => { flushSync(() => execute(...args)); });
  }) as typeof execute;
};

/** Plays a step with the events the test meant, or lets the event through where there is no step for it. */
const played = (given: { [key: string]: unknown; do: string } | "action" | null, play: () => void | (() => void)[]) => {
  if (nested) return play();
  catchUp();
  const waited = Math.round(Math.max(...clocks().map((now, i) => now - before[i]!)));
  performed = null;
  nested++;
  try {
    const events = play();
    for (const event of events ?? []) act(event);
  } finally {
    nested--;
  }
  if (isLost) return;
  const step = given === "action" ? performed as { do: string } | null : given;
  if (!step) {
    // A button that changes nothing but settings, which the next step starts with.
    isLost = !recorder?.isAsNoted();
    return;
  }
  recorder?.write({ ...step, ...(waited >= 16 && waited < 10_000 && { wait: waited }) });
  settled();
};

const modsOf = (event: any = {}) => ["shift", "ctrl", "alt"].filter(mod => event[`${mod}Key`] || (mod === "ctrl" && event.metaKey)).join(" ") || undefined;
/** The text being edited is above the canvas; which of them a press goes to, `pointerEvents` finds out by itself. */
const isCanvas = (target: unknown) => target === GlobalTestState.interactiveCanvas || isTyping(target);
const isTyping = (target: unknown): target is HTMLTextAreaElement => target instanceof HTMLTextAreaElement && target === recorder?.typing;
/** The tool of a button in the toolbar. */
const toolOf = (target: Element) => {
  const button = /^toolbar-(\w+)$/.exec(target?.getAttribute?.("data-testid") ?? "")?.[1]?.toLowerCase();
  return Object.values(TOOL_TYPE).find(type => type.toLowerCase() === button);
};
const original = { ...fireEvent };

for (const [name, phase] of [["pointerDown", "down"], ["pointerMove", "move"], ["pointerUp", "up"], ["pointerCancel", "cancel"]] as const) {
  fireEvent[name] = ((target: Element, event: any = {}) => {
    if (nested) return original[name](target, event);
    const { clientX: x = 0, clientY: y = 0, pointerType, pointerId, button, buttons } = event;
    if (!isCanvas(target)) {
      const tool = phase === "down" && toolOf(target);
      const step = tool ? { do: "dragTool", tool, x, y } : phase === "move" && isToolDragged ? { do: "move", x, y } : null;
      if (phase !== "move") isToolDragged = Boolean(tool);
      return played(step, () => { original[name](target, event); });
    }
    isToolDragged &&= phase === "move";
    // The text area listens to presses beside it from the next frame on. Nobody is as quick as that.
    if (phase === "down" && recorder?.typing && recorder.typing !== areaListening) return true;
    if (button === 2) isRightDown = phase === "down";
    if (phase !== "move") isDown = phase === "down";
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
for (const name of ["keyDown", "keyUp"] as const) {
  fireEvent[name] = ((target: Element, event: any = {}) => {
    if (nested) return original[name](target, event);
    const code = event.code ?? codeOf(event.key ?? "");
    const key = event.key ?? /^(?:Key|Digit)(.)$/.exec(code)?.[1]?.toLowerCase() ?? code;
    const isFor = recorder?.typing ? isTyping(target) : h.app.props.handleKeyboardGlobally && [document, window, document.body].includes(target as any);
    played(isFor ? { do: "key", key, code, ...(name === "keyUp" && { up: true }), ...(event.repeat && { repeat: true }), mods: modsOf(event) } : null, () => {
      original[name](target, { ...event, key, code });
    });
    return true;
  }) as any;
}
fireEvent.click = ((target: Element, event: any) => {
  if (nested) return original.click(target, event);
  if (target?.matches?.(".App-toolbar__extra-tools-trigger")) return original.click(target, event);
  const tool = toolOf(target);
  // A test may still hold an item of a menu that has closed.
  const menuItem = target?.isConnected && target.closest?.(".context-menu") && target.closest("[data-testid]")?.getAttribute("data-testid");
  // A radio button that is on already.
  if (tool === h.state.activeTool.type) return original.click(target, event);
  const step = menuItem ? { do: "menu", name: menuItem } : target?.matches?.("[data-testid=toolbar-lock]") ? { do: "key", key: "q", code: "KeyQ" } : tool ? { do: "tool", tool } : "action";
  played(step, () => { original.click(target, event); });
  return true;
}) as any;
fireEvent.input = ((target: Element, event: any) => {
  if (nested) return original.input(target, event);
  const text = event?.target?.value;
  played(isTyping(target) && text !== undefined ? { do: "write", text } : null, () => { original.input(target, event); });
  return true;
}) as any;
fireEvent.blur = ((target: Element, event: any) => {
  if (nested) return original.blur(target, event);
  // A press beside the text has done this already.
  if (target as unknown !== window && !isTyping(target) || isDown) return original.blur(target, event);
  // The window goes away: the text area stays the active element.
  played({ do: "away" }, () => { original.blur(target, event); });
  return true;
}) as any;
const { blur } = HTMLTextAreaElement.prototype;
HTMLTextAreaElement.prototype.blur = function () {
  if (nested || !isTyping(this)) return blur.call(this);
  played({ do: "leave" }, () => { blur.call(this); });
};
fireEvent.focus = ((target: Element, event: any) => {
  if (nested || target as unknown !== window) return original.focus(target, event);
  played({ do: "back" }, () => { original.focus(target, event); });
  return true;
}) as any;
for (const name of ["touchStart", "touchMove", "touchEnd", "drop", "change", "paste"] as const) {
  fireEvent[name] = ((target: Element, event: any) => {
    if (nested) return original[name](target, event);
    played(null, () => { original[name](target, event); });
    return true;
  }) as any;
}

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
