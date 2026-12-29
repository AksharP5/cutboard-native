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
import { flushSync } from "react-dom";

import { CaptureUpdateAction } from "@excalidraw/history";
import { ActionManager } from "../../actions/manager";

import { configure, getConfig } from "@testing-library/react";

import { act, fireEvent, GlobalTestState, unmountComponent } from "../test-utils";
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
/** The real clock, whatever a test makes of `performance`. */
const realNow = performance.now.bind(performance);
const soon = globalThis.setImmediate;
/** Whether the line of a test, or of its helpers, made the call, rather than the editor. */
const isFromTest = () => /\/tests\/(?!replay-)|\.test\.tsx/.test(new Error().stack!.split("\n")[3] ?? "");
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
const watch = WATCHES[file];

/** What no person can do: settings that a host page forces, what React batches, and changes undone before the next event. */
const UNREACHABLE = ["props.activeTool", "custom tool", "in the same React flush", "toggling `interaction`", "props.onDuplicate", "until an animated lock settles", "host-swapped duplicates",
  "once the selection changed", "drops plain text instead of binding the endpoint"];
/** The view follows the caret out of sight in a browser, and jsdom has no caret to follow. */
const LARGER_THAN_VIEW = ["when height is updated while editing the text", "shrink a bound-text container using a custom font"];
/** Cases that end where they type, and why. */
const PAST_VIEW = "the text grows out of the view";
const ENDS_TYPING: Record<string, string> = {
  "attached while typing grows it": PAST_VIEW,
  "not cut the editor off at the viewport's edges": PAST_VIEW,
  "submits active text editing when entering view mode": PAST_VIEW,
  "when a text that starts wrapping is taller than the view": PAST_VIEW,
  "find the caret in a bidirectional line": "the test makes up where the browser puts the caret",
};
/** Looks at the label before the timer that finishes the line. `texting` has what is left after it. */
const BEFORE_TIMER = ["should return correct position for arrow with even points"];
/** Start with a dropped file, of which only what it left would be in the script. `files` and `images` have drops. */
const AFTER_DROP = ["on scene import via drag&drop", "on image drag&drop"];
const SKIPPED = [...UNREACHABLE, ...LARGER_THAN_VIEW, ...BEFORE_TIMER, ...AFTER_DROP];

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

/** What an editor assumes until it is told. */
const PANELS_AT_START = JSON.stringify({ stylesPanel: [0, 0, 216, 0] });

const widths: Record<string, number> = existsSync(`${out}/widths.json`) ? JSON.parse(readFileSync(`${out}/widths.json`, "utf8")) : {};
const missing = new Set<string>();
const recorded: object[] = [];

let app: unknown = null;
let recorder: Recorder | null = null;
let current: { [key: string]: unknown } | null = null;
let stateThen: { [key: string]: string } = {};
let arcUnitThen = "percent";
let imagesThen = "{}";
let panelsThen = PANELS_AT_START;
let isPopupOpenThen = false;
let lineThen = "null";
let sceneThen = "";
let undoThen = 0;
let areaListening: HTMLTextAreaElement | null = null;
let areaThen: { area?: HTMLTextAreaElement | null; value: string; from: number; to: number } = { value: "", from: 0, to: 0 };
let toolThen = "";
let before = [0, 0];
let realBefore = 0;
/** Timers and frames had a chance to run since the last step. */
let hasTurned = false;
/** The test is somewhere a script cannot follow. */
let isLost = false;
let isOver = false;
let nested = 0;
let isDown = false;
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

/** The script ends here, as far as it has come. */
const lose = (why: string) => {
  if (!isLost) console.log(`[ends] ${expect.getState().currentTestName}, after ${recorder?.steps.length ?? 0} steps: ${why}`);
  isLost = true;
};

const finish = () => {
  if (current && recorder?.steps.length) recorded.push({ ...current, steps: recorder.steps, after: recorder.after });
  current = recorder = app = null;
  isRightDown = false;
};

/** Where the panels are that a text is kept clear of, as `SidePanels` in `text_view.blood` has them. */
const panelsNow = () => {
  const { text, viewport, state, editorInterface } = h.app;
  const boxOf = (name: "sidebar" | "stats" | "stylesPanel") => {
    const rect = viewport.getSideUIRect(name);
    return rect && rect.right > rect.left ? [rect.left, rect.top, rect.right, rect.bottom] : undefined;
  };
  // Where a hidden one would be.
  const reserved = () => {
    if (editorInterface.formFactor === "phone" || viewport.getSideUIRect("stylesPanel")) return undefined;
    const { side, offset } = viewport["getReservedSide"]("stylesPanel");
    return side === "left" ? [0, 0, offset, 0] : [state.width - offset, 0, state.width, 0];
  };
  const hasStyles = text.getTextSidePanels().includes("stylesPanel");
  return JSON.stringify({ sidebar: boxOf("sidebar"), stats: boxOf("stats"), stylesPanel: hasStyles ? boxOf("stylesPanel") ?? reserved() : undefined });
};
/** The panels only matter to a text that grows. */
const catchUpPanels = () => {
  if (!recorder?.typing) return;
  const now = panelsNow();
  if (now !== panelsThen) recorder.write({ do: "panels", ...JSON.parse(now) });
  panelsThen = now;
};

