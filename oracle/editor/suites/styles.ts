/** Changing styles, by actions, keys and the controls of the panel, which is compared after every step. */
import { API } from "../../helpers/api";
import { components, stylePanel } from "../panels";
import { labelled, moves, randomCases, randomScene, textAt } from "../random";
import { inOrder, KINDS, picked, styled, zoo } from "../scenes";

import type { ActionName } from "../../../actions/types";
import type { ToolType } from "../../../types";
import type { Case, Recorder } from "../recorder";
import type { Rng } from "../random";

const { click, box, undo, redo } = moves;

const REMEMBERED = [
  "currentItemStrokeColor", "currentItemBackgroundColor", "currentItemStickynoteStrokeColor", "currentItemStickynoteBackgroundColor",
  "currentItemFillStyle", "currentItemStrokeWidthKey", "currentItemStrokeStyle", "currentItemRoughness", "currentItemOpacity",
  "currentItemFontFamily", "currentItemFontSize", "currentItemTextAlign", "currentItemStartArrowhead", "currentItemEndArrowhead",
  "currentItemRoundness", "currentItemArrowType", "currentItemStrokeVariability",
] as const;
const watch: Case["watch"] = r => ({
  ...stylePanel(r),
  hoveredFont: r.h.state.currentHoveredFontFamily,
  ...Object.fromEntries(REMEMBERED.map(key => [key, r.h.state[key]])),
});

const CHANGES: [ActionName, unknown[]][] = [
  ["changeStrokeColor", [{ color: "#1971c2" }, { color: "transparent" }, { color: "#ffffff" }]],
  ["changeBackgroundColor", [{ color: "#ffec99" }, { color: "transparent" }, { color: "#1e1e1e" }]],
  ["changeFillStyle", ["hachure", "cross-hatch", "zigzag", "solid"]],
  ["changeStrokeWidth", ["thin", "bold", "medium"]],
  ["changeSloppiness", [2, 0, 1]],
  ["changeStrokeStyle", ["dashed", "dotted", "solid"]],
  ["changeFreedrawMode", ["variable", "constant"]],
  ["changeOpacity", [50, 0, 100]],
  ["changeRoundness", ["round", "sharp"]],
  ["changeArrowhead", [{ position: "start", type: "triangle" }, { position: "end", type: null }, { position: "end", type: "cardinality_many" }, { position: "start", type: null }]],
  ["changeArrowType", ["round", "elbow", "sharp"]],
  ["changeFontSize", [16, 28, 36, 20]],
  ["increaseFontSize", [undefined]],
  ["decreaseFontSize", [undefined]],
  ["changeFontFamily", [{ currentItemFontFamily: 6 }, { currentItemFontFamily: 8 }, { currentItemFontFamily: 5 }]],
  ["changeTextAlign", ["left", "center", "right"]],
  ["changeVerticalAlign", ["top", "bottom", "middle"]],
];

/** Selects these of `styled`, by the names they start with. */
const select = async (r: Recorder, ids: readonly string[]) => {
  const names = styled().map(element => element.id);
  await r.setState({ selectedElementIds: picked(...ids.map(id => r.h.elements[names.indexOf(id)]!.id)) as any });
};

const each: Case[] = CHANGES.map(([name, values]): Case => ({
  name, watch,
  setup: () => ({ elements: styled(), state: { selectedElementIds: picked(...KINDS) } }),
  script: async r => {
    for (const value of values) await r.action(name, value);
    await r.action("undo");
    await select(r, ["to", "note", "text", "arrow", "pen"]);
    for (const value of values.slice(0, 2)) await r.action(name, value);
    await select(r, []);
    await r.action(name, values[0]);
  },
}));

const shown: Case[] = [
  ...KINDS.map((id): Case => ({ name: `panel of ${id}`, watch, setup: () => ({ elements: styled(), state: { selectedElementIds: picked(id) } }), script: async r => { await r.wait(0); } })),
  { name: "panel of pairs", watch, setup: () => ({ elements: styled() }), script: async r => {
    for (const ids of [["from", "to"], ["arrow", "arrow2"], ["arrow", "line"], ["text", "text2"], ["text", "box"], ["note", "note2"], ["note", "from"], ["box", "box-label"], ["f", "f2"], ["f", "from"], ["from", "to", "round"], ["pen", "from"], ["box", "box2"]]) await select(r, ids);
  } },
  { name: "panel of tools", watch, setup: () => ({ elements: styled() }), script: async r => {
    const tools: ToolType[] = ["rectangle", "diamond", "ellipse", "arrow", "line", "freedraw", "text", "stickynote", "image", "frame", "eraser", "hand", "laser", "lasso", "bucketfill", "autoshape", "embeddable", "selection"];
    for (const tool of tools) {
      await r.tool(tool);
      if (tool === "rectangle" || tool === "bucketfill") for (const color of ["#ffec99", "transparent"]) await r.setState({ currentItemBackgroundColor: color });
    }
  } },
  { name: "panel of an image", watch, setup: () => ({ elements: zoo(), state: { selectedElementIds: picked("image") } }), script: async r => { await r.wait(0); } },
  { name: "panel of a line", watch, setup: () => ({ elements: zoo(), state: { selectedElementIds: picked("line") } }), script: async r => { await r.wait(0); } },
  { name: "panel of legacy roundness", watch, setup: () => ({ elements: inOrder([
    API.createElement({ type: "rectangle", id: "a", x: 150, y: 150, width: 120, height: 80, roundness: { type: 1 } as any }),
    API.createElement({ type: "rectangle", id: "b", x: 350, y: 150, width: 120, height: 80, fillStyle: "zigzag", backgroundColor: "#ffc9c9" }),
  ]), state: { selectedElementIds: picked("a") } }), script: async r => {
    await r.action("changeRoundness", "sharp");
    await r.action("undo");
    await r.click(400, 190);
  } },
  { name: "panel with pinned colours", watch, setup: () => ({ elements: styled(), state: { selectedElementIds: picked("from") } }), script: async r => {
    await r.setState({ colorTopPicks: { elementStroke: ["#111111", "#222222"], elementBackground: ["#333333"], stickyNoteBackground: ["#444444"], stickyNoteStroke: ["#555555"], bucketFill: ["#666666"] } as any });
    await select(r, ["note"]);
    await select(r, ["note", "from"]);
    await r.tool("bucketfill");
  } },
];

