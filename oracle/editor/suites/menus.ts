/** Modes, theme, background, dialogs and the context menu. */
import { API } from "../../helpers/api";
import { contextMenu } from "../panels";
import { labelled, moves, randomCases, randomScene, somewhere, textAt } from "../random";
import { arrow, inOrder, picked, zoo } from "../scenes";

import type { ActionName } from "../../../actions/types";
import type { Case, Recorder } from "../recorder";
import type { Move, Rng } from "../random";

const { click, box, undo, escape } = moves;

const SETTINGS = [
  "gridModeEnabled", "gridSize", "gridStep", "zenModeEnabled", "objectsSnapModeEnabled", "bindingPreference", "isMidpointSnappingEnabled", "showHints",
  "stats", "minimapEnabled", "theme", "viewBackgroundColor", "openSidebar", "currentItemStrokeColor", "currentItemOpacity", "exportBackground",
] as const;
const watch: Case["watch"] = r => ({ ...contextMenu(r), ...Object.fromEntries(SETTINGS.map(key => [key, r.h.state[key]])) });

const MODES: ActionName[] = ["gridMode", "objectsSnapMode", "arrowBinding", "midpointSnapping", "showHints", "zenMode", "viewMode", "stats", "minimap", "toggleTheme", "toggleShortcuts", "searchMenu"];

const toggles: Case[] = [
  ...MODES.map((name): Case => ({ name, setup: () => ({ elements: zoo(), state: { selectedElementIds: picked("box") } }), script: async r => { for (let i = 0; i < 3; i++) await r.action(name); } })),
  { name: "grid and snapping exclude each other", script: async r => { for (const name of ["gridMode", "objectsSnapMode", "gridMode", "gridMode", "objectsSnapMode"] as const) await r.action(name); } },
  { name: "modes by key", setup: () => ({ elements: zoo() }), script: async r => {
    for (const [key, code, mods] of [["'", "Quote", "ctrl"], ["s", "KeyS", "alt"], ["z", "KeyZ", "alt"], ["r", "KeyR", "alt"], ["r", "KeyR", "alt"], ["/", "Slash", "alt"], ["m", "KeyM", "alt"], ["d", "KeyD", "alt shift"], ["f", "KeyF", "ctrl"], ["/", "Slash", "ctrl"], ["Delete", "Delete", "ctrl"]] as const) {
      await r.press(key, { code, mods });
    }
  } },
  { name: "theme by name", script: async r => { for (const theme of ["dark", "dark", "light"]) await r.action("toggleTheme", theme); } },
  { name: "background", setup: () => ({ elements: zoo() }), script: async r => {
    await r.action("changeViewBackgroundColor", { viewBackgroundColor: "#f8f9fa" });
    await r.action("changeViewBackgroundColor", { openPopup: "canvasBackground" });
    await r.action("changeViewBackgroundColor", { viewBackgroundColor: "#fff9db", openPopup: null });
    await r.action("undo");
    await r.action("undo");
    await r.action("redo");
  } },
  { name: "clear the canvas", setup: () => ({ elements: zoo(), state: { selectedElementIds: picked("box", "text"), gridModeEnabled: true, zenModeEnabled: true, currentItemStrokeColor: "#e03131", scrollX: 40, theme: "dark", stats: { open: true, panels: 3 }, viewBackgroundColor: "#f8f9fa" } as any }), script: async r => {
    await r.action("clearCanvas");
    await r.action("undo");
    await r.action("redo");
  } },
  ...(["rectangle", "image", "hand"] as const).map((tool): Case => ({ name: `clear the canvas with the ${tool} tool`, setup: () => ({ elements: zoo() }), script: async r => {
    await r.tool(tool, { locked: tool === "rectangle" });
    await r.action("clearCanvas");
  } })),
];

const rightClick = (r: Recorder, x: number, y: number) => r.click(x, y, { button: 2 });
/** Chooses an item of the open menu. */
const choose = (r: Recorder, name: string) => r.use(() => {
  const item = document.querySelector<HTMLElement>(`.context-menu [data-testid="${name}"]`);
  if (!item) throw new Error(`no ${name} on the menu`);
  item.click();
}, "contextMenu");

const grouped = () => inOrder([
  API.createElement({ type: "rectangle", id: "a", x: 200, y: 200, width: 100, height: 80, groupIds: ["g"], backgroundColor: "#ffc9c9" }),
  API.createElement({ type: "rectangle", id: "b", x: 400, y: 200, width: 100, height: 80, groupIds: ["g"], backgroundColor: "#ffc9c9" }),
  API.createElement({ type: "ellipse", id: "c", x: 600, y: 200, width: 100, height: 80, backgroundColor: "#ffc9c9" }),
  API.createElement({ type: "rectangle", id: "locked", x: 800, y: 200, width: 100, height: 80, backgroundColor: "#ffc9c9", locked: true }),
  ...labelled({ id: "inside", type: "rectangle", x: 250, y: 450, width: 120, height: 80, frameId: "f" }, "In it"),
  API.createElement({ type: "frame", id: "f", x: 200, y: 400, width: 300, height: 250 }),
  textAt("text", 700, 450, "free text", {}),
  textAt("fixed", 700, 550, "fixed text", { autoResize: false, width: 200 } as any),
  arrow("elbow", 900, 450, [[0, 0], [60, 0], [60, 80], [120, 80]], { elbowed: true }),
]);

