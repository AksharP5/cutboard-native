/**
 * Plays scripts into the real `App` and writes down what it does after each step. Runs inside a copy of upstream with
 * its dependencies installed, in its vitest setup; see `run.ts`. The format is described in `docs/architecture.md`.
 */
import { boxOf, HEIGHT, WIDTH } from "./screen";

import React from "react";
import { vi } from "vitest";
import { MIME_TYPES, reseed, setDateTimeForTests } from "@excalidraw/common";
import { getLineWidth, hitElementItself, isElementLink, newElement } from "@excalidraw/element";
import { CaptureUpdateAction } from "@excalidraw/history";
import { pointFrom } from "@excalidraw/math";
import type { ElementsMap, ExcalidrawElement, FileId, FontString } from "@excalidraw/element/types";

import { Excalidraw } from "../../index";
import { world } from "./browser";
import english from "../../locales/en.json";
import { act, fireEvent, GlobalTestState, render, unmountComponent } from "../test-utils";

import type { ActionName } from "../../actions/types";
import type { AppState, ExcalidrawProps, ToolType } from "../../types";
import type { SetViewportOptions } from "../../viewport";

const { h } = window;

export { HEIGHT, WIDTH };

type Mods = string;
type PointerOptions = {
  button?: 0 | 1 | 2 | 3 | 4 | 5;
  device?: "mouse" | "pen" | "touch";
  id?: number;
  mods?: Mods;
  pressure?: number;
  /** What is held, where the buttons that went down and up before do not tell. */
  buttons?: number;
  /** 2 for the second press of a double click; the browser then says so after the release */
  clicks?: number;
  wait?: number;
};
type Step = { do: string; wait?: number; [key: string]: unknown };
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Record_ = { [key: string]: Json };
type Snapshot = { elements: { [id: string]: Record_ }; order: string[]; state: Record_; undo: number; redo: number };

/** `images` has the natural sizes of images that have loaded, by file. */
export type Setup = { elements?: readonly ExcalidrawElement[]; state?: Partial<AppState>; images?: { [fileId: string]: [number, number] } };
/** `watch` adds to the state that is compared, with `Recorder.named` for ids; `app/editor/replay_panel_tests.blood` and `outside_tests.blood` know the keys. */
export type Case = {
  name: string;
  setup?: Setup | (() => Setup);
  script: (r: Recorder) => Promise<void>;
  watch?: (r: Recorder) => { [key: string]: unknown };
  /** The script plays with files, the clipboard and the network; see `outside.ts`. */
  inWorld?: boolean;
};

/** Not compared: random, or a clock. */
const IGNORED = new Set(["seed", "versionNonce", "updated", "created"]);
const PROSE = new Set(["type", "text", "originalText", "name"]);
const ID_MAPS = ["selectedElementIds", "previousSelectedElementIds", "selectedGroupIds"] as const;
const BUTTON_BITS = [1, 4, 2, 8, 16, 32];

export const held = (mods: Mods = "") => ({
  shiftKey: mods.includes("shift"),
  ctrlKey: mods.includes("ctrl"),
  altKey: mods.includes("alt"),
});

