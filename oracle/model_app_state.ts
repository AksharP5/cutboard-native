import { clearAppStateForLocalStorage, getDefaultAppState } from "../upstream/excalidraw/packages/excalidraw/appState";
import { restoreAppState } from "../upstream/excalidraw/packages/excalidraw/data/restore";
import { writeFixture } from "./fixture";
import { generator, setup } from "./model_random";

setup();

const g = generator(77);
const flag = () => g.chance(0.5);
const color = () => g.pick(["#fff", "white", "#ffffff", "transparent", "#1e1e1e", "RED", "#e03131", "#ffec99", "nonsense", "#0f0"]);
const list = <T>(item: () => T, max: number) => Array.from({ length: g.int(0, max) }, item);
const ids = () => Object.fromEntries(list(() => [g.pick(["a", "b", "c", "10", "9"]), true], 4));
const picks = () => g.pick<unknown>([null, "x", list(color, 9), [5, "#fff", null, "white", "blue"]]);
const values: Record<string, () => unknown> = {
  showWelcomeScreen: flag, theme: () => g.pick(["light", "dark"]), currentItemBackgroundColor: color, currentItemEndArrowhead: () => g.pick([null, "arrow", "triangle_outline"]),
  currentItemStartArrowhead: () => g.pick([null, "bar"]), currentItemFillStyle: () => g.pick(["hachure", "zigzag"]), currentItemFontFamily: () => g.pick<unknown>([1, 5, 999, "google:Roboto", "Comic", null, {}]),
  currentItemFontSize: () => g.pick([16, 28.5]), currentItemOpacity: () => g.int(0, 100), currentItemRoughness: () => g.int(0, 2), currentItemStrokeVariability: () => g.pick(["constant", "variable"]),
  currentItemStrokeColor: color, currentItemStickynoteStrokeColor: () => g.pick(["#e03131", "transparent"]), currentItemStickynoteBackgroundColor: () => g.pick(["#a5d8ff", "transparent", "#12345600"]),
  currentItemArrowType: () => g.pick(["sharp", "round", "elbow"]), currentItemStrokeStyle: () => g.pick(["dashed", "dotted"]), currentItemStrokeWidthKey: () => g.pick(["thin", "medium", "bold"]),
  currentItemStrokeWidth: () => g.pick<unknown>([1, 2, 4, 3, "2", null]), currentItemTextAlign: () => g.pick(["center", "right"]), cursorButton: () => "down", editingGroupId: () => g.pick([null, "g"]),
  activeTool: () => ({ type: g.pick(["selection", "lasso", "rectangle", "freedraw", "eraser", "laser", "autoshape", "magicframe", "bucketfill", "stickynote", "hand"]), customType: null, ...(flag() ? { locked: flag() } : {}), ...(flag() ? { fromSelection: true } : {}), lastActiveTool: { type: "text", customType: null } }),
  preferredSelectionTool: () => ({ type: g.pick(["selection", "lasso"]), initialized: flag() }), penMode: flag, penDetected: flag, exportBackground: flag, exportScale: () => g.pick([1, 2, 3]), exportEmbedScene: flag,
  exportFileType: () => g.pick(["png", "svg"]), exportWithDarkMode: flag, gridSize: () => g.pick<unknown>([20, 0, 7.6, 500, null, "9"]), gridStep: () => g.pick<unknown>([5, 0, 3.2, 500, null]), gridModeEnabled: flag,
  isBindingEnabled: flag, bindingPreference: () => g.pick(["enabled", "disabled"]), isMidpointSnappingEnabled: flag, showHints: flag, splitOnPaste: flag, inputDevice: () => g.pick(["auto", "mouse", "trackpad"]),
  isSidebarDocked: flag, defaultSidebarDockedPreference: flag, lastPointerDownWith: () => g.pick(["mouse", "pen", "touch"]), minimapEnabled: flag, name: () => g.pick([null, "My é"]), openMenu: () => g.pick([null, "canvas"]),
  openSidebar: () => g.pick<unknown>([null, "library", { name: "default" }, { name: "default", tab: "search" }]), previousSelectedElementIds: ids, scrolledOutside: flag, scrollX: g.num, scrollY: g.num,
  selectedElementIds: ids, selectedGroupIds: ids, shouldCacheIgnoreZoom: flag, stats: () => ({ open: flag(), panels: g.int(0, 3) }), viewBackgroundColor: color, zenModeEnabled: flag,
  zoom: () => g.pick<unknown>([0.5, 100, { value: 1.23456789 }, { value: 0.01 }]), selectedLinearElement: () => g.pick([null, { elementId: "e", selectedPointsIndices: [0, 2], elbowed: true, isEditing: true }]),
  objectsSnapModeEnabled: flag, lockedMultiSelections: ids, bindMode: () => g.pick(["inside", "orbit", "skip"]), boxSelectionMode: () => g.pick(["contain", "overlap"]),
  colorTopPicks: () => g.pick<unknown>([null, { elementStroke: picks(), elementBackground: picks(), bucketFill: picks(), stickyNoteStroke: picks(), stickyNoteBackground: picks() }, { elementStroke: picks() }]),
  fontTopPicks: () => g.pick<unknown>([null, "x", list(() => g.pick<unknown>([1, 5, 6, 8, 9, 10, 100, "google:Roboto", "Roboto", null]), 7)]),
};
const partial = (p: number) => Object.fromEntries([["currentItemRoundness", g.pick(["round", "sharp"])], ...Object.entries(values).filter(() => g.chance(p)).map(([key, make]) => [key, make()])]);

const order = (value: any, keys: string[]) => (value && typeof value === "object" ? Object.fromEntries(keys.filter((key) => value[key] !== undefined).map((key) => [key, value[key]])) : value);
/** What local storage would hold, with nested properties in one fixed order. */
const saved = (state: any) => {
  const kept = clearAppStateForLocalStorage(state) as any;
  kept.activeTool = order(kept.activeTool, ["type", "customType", "locked", "fromSelection", "lastActiveTool"]);
  kept.openSidebar = order(kept.openSidebar, ["name", "tab"]);
  return JSON.stringify(order(kept, Object.keys(getDefaultAppState())));
};

/** `[state, state restored before it (or null), pen detected and button down then, restored]`. */
const states: unknown[] = [];
for (let i = 0; i < 120; i++) {
  const state = i === 0 ? { currentItemRoundness: "round" } : partial(g.pick([0.1, 0.5, 1]));
  const before = g.chance(0.4) ? partial(0.5) : null;
  const pen = flag();
  const local = before && { ...restoreAppState(before as any, null), penDetected: pen, cursorButton: pen ? "down" : "up" };
  states.push([JSON.stringify(state), before && JSON.stringify(before), pen, saved(restoreAppState(state as any, local as any))]);
}
writeFixture("model", "app_state", { states });