const menus: Case[] = [
  { name: "menu of the canvas", setup: () => ({ elements: grouped() }), script: async r => {
    await rightClick(r, 1100, 700);
    await r.click(1200, 750);
    await r.press("a", { mods: "ctrl" });
    await rightClick(r, 1150, 120);
    await r.press("Escape");
  } },
  { name: "menu of the canvas in view mode", setup: () => ({ elements: grouped() }), script: async r => {
    await r.action("viewMode");
    await rightClick(r, 1100, 700);
    await r.setState({ contextMenu: null });
    await rightClick(r, 640, 240);
    await r.press("Escape");
    await r.press("r", { mods: "alt" });
    await r.press("Delete");
  } },
  { name: "view mode opens the canvas menu between selected group members", setup: () => ({ elements: grouped() }), script: async r => {
    await r.action("viewMode");
    await rightClick(r, 240, 240);
    await r.setState({ contextMenu: null });
    await rightClick(r, 350, 240);
  } },
  { name: "menu of an empty canvas", script: async r => { await rightClick(r, 600, 400); } },
  { name: "canvas menu after deleting the last element and undoing", setup: () => ({
    elements: [API.createElement({ type: "rectangle", id: "last", x: 100, y: 100, width: 100, height: 80 })],
    state: { selectedElementIds: picked("last") },
  }), script: async r => {
    await r.action("deleteSelectedElements");
    await rightClick(r, 600, 400);
    await r.setState({ contextMenu: null });
    await r.action("undo");
    await rightClick(r, 600, 400);
  } },
  { name: "menu of an element", setup: () => ({ elements: grouped() }), script: async r => {
    for (const [x, y] of [[240, 240], [640, 240], [840, 240], [310, 490], [350, 400], [740, 462], [740, 562], [930, 450]] as const) {
      await rightClick(r, x, y);
      await r.setState({ contextMenu: null });
    }
  } },
  { name: "menu of a selection", setup: () => ({ elements: grouped(), state: { selectedElementIds: picked("a", "b", "c"), selectedGroupIds: { g: true } } }), script: async r => {
    await rightClick(r, 350, 220);
    await r.setState({ contextMenu: null });
    await rightClick(r, 640, 240);
    await choose(r, "group");
    await rightClick(r, 640, 240);
    await choose(r, "ungroup");
  } },
  { name: "menu by touch", setup: () => ({ elements: grouped() }), script: async r => {
    await r.down(640, 240, { device: "touch" });
    await r.wait(1000);
    await r.up(640, 240, { device: "touch" });
    await r.setState({ contextMenu: null });
    await r.down(1100, 700, { device: "touch", wait: 500 });
    await r.up(1100, 700, { device: "touch", wait: 100 });
    await r.wait(1000);
  } },
  { name: "menu while drawing", setup: () => ({ elements: grouped() }), script: async r => {
    await r.tool("rectangle");
    await rightClick(r, 640, 240);
    await r.setState({ contextMenu: null });
    await r.down(1100, 700, { device: "pen", button: 2 });
    await r.up(1100, 700, { device: "pen", button: 2 });
  } },
  ...["wrapSelectionInFrame", "duplicateSelection", "toggleElementLock", "deleteSelectedElements"].map((name): Case => ({ name: `choose ${name}`, setup: () => ({ elements: grouped() }), script: async r => {
    await rightClick(r, 240, 240);
    await choose(r, name);
    await r.action("undo");
  } })),
  ...["selectAll", "unlockAllElements", "gridMode", "objectsSnapMode", "arrowBinding", "midpointSnapping", "zenMode", "viewMode", "minimap", "stats"].map((name): Case => ({ name: `choose ${name}`, setup: () => ({ elements: grouped() }), script: async r => {
    await rightClick(r, 1100, 700);
    await choose(r, name);
    await rightClick(r, 1100, 700);
  } })),
  { name: "a deleted element is not unlocked", setup: () => ({ elements: grouped() }), script: async r => {
    await rightClick(r, 840, 240);
    await choose(r, "deleteSelectedElements");
    await rightClick(r, 1100, 700);
  } },
  { name: "copy styles by the menu", setup: () => ({ elements: grouped() }), script: async r => {
    await rightClick(r, 640, 240);
    await choose(r, "copyStyles");
    await rightClick(r, 240, 240);
    await choose(r, "pasteStyles");
  } },
];

/** Not here: what goes to the clipboard, or to another part of the interface, or remembers what an earlier case copied. */
const ELSEWHERE = ["pasteStyles", "copy", "cut", "paste", "copyAsPng", "copyAsSvg", "copyText", "addToLibrary", "hyperlink", "copyElementLink", "arrange", "-"];
const open = async (r: Recorder, rng: Rng) => rightClick(r, ...somewhere(r, rng));
const pick = async (r: Recorder, rng: Rng) => {
  const { menu } = contextMenu(r) as { menu: string[] | null };
  const items = (menu ?? []).filter(name => !ELSEWHERE.includes(name));
  if (items.length) await choose(r, rng.pick(items));
};
const openAndPick = async (r: Recorder, rng: Rng) => { await open(r, rng); await pick(r, rng); };

/** An open menu keeps the keys to itself. */
const closed = (move: Move): Move => async (r, rng) => {
  if (r.h.state.contextMenu) await r.setState({ contextMenu: null });
  await move(r, rng);
};

export const cases: Case[] = [
  ...toggles, ...menus,
  ...randomCases("menu", 20, 8, rng => ({ elements: randomScene(rng, { count: rng.int(3, 7), labels: true, texts: true, notes: true, groups: true, frames: true, locked: true }) }), [openAndPick, openAndPick, open, click, box, closed(undo), closed(escape)]),
].map(one => ({ ...one, watch }));