const picker = () => components("FontPicker")[0]!.props;
const EXCALIFONT = 5, NUNITO = 6, COMIC = 8, LILITA = 7;

const fonts: Case[] = [
  ["texts", ["text", "text2"]], ["labels", ["box", "note2", "text"]], ["a note", ["note2"]], ["nothing with text", ["from"]],
].map(([name, ids]): Case => ({
  name: `try fonts on ${name}`, watch,
  setup: () => ({
    elements: name === "a note" || name === "labels" ? noted() : styled(),
    state: { selectedElementIds: picked(...ids as string[]), currentItemFontFamily: 5 },
  }),
  script: async r => {
    if (!components("FontPicker").length) return r.wait(0) as Promise<void>;
    await r.use(() => picker().onPopupChange(true));
    await r.use(() => picker().onHover(NUNITO));
    await r.use(() => picker().onHover(LILITA));
    await r.use(() => picker().onLeave());
    await r.use(() => picker().onHover(COMIC));
    await r.use(() => picker().onPopupChange(false));
    await r.use(() => picker().onPopupChange(true));
    await r.use(() => picker().onHover(LILITA));
    await r.use(() => picker().onSelect(NUNITO));
    await r.action("undo");
    await r.use(() => picker().onSelect(EXCALIFONT));
  },
}));

const noted = () => inOrder([
  ...labelled({ id: "note2", type: "stickynote", x: 150, y: 150, width: 160, height: 160, baseHeight: 160, backgroundColor: "#ffec99" } as any, "A longer note that wraps"),
  ...labelled({ id: "box", type: "rectangle", x: 400, y: 150, width: 120, height: 60 }, "In a box"),
  textAt("text", 600, 200, "free", { textAlign: "center" } as any),
]);

const control = (selector: string) => () => {
  const element = document.querySelector<HTMLElement>(selector);
  if (!element) throw new Error(`no ${selector}`);
  element.click();
};
const CONTROLS = [
  "strokeWidth-thin", "strokeWidth-bold", "fill-hachure", "fill-cross-hatch", "fill-solid", "fontSize-small", "fontSize-large", "fontSize-veryLarge",
  "align-left", "align-horizontal-center", "align-right", "align-top", "align-middle", "align-bottom", "sharp-arrow", "round-arrow", "elbow-arrow",
  "color-top-pick-#e03131", "color-top-pick-#ffc9c9", "color-top-pick-transparent", "color-top-pick-#1e1e1e",
];
/** Clicks something on the panel that is not chosen yet. */
const usePanel = async (r: Recorder, rng: Rng) => {
  const there = CONTROLS.filter(id => { const element = document.querySelector<HTMLInputElement>(`[data-testid="${id}"]`); return element && !element.checked; });
  if (there.length) await r.use(control(`[data-testid="${rng.pick(there)}"]`));
};
const change = async (r: Recorder, rng: Rng) => {
  const [name, values] = rng.pick(CHANGES);
  await r.action(name, rng.pick(values));
};
const resize = async (r: Recorder, rng: Rng) => r.press(rng.pick([">", "<", ".", ","]), { mods: "ctrl shift", code: "Period" });
const all = async (r: Recorder) => r.action("selectAll");

export const cases: Case[] = [
  ...each, ...shown, ...fonts,
  ...randomCases("style", 17, 8, rng => ({ elements: randomScene(rng, { count: rng.int(4, 8), labels: true, texts: true, notes: true, groups: true }) }), [change, change, usePanel, usePanel, resize, click, click, box, all, undo, redo]),
  ...randomCases("style anything", 9, 8, rng => {
    const ours = styled();
    const elements = [...ours, ...zoo().filter(({ id }) => !ours.some(element => element.id === id))];
    return { elements: inOrder(whole(elements.filter(() => rng.chance(0.4)))) };
  }, [change, change, change, usePanel, usePanel, click, box, all, undo, redo]),
].map(one => ({ ...one, watch }));

/** Without what is bound to an element that is not there. */
function whole(elements: ReturnType<typeof styled>) {
  const ids = new Set(elements.map(element => element.id));
  const kept = elements.filter(element => !("containerId" in element) || !element.containerId || ids.has(element.containerId));
  const left = new Set(kept.map(element => element.id));
  return kept.map(element => {
    const next: any = { ...element, index: null, boundElements: element.boundElements?.filter(({ id }) => left.has(id)) ?? null };
    for (const end of ["startBinding", "endBinding"]) if (next[end] && !left.has(next[end].elementId)) next[end] = null;
    return next;
  });
}
