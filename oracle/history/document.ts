import * as el from "@excalidraw/element";
import { CaptureUpdateAction, History, Store, StoreDelta } from "@excalidraw/history";

import type { AnyElement } from "../shape-scene";

const E = el as any;
const plain = (value: unknown) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const UNCOMPARED = new Set(["id", "versionNonce", "updated"]);

E.setCustomTextMetricsProvider({ getLineWidth: (text: string) => text.length * 9 });

export type Action = "IMMEDIATELY" | "NEVER" | "EVENTUALLY";
export type Changes = Record<string, unknown>;
/** `[id, changed properties]`; a new element carries all of its own. */
type Write = [string, Changes];
type LayoutCall = { call: string; writes: Write[] };

/** What a new element leaves out because the Blood reader assumes it. */
const ASSUMED: Record<string, unknown> = {
  strokeColor: "#1e1e1e", opacity: 100, index: null, link: null, locked: false, isDeleted: false, boundElements: null,
  roundness: null, frameId: null, startBinding: null, endBinding: null, angle: 0, startArrowhead: null, name: null,
  containerId: null, baseFontSize: null, labelPosition: null, arc: null, polygon: false, elbowed: false, fontSize: 20, fontFamily: 5,
  textAlign: "left", verticalAlign: "top", autoResize: true, lineHeight: 1.25, status: "pending", fileId: null, crop: null,
  fixedSegments: null, startIsSpecial: null, endIsSpecial: null, backgroundColor: "transparent", strokeStyle: "solid",
};

/** FNV-1a over UTF-8, as the test computes it. */
export function digest(text: string) {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(text)) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  return hash;
}

const properties = (value: Changes) =>
  Object.keys(value)
    .filter((key) => !UNCOMPARED.has(key) && value[key] !== undefined)
    .sort()
    .map((key) => `${key}=${JSON.stringify(value[key], null, 2)}`)
    .join(";");
export const elementText = (e: AnyElement) => `${e.id} ${properties(e)}`;
const sceneText = (elements: AnyElement[]) => elements.map(elementText).join("\n");

const STATE_KEYS = [
  "name", "viewBackgroundColor", "editingGroupId", "selectedElementIds", "selectedGroupIds", "selectedLinearElement",
  "croppingElementId", "activeLockedId", "lockedMultiSelections",
] as const;
const stateText = (state: Record<string, any>) =>
  STATE_KEYS.filter((key) => key in state && state[key] !== undefined)
    .map((key) => {
      const value = state[key];
      if (key === "selectedLinearElement") return `${key}=${value ? `${value.elementId} ${!!value.isEditing}` : "null"}`;
      if (value && typeof value === "object") return `${key}=${Object.keys(value).sort().join(",")}`;
      return `${key}=${value}`;
    })
    .join(";");

const entryText = (entry: any) => {
  const kinds = (["added", "removed", "updated"] as const).map((kind) =>
    Object.entries(entry.elements[kind])
      .map(([id, change]: [string, any]) => `${id} <${properties(change.deleted)}> <${properties(change.inserted)}>`)
      .join("\n"),
  );
  const { deleted, inserted } = entry.appState.delta;
  return `${kinds.join("\n|")}\n|<${stateText(deleted)}> <${stateText(inserted)}>`;
};

/** An editor reduced to what the store and history use, driven the way `App.updateScene` and `actionHistory` do. */
export class TestDocument {
  scene = new E.Scene([], { skipValidation: true });
  state: any = {
    name: null, viewBackgroundColor: "#ffffff", editingGroupId: null, selectedElementIds: {}, selectedGroupIds: {},
    selectedLinearElement: null, croppingElementId: null, activeLockedId: null, lockedMultiSelections: {},
  };
  store: any;
  history: any;
  steps: unknown[] = [];
  texts: Record<string, string>[] = [];
  private seen = new Map<string, AnyElement>();
  private seenOrder: string[] = [];
  private seenState = "";
  private calls: LayoutCall[] = [];
  private increments: string[] = [];
  private repeatsLost = false;

