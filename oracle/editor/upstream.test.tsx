/**
 * Records what upstream's own tests do to the `App`: the test file `REPLAY_UPSTREAM` runs with the events it fires
 * written down as the steps of a script, and what it changes without events as `set` steps. A case ends where the test
 * leaves the canvas, for a text field or a panel. What the tests assert does not matter here; the replay compares more.
 */
import "./screen";

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { TOOL_TYPE } from "@excalidraw/common";
import { setCustomTextMetricsProvider } from "@excalidraw/element";
import { flushSync } from "react-dom";

import { CaptureUpdateAction } from "@excalidraw/history";

import { act, fireEvent, GlobalTestState } from "../test-utils";
import { codeOf, Recorder } from "./recorder";

import type { AppState } from "../../types";

const { h } = window;
const out = process.env.REPLAY_OUT!;
const suite = process.env.REPLAY_UPSTREAM!;
const file = suite.split("/").at(-1);
const only = process.env.REPLAY_CASE;

/** Tools and settings that a host page forces on the editor, which this one does not have, and what React batches. */
const SKIPPED = ["props.activeTool", "custom tool", "in the same React flush"];

/** The state that `patch_state` in `replay_state_tests.blood` can set. */
const PATCHABLE = [
  "selectedElementIds", "previousSelectedElementIds", "selectedGroupIds", "editingGroupId", "croppingElementId", "editingFrame",
  "activeLockedId", "scrollX", "scrollY", "zoom", "gridSize", "gridStep", "gridModeEnabled", "objectsSnapModeEnabled",
  "viewModeEnabled", "zenModeEnabled", "penMode", "penDetected", "showHints", "theme", "boxSelectionMode", "inputDevice",
  "bindingPreference", "isBindingEnabled", "isMidpointSnappingEnabled", "currentItemArrowType", "currentItemStartArrowhead",
  "currentItemEndArrowhead", "currentItemStrokeVariability", "currentItemStrokeWidthKey", "currentItemRoundness",
  "currentItemBackgroundColor", "currentItemStrokeColor", "preferredSelectionTool",
  "width", "height", "offsetLeft", "offsetTop", "activeTool", "currentItemFontSize", "currentItemFontFamily", "currentItemTextAlign",
] as const satisfies readonly (keyof AppState)[];

const widths: Record<string, number> = existsSync(`${out}/widths.json`) ? JSON.parse(readFileSync(`${out}/widths.json`, "utf8")) : {};
const missing = new Set<string>();
const recorded: object[] = [];

let app: unknown = null;
let recorder: Recorder | null = null;
let current: { [key: string]: unknown } | null = null;
let stateThen: { [key: string]: string } = {};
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
  return patch;
};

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
    const state = patchNow();
    const elements = JSON.parse(sceneNow());
    h.app.store.scheduleAction(CaptureUpdateAction.NEVER);
    h.app.store.commit(h.app.scene.getElementsMapIncludingDeleted(), h.state);
    h.history.clear();
    const start = recorder.begin();
    current = { name, formFactor: h.app.editorInterface.formFactor, elements, state: recorder.patch(state as Partial<AppState>), before: start };
  } else if (!isLost && recorder) {
    catchUpText();
    const scene = sceneNow();
    const tool = h.state.activeTool.type;
    const isNewTool = tool !== toolThen;
    const state = patchNow();
    const isChanged = scene !== sceneThen;
    if (isChanged || Object.keys(state).length) {
      if (h.history.undoStack.length !== undoThen) { isLost = true; return; }
      recorder.nameAll();
      recorder.write({
        do: "set", ...(isNewTool && { tool }), ...(isChanged && { elements: recorder.rename(JSON.parse(scene)) }), state: recorder.patch(state as Partial<AppState>),
      });
    }
  }
};

const settled = () => {
  sceneThen = sceneNow();
  patchNow();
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
  if (!step) isLost = true;
  else recorder?.write({ ...step, ...(waited >= 16 && waited < 10_000 && { wait: waited }) });
  settled();
};

const modsOf = (event: any = {}) => ["shift", "ctrl", "alt"].filter(mod => event[`${mod}Key`] || (mod === "ctrl" && event.metaKey)).join(" ") || undefined;
/** The text being edited is above the canvas; which of them a press goes to, `pointerEvents` finds out by itself. */
const isCanvas = (target: unknown) => target === GlobalTestState.interactiveCanvas || isTyping(target);
const isTyping = (target: unknown): target is HTMLTextAreaElement => target instanceof HTMLTextAreaElement && target === recorder?.typing;
const original = { ...fireEvent };

for (const [name, phase] of [["pointerDown", "down"], ["pointerMove", "move"], ["pointerUp", "up"], ["pointerCancel", "cancel"]] as const) {
  fireEvent[name] = ((target: Element, event: any = {}) => {
    if (nested || !isCanvas(target)) return nested ? original[name](target, event) : played(null, () => { original[name](target, event); });
    const { clientX: x = 0, clientY: y = 0, pointerType, pointerId, button, buttons } = event;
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
    const isFor = recorder?.typing ? isTyping(target) : [document, window, document.body].includes(target as any);
    played(isFor ? { do: "key", key, code, ...(name === "keyUp" && { up: true }), mods: modsOf(event) } : null, () => {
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
  const menuItem = target?.closest?.(".context-menu") && target.closest("[data-testid]")?.getAttribute("data-testid");
  const step = menuItem ? { do: "menu", name: menuItem } : button === "lock" ? { do: "key", key: "q", code: "KeyQ" } : tool ? { do: "tool", tool } : "action";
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

// A script goes on after what upstream expects of other fonts than ours.
globalThis.expect = new Proxy(expect, { apply: (_, __, args: Parameters<typeof expect>) => expect.soft(...args) });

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

await (suite.includes("Wysiwyg") ? import(`../../wysiwyg/${suite}.test.tsx`) : import(`../${suite}.test.tsx`));

afterEach(finish);
afterAll(() => {
  writeFileSync(`${out}/${file}.json`, `${JSON.stringify(recorded)}\n`);
  writeFileSync(`${out}/${file}.missing.json`, JSON.stringify([...missing]));
});