/** A test that sets the text or the selection of the text area by itself: written, and selected, in the script. */
const catchUpText = () => {
  const area = recorder?.typing;
  if (!area) return;
  const { value, selectionStart, selectionEnd } = area;
  const edited = h.elements.find(({ id }) => id === h.state.editingTextElement?.id);
  if (value !== areaThen.value && edited?.type === "text" && edited.originalText === value) {
    // Not the test: the editor took it over from a change of the scene, which is a step of its own.
    areaThen = { ...areaThen, value, from: selectionStart, to: selectionEnd };
    return;
  }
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
    isLost = Boolean(only && !name.includes(only));
    if (SKIPPED.some(part => name.includes(part))) lose("skipped");
    if (!h.app.isInteractionEnabled()) lose("the host page switched the editor off");
    if (isLost) return;
    recorder = new Recorder(watch);
    stateThen = {};
    // What earlier cases tapped is kept in the module.
    (h.app.constructor as unknown as { resetTapTwice(): void }).resetTapTwice();
    lineThen = "null";
    arcUnitThen = "percent";
    imagesThen = "{}";
    panelsThen = PANELS_AT_START;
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
      if (h.history.undoStack.length !== undoThen) return lose("the test changed the scene with an undo step of its own");
      // `CaptureUpdateAction.NEVER`: the store has taken the change in already.
      const { elements: seen } = h.app.store.snapshot;
      const versions = new Map((JSON.parse(sceneThen) as { id: string; version: number }[]).map(({ id, version }) => [id, version]));
      const isNever = isChanged && h.elements.every(({ id, version }) => versions.get(id) === version || seen.get(id)?.version === version);
      recorder.nameAll();
      recorder.write({
        do: "set", ...(isNewTool && { tool }), ...(isNever && { never: true }), ...(isChanged && { elements: recorder.rename(JSON.parse(scene)) }), state: recorder.patch(state as Partial<AppState>),
      });
      sceneThen = scene;
      toolThen = tool;
    }
    catchUpPanels();
  }
  if (isPopupOpen() !== isPopupOpenThen) lose("the test opened the popup that converts shapes");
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
    if (nested || !isFromTest()) cleanUp(event);
    else played("a release asked for by the test", null, () => { flushSync(() => cleanUp(event)); });
  };
  const setActiveTool = h.app.setActiveTool.bind(h.app);
  h.app.setActiveTool = ((...args: Parameters<typeof setActiveTool>) => {
    const { type, locked, ...others } = args[0];
    const isPlain = args.length === 1 && !Object.keys(others).length;
    if (nested || !isFromTest() || !isPlain) return setActiveTool(...args);
    played("a tool set by the test", { do: "tool", tool: type, ...(locked !== undefined && { locked }) }, () => { flushSync(() => setActiveTool(...args)); });
  }) as typeof setActiveTool;
  // Outside of an event React would only take it in after the next one.
  const setState = h.app.setState.bind(h.app);
  h.app.setState = ((...args: Parameters<typeof setState>) => {
    if (nested || !isFromTest()) return setState(...args);
    flushSync(() => setState(...args));
  }) as typeof setState;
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
  realBefore = realNow();
  before = clocks();
  hasTurned = false;
  soon(() => { hasTurned = true; });
};

/** What passed since the last step. Work of the test itself, in which nothing else can happen, is no waiting. */
const passed = () => {
  const wait = Math.max(...clocks().map((now, i) => now - before[i]!));
  const isWork = !hasTurned && wait <= realNow() - realBefore + 1;
  return wait >= 15.5 && wait < 10_000 && !isWork ? { wait: Math.round(wait) } : {};
};

type Step = { [key: string]: unknown; do: string } | null;
/** Plays a step with the events the test meant, or lets the event through where there is no step for it. A step that
 * is only known by what came of it is a function. */
const played = (what: string, given: Step | (() => Step), play: () => void | (() => void)[]) => {
  if (nested || isOver) return play();
  catchUp();
  const waited = passed();
  nested++;
  try {
    const events = play();
    for (const event of events ?? []) act(event);
  } finally {
    nested--;
  }
  const step = typeof given === "function" ? given() : given;
  if (isLost) return;
  if (!step) {
    // A button that changes nothing but settings, which the next step starts with.
    if (!recorder?.isAsNoted()) lose(what);
    return;
  }
  recorder?.write({ ...step, ...waited });
  settled();
};