  constructor(readonly observed = false) {
    const host = { scene: this.scene } as any;
    Object.defineProperty(host, "state", { get: () => this.state });
    this.store = new Store(host);
    this.history = new History(this.store);
    this.store.onDurableIncrementEmitter.on((increment: any) => this.history.record(increment.delta));
    if (observed) {
      this.store.onStoreIncrementEmitter.on(({ type, change }: any) => {
        const captured = this.store.snapshot.elements;
        const all = Object.keys(change.elements);
        // Upstream reports an element that the scene lost again at every commit; Blood reports it once.
        if (type === "ephemeral" && all.some((id) => !this.get(id))) this.repeatsLost = true;
        const ids = all.filter((id) => captured.get(id)?.versionNonce !== change.elements[id].versionNonce).sort();
        const fields = STATE_KEYS.filter((key) => key in change.appState);
        if (ids.length || fields.length) this.increments.push(`${type} ${ids.join(",")} ${fields.join(",")}`);
      });
    }
  }

  get elements(): AnyElement[] {
    return this.scene.getElementsIncludingDeleted();
  }

  get(id: string): AnyElement {
    return this.scene.getElement(id);
  }

  mutate(id: string, updates: Changes) {
    E.mutateElement(this.get(id), this.scene.getElementsMapIncludingDeleted(), updates);
  }

  replace(elements: AnyElement[]) {
    this.scene.replaceAllElements(elements, { skipValidation: true });
  }

  select(...ids: string[]) {
    this.state = { ...this.state, selectedElementIds: Object.fromEntries(ids.map((id) => [id, true])) };
  }

  editLine(id: string | null, isEditing = false) {
    const editor = id ? new E.LinearElementEditor(this.get(id), this.scene.getElementsMapIncludingDeleted(), isEditing) : null;
    this.state = { ...this.state, selectedLinearElement: editor };
  }

  /** Commits what was changed directly. */
  commit(action: Action) {
    const writes = this.takeWrites();
    this.store.scheduleAction(CaptureUpdateAction[action]);
    this.store.commit(this.scene.getElementsMapIncludingDeleted(), this.state);
    this.record({ a: action[0], ...writes });
  }

  /** `updateScene({ elements, appState, captureUpdate })`. */
  update(action: Action, elements: AnyElement[] | undefined, state: Changes = {}) {
    const nextState = { ...this.state, ...state };
    this.store.scheduleMicroAction({ action: CaptureUpdateAction[action], elements, appState: nextState });
    if (elements) this.replace(elements);
    this.state = nextState;
    const writes = this.takeWrites();
    this.store.commit(this.scene.getElementsMapIncludingDeleted(), this.state);
    this.record({ u: action[0], ...writes });
  }

  undo() {
    this.perform("undo");
  }

  redo() {
    this.perform("redo");
  }

  private perform(direction: "undo" | "redo") {
    this.watchLayout();
    const result = this.history[direction](this.scene.getElementsMapIncludingDeleted(), this.state);
    if (result) {
      this.replace(E.orderByFractionalIndex([...result[0].values()]));
      this.state = result[1];
      this.store.scheduleAction(CaptureUpdateAction.NEVER);
    }
    this.store.commit(this.scene.getElementsMapIncludingDeleted(), this.state);
    this.record({ h: direction, l: this.layoutCalls() });
  }

  /** Squashes the undo stack into one delta and applies that with its versions. The document is of no use after it. */
  applySquashed() {
    this.watchLayout();
    const delta = StoreDelta.squash(...[...this.history.undoStack].reverse());
    const { added, removed, updated } = delta.elements;
    // Without a snapshot, an element that the scene lost would come back with only the properties in the delta.
    if (Object.keys({ ...added, ...removed, ...updated }).some((id) => !this.get(id))) return;
    const [elements, state] = StoreDelta.applyTo(delta, this.scene.getElementsMapIncludingDeleted(), this.state);
    const texts = { scene: sceneText([...elements.values()]), state: stateText(state), undo: entryText(delta) };
    this.texts.push(texts);
    this.steps.push([{ q: 1, l: this.layoutCalls() }, Object.values(texts).map(digest)]);
  }