const cursorName = (css: string) => {
  if (!css.startsWith("url(")) return css || "auto";
  const svg = decodeURIComponent(css);
  const turned = /rotate\((-?\d+) 12 12\)/.exec(svg);
  if (turned) return `rotate ${turned[1]}`;
  if (svg.includes("m7.868 11.113")) return "laser";
  const paint = /<path d="[^"]*" fill="([^"]*)"/.exec(svg);
  return paint ? `bucket ${paint[1]}` : "eraser";
};

const keysOn = (map: { [id: string]: unknown } | undefined | null) => Object.keys(map ?? {}).filter(id => map![id]).sort();

/** Translation keys by their English text: the editor shows messages by key. */
export const messages = new Map<string, string>();
const collect = (part: object, path: string) => {
  for (const [key, value] of Object.entries(part)) {
    if (typeof value === "string") messages.set(value, path + key);
    else collect(value, `${path}${key}.`);
  }
};
collect(english, "");

export class Recorder {
  constructor(private watch: Case["watch"]) {}

  readonly steps: Step[] = [];
  readonly after: object[] = [];
  /** Ids are renamed in the order the scene shows them, so that both sides agree whatever else drew an id. */
  private names = new Map<string, string>();
  private last: Snapshot = { elements: {}, order: [], state: {}, undo: 0, redo: 0 };
  /** How rough lines look, and so where they are hit, hangs on a random seed: the replayer gives its elements these. */
  private seeded = new Set<string>();
  private buttons = new Map<number, number>();
  private clicks = 1;
  /** What the current step gave to the outside: the clipboard, files, addresses. */
  readonly out: unknown[] = [];

  get h() { return h; }
  get canvas() { return GlobalTestState.interactiveCanvas; }
  /** The live elements of the scene, in order. */
  get elements() { return h.elements.filter(element => !element.isDeleted); }

  private name(id: string, prefix: string) {
    if (!this.names.has(id)) this.names.set(id, `${prefix}${this.names.size}`);
    return this.names.get(id)!;
  }

  /** The name the script knows an element or group by; `unseen` for what never was in the scene, like a preview, and
   * for the id that the Mermaid converter draws for a picture. */
  named = (id: string | null | undefined) => (id == null ? null : this.names.get(id) ?? (/^(id\d+|[\w-]{21})$/.test(id) ? "unseen" : id));

  /** `value` with the names of the script instead of ids, wherever a string is not prose. */
  rename(value: unknown): Json {
    if (typeof value === "string") return this.named(value);
    if (value === undefined || value === null) return null;
    if (Array.isArray(value)) return value.map(item => this.rename(item));
    if (typeof value === "object") {
      return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => [k, PROSE.has(k) ? v as Json : this.rename(v)]));
    }
    return value as Json;
  }

  private watched(): Record_ { return { ...this.state(), ...JSON.parse(JSON.stringify(this.watch?.(this) ?? {})) }; }

  private state(): Record_ {
    const s = h.state;
    const app = h.app as any;
    const box = s.selectionElement;
    const line = s.selectedLinearElement;
    return JSON.parse(JSON.stringify({
      tool: s.activeTool.type,
      toolLocked: s.activeTool.locked,
      toolBefore: s.activeTool.lastActiveTool?.type ?? null,
      fromSelection: s.activeTool.fromSelection,
      scrollX: s.scrollX,
      scrollY: s.scrollY,
      zoom: s.zoom.value,
      width: s.width,
      height: s.height,
      selected: keysOn(s.selectedElementIds).map(this.named).sort(),
      previouslySelected: keysOn(s.previousSelectedElementIds).map(this.named).sort(),
      groups: keysOn(s.selectedGroupIds).map(this.named).sort(),
      editingGroup: this.named(s.editingGroupId),
      line: line ? { id: this.named(line.elementId), isEditing: line.isEditing } : null,
      box: box ? [box.x, box.y, box.width, box.height] : null,
      newElement: this.named(s.newElement?.id),
      resizingElement: this.named(s.resizingElement?.id),
      multiElement: this.named(s.multiElement?.id),
      editingText: this.named(s.editingTextElement?.id),
      editingFrame: this.named(s.editingFrame),
      isDragging: s.selectedElementsAreBeingDragged,
      isResizing: s.isResizing,
      isRotating: s.isRotating,
      isCropping: s.isCropping,
      cropping: this.named(s.croppingElementId),
      frameToHighlight: this.named(s.frameToHighlight?.id),
      elementsToHighlight: s.elementsToHighlight?.map(element => this.named(element.id)).sort(),
      hovered: keysOn(s.hoveredElementIds).map(this.named).sort(),
      activeLocked: this.named(s.activeLockedId),
      snapLines: s.snapLines.length,
      openPopup: s.openPopup,
      openMenu: s.openMenu,
      openDialog: s.openDialog?.name,
      contextMenu: s.contextMenu ? [s.contextMenu.left, s.contextMenu.top] : null,
      toast: typeof s.toast?.message === "string" ? messages.get(s.toast.message) ?? s.toast.message : null,
      viewMode: s.viewModeEnabled,
      bindingEnabled: s.isBindingEnabled,
      cursorButton: s.cursorButton,
      scrolledOutside: s.scrolledOutside,
      erasing: [...app.elementsPendingErasure].map(this.named).sort(),
      cursor: cursorName(this.canvas.style.cursor),
    })) as Record_;
  }

  /** Names what the scene shows for the first time. */
  nameAll() {
    for (const element of h.elements) {
      this.name(element.id, "e");
      for (const group of element.groupIds) this.name(group, "g");
    }
  }

  private snapshot(): Snapshot {
    const scene = h.elements;
    this.nameAll();
    const elements: Snapshot["elements"] = {};
    for (const element of scene) {
      const kept = Object.entries(element).filter(([key, value]) => !IGNORED.has(key) && value !== undefined);
      elements[this.named(element.id)!] = this.rename(Object.fromEntries(kept)) as Record_;
    }
    return {
      elements,
      order: scene.map(element => this.named(element.id)!),
      state: this.watched(),
      undo: h.history.undoStack.length,
      redo: h.history.redoStack.length,
    };
  }

  /** Whether the watched state is what it was the last time. */
  isAsNoted() { return JSON.stringify(this.watched()) === JSON.stringify(this.last.state); }

  /** Writes down what is different from the last time. */
  note() {
    const now = this.snapshot();
    const diff = (was: Record_ = {}, is: Record_) => {
      const out: Record_ = {};
      for (const key of new Set([...Object.keys(was), ...Object.keys(is)])) {
        if (JSON.stringify(was[key] ?? null) !== JSON.stringify(is[key] ?? null)) out[key] = is[key] ?? null;
      }
      return out;
    };
    const entry: { [key: string]: unknown } = {};
    const elements: { [id: string]: Record_ | null } = {};
    for (const [id, element] of Object.entries(now.elements)) {
      const changed = diff(this.last.elements[id], element);
      if (Object.keys(changed).length) elements[id] = changed;
    }
    for (const id of Object.keys(this.last.elements)) if (!now.elements[id]) elements[id] = null;
    if (Object.keys(elements).length) entry.elements = elements;
    if (now.order.join() !== this.last.order.join()) entry.order = now.order;
    const seeds = h.elements.filter(element => !this.seeded.has(element.id)).map(element => {
      this.seeded.add(element.id);
      return [this.named(element.id)!, element.seed];
    });
    if (seeds.length) entry.seeds = Object.fromEntries(seeds);
    const state = diff(this.last.state, now.state);
    if (Object.keys(state).length) entry.state = state;
    if (now.undo !== this.last.undo) entry.undo = now.undo;
    if (now.redo !== this.last.redo) entry.redo = now.redo;
    if (this.out.length) entry.out = this.rename(this.out.splice(0));
    this.last = now;
    this.after.push(entry);
  }

  /** Waits for work that a step started. */
  settle?: () => Promise<void>;

  /** Lets time pass, does something to the app, and writes both down. The way to add a kind of step. Each of several
   * plays is an event of its own, which sees what the one before did to the state. */
  async step(step: Step, ...plays: (() => void)[]) {
    const { wait } = step;
    if (wait) await act(async () => { await vi.advanceTimersByTimeAsync(wait); });
    // As a press does in a browser. Some keys, like Tab, only work with the focus on the editor.
    if (document.activeElement === document.body) document.querySelector<HTMLElement>(".excalidraw-container")?.focus();
    for (const play of plays) act(play);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    await this.settle?.();
    this.write(step);
  }

  write(step: Step) {
    this.steps.push(JSON.parse(JSON.stringify(step)));
    this.note();
  }

  private pointer(phase: "down" | "move" | "up" | "cancel", x: number, y: number, options: PointerOptions = {}) {
    return this.step({ do: phase, x, y, ...options }, ...this.pointerEvents(phase, x, y, options));
  }

  /** What a browser fires for it, a double click apart from the release before it. */
  pointerEvents(phase: "down" | "move" | "up" | "cancel", x: number, y: number, options: PointerOptions = {}): (() => void)[] {
    const { button = 0, device = "mouse", id = 1, mods, pressure, clicks = 1 } = options;
    const bits = this.buttons.get(id) ?? 0;
    const bit = BUTTON_BITS[button]!;
    const buttons = options.buttons ?? (phase === "down" ? bits | bit : phase === "move" ? bits : phase === "up" ? bits & ~bit : 0);
    this.buttons.set(id, buttons);
    const event = {
      clientX: x, clientY: y, pointerType: device, pointerId: id, buttons, pressure: pressure ?? (buttons ? 0.5 : 0),
      button: phase === "move" ? -1 : button, ...held(mods),
    };
    const touch = { identifier: id, clientX: x, clientY: y, target: this.canvas };
    const play = () => {
      const { canvas } = this;
      if (phase === "down") {
        this.clicks = clicks;
        // A mouse is always moved to where it is pressed.
        if (device !== "touch") Object.assign(h.app.viewport.lastPosition, { x, y });
        fireEvent.pointerDown(canvas, event);
        const field = document.querySelector(".frame-name input");
        if (field) fireEvent.blur(field);
        if (device === "touch") fireEvent.touchStart(canvas, { touches: this.touches(touch), changedTouches: [touch], targetTouches: this.touches(touch) });
        // Linux and macOS ask for the menu with the press.
        if (button === 2 && device !== "touch") fireEvent.contextMenu(canvas, event);
      }
      if (phase === "move") {
        fireEvent.pointerMove(canvas, event);
        // What `mousemove` does. The event itself would become a second `pointermove`, as jsdom has pepjs.
        if (device !== "touch") Object.assign(h.app.viewport.lastPosition, { x, y });
        else fireEvent.touchMove(canvas, { touches: this.touches(touch), changedTouches: [touch] });
      }
      if (phase === "up") {
        fireEvent.pointerUp(canvas, event);
        if (device === "touch") {
          this.fingers.delete(id);
          fireEvent.touchEnd(canvas, { touches: [...this.fingers.values()], changedTouches: [touch] });
        } else if (button === 0) {
          fireEvent.click(canvas, { ...event, detail: this.clicks });
        }
      }
      if (phase === "cancel") {
        this.fingers.delete(id);
        fireEvent.pointerCancel(canvas, event);
      }
    };
    const isSecondClick = phase === "up" && device !== "touch" && button === 0 && this.clicks === 2;
    return isSecondClick ? [play, () => { fireEvent.doubleClick(nameAt(x, y) ?? this.canvas, { ...event, detail: 2 }); }] : [play];
  }

  private fingers = new Map<number, { identifier: number; clientX: number; clientY: number }>();
  private touches(touch: { identifier: number; clientX: number; clientY: number }) {
    this.fingers.set(touch.identifier, touch);
    return [...this.fingers.values()];
  }

  down(x: number, y: number, options?: PointerOptions) { return this.pointer("down", x, y, options); }
  move(x: number, y: number, options?: PointerOptions) { return this.pointer("move", x, y, options); }
  up(x: number, y: number, options?: PointerOptions) { return this.pointer("up", x, y, options); }
  cancel(x: number, y: number, options?: PointerOptions) { return this.pointer("cancel", x, y, options); }

  async click(x: number, y: number, options: PointerOptions = {}) {
    const { wait, ...rest } = options;
    await this.move(x, y, { ...rest, wait: wait ?? 1000 });
    await this.down(x, y, rest);
    await this.up(x, y, rest);
  }

  async doubleClick(x: number, y: number, options: PointerOptions = {}) {
    await this.click(x, y, options);
    await this.down(x, y, { ...options, wait: 60, clicks: 2 });
    await this.up(x, y, { ...options, wait: 60, clicks: 2 });
  }

  /** Presses at the first point, goes through the others and releases at the last. */
  async drag(points: readonly (readonly [number, number])[], options: PointerOptions = {}) {
    const { wait, ...rest } = options;
    const [first, ...others] = points;
    await this.move(...first!, { ...rest, wait: wait ?? 1000 });
    await this.down(...first!, rest);
    for (const point of others) await this.move(...point, { ...rest, wait: 16 });
    await this.up(...points.at(-1)!, rest);
  }

  wheel(x: number, y: number, dx: number, dy: number, options: { mods?: Mods; buttons?: number; wait?: number } = {}) {
    return this.step({ do: "wheel", x, y, dx, dy, ...options }, () => {
      fireEvent.wheel(this.canvas, { clientX: x, clientY: y, deltaX: dx, deltaY: dy, buttons: options.buttons ?? 0, ...held(options.mods) });
    });
  }

  key(key: string, options: { mods?: Mods; code?: string; up?: boolean; wait?: number } = {}) {
    const code = options.code ?? codeOf(key);
    return this.step({ do: "key", key, ...options, code }, () => {
      fireEvent[options.up ? "keyUp" : "keyDown"](document, { key, code, ...held(options.mods) });
    });
  }

  /** Presses and releases. */
  async press(key: string, options: { mods?: Mods; code?: string; wait?: number } = {}) {
    await this.key(key, options);
    const { wait: _, ...rest } = options;
    await this.key(key, { ...rest, up: true });
  }

  tool(tool: ToolType, options: { locked?: boolean } = {}) {
    return this.step({ do: "tool", tool, ...options }, () => { h.app.setActiveTool({ type: tool, ...options } as any); });
  }

  action(name: ActionName, value?: unknown) {
    return this.step({ do: "action", name, value }, () => { h.app.actionManager.executeAction(h.app.actionManager.actions[name]!, "api", value as any); });
  }

  /** Works a control of the interface. The steps are the actions that came of it. */
  async use(play: () => void, via?: "contextMenu") {
    const asked = actionsAsked(() => { act(play); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    asked.stop();
    this.write({ do: "actions", via, actions: asked.actions });
  }

  setState(patch: Partial<AppState>) {
    return this.step({ do: "state", patch: this.patch(patch) }, () => { h.setState(patch as any); });
  }

  /** Types into the field that a double click on the name of a frame opens, or leaves it with Enter. */
  frameName(text: string | null) {
    const field = () => document.querySelector(".frame-name input")!;
    return this.step({ do: "frameName", text }, () => {
      if (text === null) fireEvent.keyDown(field(), { key: "Enter" });
      else fireEvent.change(field(), { target: { value: text } });
    });
  }

  /** `setViewport`, or letting the viewport go. */
  viewport(options: SetViewportOptions | null) {
    const target = options?.target;
    const ids = Array.isArray(target) ? target.map(item => (typeof item === "object" ? item.id : item)) : target;
    return this.step({ do: "viewport", ...(options && this.rename({ ...options, target: ids }) as object) }, () => { h.app.viewport.setViewport(options); });
  }

  wait(ms: number) { return this.step({ do: "wait", wait: ms }, () => {}); }

  /**
   * The window gets or loses the keyboard. Upstream keeps the answer of its last hit test, and gives it again for an
   * element that a drag has moved since; that is forgotten here.
   */
  focus(gained: boolean) {
    return this.step({ do: "focus", gained }, () => {
      hitElementItself({ point: pointFrom(FAR.x, FAR.y), element: FAR, threshold: 1, elementsMap: new Map() as ElementsMap });
      fireEvent[gained ? "focus" : "blur"](window);
    });
  }

  /** State as the replayer sets it: the names of `AppState`, with the ids of the script. */
  patch(patch: Partial<AppState>) {
    const byId = Object.fromEntries(ID_MAPS.filter(key => patch[key]).map(key => [
      key, Object.fromEntries(Object.entries(patch[key]!).map(([id, isOn]) => [this.named(id), isOn])),
    ]));
    return this.rename({ ...patch, ...byId });
  }

  /** Names what the case starts with. */
  begin() {
    this.last = { elements: {}, order: [], state: {}, undo: 0, redo: 0 };
    this.note();
    return this.after.pop();
  }
}

/** The actions that `play` runs and with what, until `stop`. Caches that the font picker sends along are left out. */
export function actionsAsked(play: () => void) {
  const { actions } = h.app.actionManager;
  const asked: { name: ActionName; value?: unknown }[] = [];
  const all = Object.values(actions).filter(Boolean) as { name: ActionName; perform: (...args: any[]) => unknown }[];
  const performs = all.map(action => action.perform);
  all.forEach((action, i) => {
    action.perform = (elements, appState, value, app) => {
      const { cachedElements, refreshCache, ...data } = value && typeof value === "object" ? value : ({} as any);
      asked.push(JSON.parse(JSON.stringify({ name: action.name, value: value && typeof value === "object" ? data : value })));
      return performs[i]!.call(action, elements, appState, value, app);
    };
  });
  const stop = () => { all.forEach((action, i) => { action.perform = performs[i]!; }); };
  play();
  return { actions: asked, stop };
}

export const codeOf = (key: string) => {
  if (/^[a-zA-Z]$/.test(key)) return `Key${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return `Digit${key}`;
  return ({ " ": "Space", "-": "Minus", "=": "Equal", "+": "Equal", ",": "Comma", ".": "Period", "/": "Slash", "?": "Slash",
    "[": "BracketLeft", "]": "BracketRight", "{": "BracketLeft", "}": "BracketRight", ";": "Semicolon", "'": "Quote",
    "\\": "Backslash", Shift: "ShiftLeft", Control: "ControlLeft", Alt: "AltLeft", Meta: "MetaLeft" } as Record<string, string>)[key] ?? key;
};

const FAR = newElement({ type: "rectangle", x: -1e6, y: -1e6, width: 10, height: 10 });

const START = Date.UTC(2026, 0, 1);

/** The natural sizes of the images that have loaded, as `patch_state` takes them. */
export const imageSizes = () => {
  const sizes = [...h.app.imageCache].flatMap(([id, { image }]) => (image instanceof Promise ? [] : [[id, [image.naturalWidth, image.naturalHeight]]]));
  return sizes.length ? { imageSizes: Object.fromEntries(sizes) } : {};
};

/** Where a browser puts the name of a frame. */
function nameBox(name: HTMLElement) {
  const x = parseFloat(name.style.left);
  const bottom = HEIGHT - parseFloat(name.style.bottom);
  const width = Math.min(getLineWidth(name.textContent!, "14px Assistant" as FontString), parseFloat(name.style.maxWidth));
  return { x, left: x, right: x + width, y: bottom - 17.5, top: bottom - 17.5, bottom, width, height: 17.5, toJSON() {} };
}
const nameAt = (x: number, y: number) => [...document.querySelectorAll<HTMLElement>(".frame-name")].findLast(name => {
  const box = nameBox(name);
  return name.style.display !== "none" && name.style.pointerEvents !== "none" && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
});

/** `onLinkOpen` of `excalidraw-app`: goes to the element a link points at. */
const goToElement: ExcalidrawProps["onLinkOpen"] = (element, event) => {
  if (!element.link || !isElementLink(element.link)) return;
  event.preventDefault();
  h.app.viewport.setViewport({ target: element.link, fit: "scale-down", animation: true });
};

/** Runs one case in a fresh editor. */
export async function record({ name, setup, script, watch, inWorld }: Case) {
  HTMLDivElement.prototype.getBoundingClientRect = function () { return this.classList.contains("frame-name") ? nameBox(this) : boxOf.call(this); };
  localStorage.clear();
  world.isOn = Boolean(inWorld);
  world.answers = {};
  reseed(7);
  setDateTimeForTests("2026-01-01-0000");
  await render(<Excalidraw handleKeyboardGlobally onLinkOpen={goToElement} />);
  vi.useFakeTimers({ now: START, toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance", "requestAnimationFrame", "cancelAnimationFrame"] });
  const errors: string[] = [];
  try {
    act(() => {
      h.app.refreshEditorInterface();
      (h.app as any).updateDOMRect();
    });
    const { elements = [], state = {}, images = {} } = typeof setup === "function" ? setup() : setup ?? {};
    for (const [fileId, [naturalWidth, naturalHeight]] of Object.entries(images)) {
      const image = Object.defineProperties(new Image(), { naturalWidth: { value: naturalWidth }, naturalHeight: { value: naturalHeight } });
      h.app.imageCache.set(fileId as FileId, { image, mimeType: MIME_TYPES.png });
    }
    await act(async () => {
      h.app.updateScene({ elements, appState: state as any, captureUpdate: CaptureUpdateAction.NEVER });
      await vi.advanceTimersByTimeAsync(1000);
    });
    h.history.clear();
    const recorder = new Recorder(watch);
    const initial = JSON.parse(JSON.stringify(h.elements));
    const before = recorder.begin();
    const named = recorder.rename(initial);
    const patch = recorder.patch({ ...state, ...imageSizes() });
    await script(recorder);
    return {
      name,
      frameNames: true,
      inWorld: Boolean(inWorld),
      formFactor: h.app.editorInterface.formFactor,
      elements: named,
      state: patch,
      before,
      steps: recorder.steps,
      after: recorder.after,
    };
  } catch (error) {
    errors.push(String((error as Error).stack));
    throw new Error(`${name}: ${errors.join("\n")}`);
  } finally {
    vi.useRealTimers();
    unmountComponent();
  }
}