/** Works a control of the interface: the step is the actions that came of it. */
const worked = (what: string, play: () => void) => {
  let asked: ReturnType<typeof actionsAsked>;
  played(what, () => {
    asked.stop();
    return asked.actions.length ? { do: "actions", actions: asked.actions } : null;
  }, () => { asked = actionsAsked(play); });
};

const { executeAction } = ActionManager.prototype;
ActionManager.prototype.executeAction = function (this: ActionManager, action, source, value) {
  const isEvent = "clipboardData" in Object(value);
  const execute = () => { executeAction.call(this, action, source, value as any); };
  if (nested || isOver || !isFromTest()) return execute();
  // The test calls it in an `act` of its own, which would hold back what follows from it.
  played(action.name, { do: "action", name: action.name, ...(value != null && !isEvent && { value }) }, () => { flushSync(execute); });
} as typeof executeAction;

/** Before the editor is gone. The last a test does may be to change the state, and to look at what came of it. */
const atEnd = () => {
  if (document.querySelector(".excalidraw") && !isLost) {
    // What the test did to an element by itself shows with the next render.
    act(() => { h.app.setState({}); });
    if (watch) played("", { do: "wait" }, () => {});
    else if (app === h.app) catchUp();
    if (!isLost && !recorder?.steps.length) lose("nothing happens in it that a script can play");
  }
  finish();
  isOver = true;
};

const nameOf = (target: Element) => target?.getAttribute?.("data-testid") ?? target?.getAttribute?.("aria-label") ?? (target?.className || target?.nodeName || "the page");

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

/** Dragging the label of a field of the stats panel. */
let isDraggingLabel = false;
const dragsLabel = (target: Element, drag: "start" | "move" | "end", event: any, play: () => void) => {
  const property = drag === "start" && target.matches?.(".drag-input-label") ? statsPropertyOf(target) : undefined;
  if (!property && !(isDraggingLabel && target as unknown === window)) return false;
  isDraggingLabel = drag !== "end";
  const at = drag === "move" ? { x: event.clientX ?? 0, ...(event.shiftKey && { shift: true }) } : {};
  played("stats", { do: "stats", drag, ...(property && { property }), ...at }, play);
  return true;
};
/** What was typed into a field of the stats panel and not entered yet. */
let statsTyped: { property: string; text: string } | null = null;