  private watchLayout() {
    this.calls = [];
    const target = globalThis as any;
    target.historyLayout = {
      text: (run: any, text: AnyElement, container: AnyElement, scene: any, ...rest: unknown[]) =>
        this.layout(`text ${text.id} ${container.id}`, scene, () => run(text, container, scene, ...rest)),
      arrows: (run: any, element: AnyElement, scene: any, ...rest: unknown[]) => {
        if (element.boundElements?.length) this.layout(`arrows ${element.id}`, scene, () => run(element, scene, ...rest));
      },
    };
  }

  private layoutCalls() {
    return this.calls.map(({ call, writes }) => [call, writes]);
  }

  private layout(call: string, scene: any, run: () => void) {
    const elements: AnyElement[] = [...scene.getElementsMapIncludingDeleted().values()];
    const before = new Map(elements.map((e) => [e.id, plain(e)]));
    // Upstream gives up on all remaining calls when one throws. Here each fails on its own.
    try {
      run();
    } catch (error) {
      console.error("layout threw", error);
    }
    const writes = elements.map((e) => this.difference(before.get(e.id), e)).filter((write) => write !== null);
    this.calls.push({ call, writes });
  }

  private difference(before: AnyElement, now: AnyElement): Write | null {
    if (!before) {
      const own = Object.entries(plain(now)).filter(
        ([key, value]) => key !== "id" && key !== "versionNonce" && key !== "updated" && !(key in ASSUMED && same(ASSUMED[key], value)) && !(Array.isArray(value) && !value.length && key !== "boundElements"),
      );
      return [now.id, Object.fromEntries(own)];
    }
    const changes: Changes = {};
    for (const key of new Set([...Object.keys(before), ...Object.keys(now)])) {
      if (UNCOMPARED.has(key) || same(before[key], now[key])) continue;
      if (now[key] === undefined) throw new Error(`${now.id} lost ${key}`);
      changes[key] = plain(now[key]);
    }
    return Object.keys(changes).length ? [now.id, changes] : null;
  }

  /** What was changed since the last step, for the test to do the same. */
  private takeWrites() {
    const elements = this.elements;
    const w = elements.map((e) => this.difference(this.seen.get(e.id), e)).filter((write) => write !== null);
    const order = elements.map((e) => e.id);
    const expected = [...this.seenOrder, ...order.filter((id) => !this.seen.has(id))];
    const state = stateText(this.state);
    return {
      ...(w.length ? { w } : {}),
      ...(same(order, expected) ? {} : { o: order }),
      ...(state === this.seenState ? {} : { s: this.stateFields() }),
    };
  }

  private stateFields() {
    const s = this.state;
    return [
      s.name, s.viewBackgroundColor, s.editingGroupId, Object.keys(s.selectedElementIds), Object.keys(s.selectedGroupIds),
      s.selectedLinearElement ? [s.selectedLinearElement.elementId, s.selectedLinearElement.isEditing] : null,
      s.croppingElementId, s.activeLockedId, Object.keys(s.lockedMultiSelections),
    ];
  }

  private record(step: Record<string, unknown>) {
    this.seen = new Map(this.elements.map((e) => [e.id, plain(e)]));
    this.seenOrder = this.elements.map((e) => e.id);
    this.seenState = stateText(this.state);
    const texts = {
      scene: sceneText(this.elements),
      state: stateText(this.state),
      undo: this.history.undoStack.map(entryText).join("\n--\n"),
      redo: this.history.redoStack.map(entryText).join("\n--\n"),
      increments: this.increments.join("\n"),
    };
    this.increments = [];
    this.texts.push(texts);
    const digests = [texts.scene, texts.state, texts.undo, texts.redo].map(digest);
    this.steps.push([step, this.repeatsLost ? digests : [...digests, digest(texts.increments)]]);
    this.repeatsLost = false;
  }
}