for (const [name, phase] of [["pointerDown", "down"], ["pointerMove", "move"], ["pointerUp", "up"], ["pointerCancel", "cancel"]] as const) {
  fireEvent[name] = ((target: Element, event: any = {}) => {
    if (nested) return original[name](target, event);
    const drag = ({ down: "start", move: "move", up: "end", cancel: "end" } as const)[phase];
    if (dragsLabel(target, drag, event, () => { original[name](target, event); })) return true;
    const { clientX: x = 0, clientY: y = 0, pointerType, pointerId, button, buttons } = event;
    // The window gets the rest of a press that began on the canvas.
    const isHeld = isDown && [window, document, document.body].includes(target as any) && !isToolDragged;
    if (!isCanvas(target) && !isHeld) {
      const tool = phase === "down" && toolOf(target);
      const step = tool ? { do: "dragTool", tool, x, y } : phase === "move" && isToolDragged ? { do: "move", x, y } : null;
      if (phase !== "move") isToolDragged = Boolean(tool);
      return played(`${name} on ${nameOf(target)}`, step, () => { original[name](target, event); });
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
    played(phase, { do: phase, x, y, ...options }, () => (recorder ?? new Recorder()).pointerEvents(phase, x, y, options));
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
    played(phase, { do: phase, x, y, ...options }, () => (recorder ?? new Recorder()).pointerEvents(phase, x, y, options));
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
  played("a wheel that turns by lines or beside the canvas", isCanvas(target) && !deltaMode ? { do: "wheel", x, y, dx, dy, buttons, mods: modsOf(event) } : null, () => { original.wheel(target, event); });
  return true;
}) as any;
for (const name of ["keyDown", "keyUp"] as const) {
  fireEvent[name] = ((target: Element, event: any = {}) => {
    if (nested) return original[name](target, event);
    if (name === "keyDown" && event.key === "Enter" && statsTyped && statsPropertyOf(target)) {
      played("stats", { do: "stats", ...statsTyped, by: "enter" }, () => { original[name](target, event); });
      statsTyped = null;
      return true;
    }
    const code = event.code ?? codeOf(event.key ?? "");
    const key = event.key ?? /^(?:Key|Digit)(.)$/.exec(code)?.[1]?.toLowerCase() ?? code;
    const isFor = recorder?.typing ? isTyping(target) : isCanvas(target) || h.app.props.handleKeyboardGlobally && [document, window, document.body].includes(target as any);
    played(`${key} in ${nameOf(target)}`, isFor ? { do: "key", key, code, ...(name === "keyUp" && { up: true }), ...(event.repeat && { repeat: true }), mods: modsOf(event) } : null, () => {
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
  const menuItem = target?.isConnected && target.closest?.(".context-menu, .context-menu-submenu") && target.closest("[data-testid]")?.getAttribute("data-testid");
  // A radio button that is on already.
  if (tool === h.state.activeTool.type) return original.click(target, event);
  // An item that opens a submenu is no action.
  const step = menuItem && menuItem in h.app.actionManager.actions ? { do: "menu", name: menuItem } : target?.matches?.("[data-testid=toolbar-lock]") ? { do: "key", key: "q", code: "KeyQ" } : tool ? { do: "tool", tool } : null;
  const what = `a click on ${nameOf(target)}`;
  if (step || isCanvas(target)) played(what, step, () => { original.click(target, event); });
  else worked(what, () => { original.click(target, event); });
  return true;
}) as any;
fireEvent.change = ((target: Element, event: any) => {
  if (nested) return original.change(target, event);
  // Tests set the text of the text area like this. The input after it is what upstream listens to.
  if (isTyping(target)) {
    catchUp();
    const end = Object.entries(ENDS_TYPING).find(([part]) => expect.getState().currentTestName!.includes(part));
    if (end) lose(end[1]);
    return original.change(target, event);
  }
  if (target.matches?.(".frame-name input")) {
    played("frameName", { do: "frameName", text: event.target.value }, () => { original.change(target, event); });
    return true;
  }
  const property = statsPropertyOf(target);
  if (property) statsTyped = { property, text: String(event?.target?.value) };
  worked(`a change of ${nameOf(target)}`, () => { original.change(target, event); });
  return true;
}) as any;
const { updateInput } = UI;
UI.updateInput = (input, value) => {
  const property = statsPropertyOf(input);
  const isEdited = property && input.value !== String(value);
  played(`a change of ${nameOf(input)}`, isEdited ? { do: "stats", property, text: String(value), by: "blur" } : null, () => { updateInput(input, value); });
};
fireEvent.input = ((target: Element, event: any) => {
  if (nested) return original.input(target, event);
  const area = isTyping(target) ? target : null;
  const text = event?.target?.value ?? (area?.value !== areaThen.value ? area?.value : undefined);
  // What `change` did before is part of this step.
  if (area) areaThen = { ...areaThen, value: area.value, from: area.selectionStart, to: area.selectionEnd };
  played(`input into ${nameOf(target)}`, area && text !== undefined ? { do: "write", text } : null, () => {
    // The view follows the caret in a microtask, which would run once the test waits.
    const { queueMicrotask } = globalThis;
    const later: (() => void)[] = [];
    globalThis.queueMicrotask = run => { later.push(run); };
    try { original.input(target, event); } finally { globalThis.queueMicrotask = queueMicrotask; }
    act(() => { for (const run of later) run(); });
  });
  return true;
}) as any;
fireEvent.blur = ((target: Element, event: any) => {
  if (nested) return original.blur(target, event);
  // A press beside the text has done this already.
  if (target as unknown !== window && !isTyping(target) || isDown) return original.blur(target, event);
  // The window goes away: the text area stays the active element.
  played("away", { do: "away" }, () => { original.blur(target, event); });
  return true;
}) as any;
const { blur } = HTMLTextAreaElement.prototype;
HTMLTextAreaElement.prototype.blur = function () {
  if (nested || !isTyping(this)) return blur.call(this);
  played("leave", { do: "leave" }, () => { blur.call(this); });
};
fireEvent.focus = ((target: Element, event: any) => {
  if (nested || target as unknown !== window) return original.focus(target, event);
  played("back", { do: "back" }, () => { original.focus(target, event); });
  return true;
}) as any;
for (const name of ["touchStart", "touchMove", "touchEnd", "drop", "paste"] as const) {
  fireEvent[name] = ((target: Element, event: any) => {
    if (nested) return original[name](target, event);
    played(`${name} on ${nameOf(target)}`, null, () => { original[name](target, event); });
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
const strict = expect;
const { asyncWrapper } = getConfig();
let waits = 0;
configure({
  asyncWrapper: async wait => {
    waits++;
    try { return await asyncWrapper(wait); } finally { waits--; }
  },
});
Object.assign(globalThis, { expect: new Proxy(strict, { apply: (_, __, [value, message]) => (waits ? strict : strict.soft)(value, message) }) });

beforeEach(() => {
  isOver = isLost = false;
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
