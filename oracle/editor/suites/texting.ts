/** Random hands at texts and labels: the text tool, typing, ending the edit, wrapping, binding and freeing. */
import { API } from "../../helpers/api";
import { inView, moves, randomCases, randomDrag, randomScene, somewhere, textAt } from "../random";
import { arrow, inOrder } from "../scenes";

import type { ExcalidrawElement, ExcalidrawTextElement } from "@excalidraw/element/types";
import type { ActionName } from "../../../actions/types";
import type { Case, Recorder } from "../recorder";
import type { Move, Rng, SceneOptions } from "../random";

const WORDS = ["a", "word", "two words", "several words in a row", "one\ntwo", "\n", " ", "", "漢字かな", "žluť", "- item", "Supercalifragilistic"];

/** Only while a text is being edited, or only while none is. */
const typing = (move: Move): Move => async (r, rng) => { if (r.typing) await move(r, rng); };
const idle = (move: Move): Move => async (r, rng) => { if (!r.typing) await move(r, rng); };

/** A label by itself cannot be selected: its container is. */
const pickSome = async (r: Recorder, rng: Rng, all = r.elements) => {
  const from = all.filter(element => !("containerId" in element && element.containerId));
  const picked = from.filter(() => rng.chance(0.4));
  await r.setState({ selectedElementIds: Object.fromEntries((picked.length ? picked : from.slice(0, 1)).map(({ id }) => [id, true as const])), selectedGroupIds: {}, editingGroupId: null, selectedLinearElement: null });
};

const range = async (r: Recorder, rng: Rng) => {
  const { length } = r.typing!.value;
  const [from, to] = [rng.int(0, length), rng.int(0, length)].sort((a, b) => a - b) as [number, number];
  await (rng.chance(0.4) ? r.select() : rng.chance(0.4) ? r.select(length, length) : r.select(from, to));
};

/** The view follows a caret that leaves it, which only a browser does. */
const hasRoom = ({ h }: Recorder, word: string) => {
  const element = h.elements.find(({ id }) => id === h.state.editingTextElement?.id) as ExcalidrawTextElement;
  const { width, height, scrollX, scrollY, zoom: { value: zoom } } = h.state;
  const lines = word.split("\n");
  const right = element.x + element.width + Math.max(...lines.map(line => line.length)) * element.fontSize;
  const bottom = element.y + element.height + lines.length * element.fontSize * element.lineHeight;
  return (right + scrollX) * zoom < width && (bottom + scrollY) * zoom < height;
};

const hands = {
  tool: idle(async (r, rng) => { await r.tool("text", rng.chance(0.2) ? { locked: true } : {}); }),
  aim: idle(async (r, rng) => {
    if (r.h.state.activeTool.type !== "text") await r.tool("text");
    const at = somewhere(r, rng);
    if (!inView(at)) return;
    if (rng.chance(0.25)) await randomDrag(r, rng, at);
    else await r.click(...at, { mods: rng.pick(["", "", "", "ctrl", "alt", "shift"]), wait: 700 });
  }),
  write: typing(async (r, rng) => {
    await range(r, rng);
    for (let i = 0; i < (rng.chance(0.4) ? 2 : 1); i++) {
      const word = rng.pick(WORDS);
      // Nobody can type nothing: it stands for Backspace over a selection.
      if (!hasRoom(r, word)) continue;
      if (word || r.typing!.selectionStart !== r.typing!.selectionEnd) await r.type(word);
    }
  }),
  indent: typing(async (r, rng) => {
    await range(r, rng);
    await r.press("Tab", { mods: rng.pick(["", "shift"]) });
    await r.caret();
  }),
  finish: typing(async (r, rng) => {
    const way = rng.int(0, 4);
    if (way === 0) await r.key("Enter", { mods: "ctrl" });
    else if (way === 1) await moves.click(r, rng);
    else if (way === 2) await r.leave();
    else await r.press("Escape");
  }),
  zoom: typing(async (r, rng) => r.press(rng.pick(["=", "-"]), { mods: "ctrl" })),
  resize: async (r: Recorder) => r.press("w", { mods: "alt" }),
  enter: idle(async (r, rng) => {
    if (rng.chance(0.6)) await pickSome(r, rng, [rng.pick(r.elements)]);
    if (r.elements.length) await r.press("Enter");
  }),
  double: idle(async (r, rng) => {
    const at = somewhere(r, rng);
    if (inView(at)) await r.doubleClick(...at, { mods: rng.pick(["", "", "", "ctrl"]), wait: 700 });
  }),
  act: (...names: ActionName[]) => idle(async (r, rng) => {
    await pickSome(r, rng);
    for (let i = 0; i < (rng.chance(0.4) ? 2 : 1); i++) {
      const name = rng.pick(names);
      const { actionManager } = r.h.app;
      if (actionManager.isActionEnabled(actionManager.actions[name])) await r.action(name);
    }
  }),
  wrapKey: idle(async (r, rng) => {
    if (rng.chance(0.7)) await pickSome(r, rng);
    for (let i = 0; i < rng.int(1, 3); i++) await r.press("w");
  }),
  hover: moves.hover,
  drag: idle(moves.drag),
  handle: moves.handle,
  undo: idle(moves.undo),
  redo: idle(moves.redo),
} satisfies Record<string, Move | ((...names: ActionName[]) => Move)>;

const labelledArrows = (rng: Rng): ExcalidrawElement[] => [0, 1].flatMap(i => {
  const [x, y, dx, dy] = [rng.int(150, 700), rng.int(500, 650), rng.int(100, 250), rng.int(-120, 120)];
  const id = `arrow${i}`;
  if (rng.chance(0.4)) return [arrow(id, x, y, [[0, 0], [dx, dy]])];
  const label = textAt(`${id}-label`, x + dx / 2 - 20, y + dy / 2 - 12.5, "Label", { containerId: id, textAlign: "center", verticalAlign: "middle", labelPosition: rng.chance(0.3) ? 0.7 : null } as any);
  return [arrow(id, x, y, [[0, 0], [dx, dy]], { boundElements: [{ id: label.id, type: "text" }] }), label];
});

const looseTexts = (rng: Rng) => [0, 1, 2].map(i => {
  // Equal places in the order are sorted by id, and what is made later is called `id…`.
  const text = textAt(`a-text${i}`, rng.int(150, 900), rng.int(120, 650), rng.pick(["Hello", "two\nlines", "a longer text"]), {
    textAlign: rng.pick(["left", "center", "right"]), angle: rng.chance(0.3) ? rng.range(0, 6.28) : 0,
  } as any);
  return rng.chance(0.4) ? ({ ...text, autoResize: false, width: text.width + rng.int(10, 60) } as ExcalidrawElement) : text;
});

const scene = (options: SceneOptions, more: (rng: Rng) => ExcalidrawElement[] = () => []) => (rng: Rng) => ({
  elements: inOrder([...randomScene(rng, { count: rng.int(2, 5), ...options }), ...more(rng)]),
});

const { tool, aim, write, indent, finish, zoom, resize, enter, double, wrapKey, hover, drag, handle, undo, redo } = hands;

export const cases: Case[] = [
  {
    name: "text targets under a rotated fill and at overlapping arrow tips",
    setup: () => ({ elements: inOrder([
      API.createElement({ type: "rectangle", id: "under", x: 250, y: 250, width: 100, height: 100 }),
      API.createElement({ type: "rectangle", id: "turned", x: 200, y: 285, width: 500, height: 30, angle: Math.PI / 2, backgroundColor: "#ffc9c9" }),
      arrow("lower", 700, 500, [[0, 0], [100, 0]]),
      arrow("upper", 700, 400, [[0, 0], [200, 0]], { angle: Math.PI / 2, roughness: 0 }),
    ]) }),
    async script(r) {
      await r.tool("text");
      await r.move(450, 300);
      await r.move(300, 300);
      await r.move(800, 300);
      await r.move(810.5, 500);
      await r.move(812, 500);
    },
  },
  ...randomCases("text tool", 30, 9, scene({ labels: true, rotated: true }, looseTexts), [tool, aim, aim, aim, write, write, finish, finish, hover, undo, redo]),
  ...randomCases("labels", 30, 9, scene({ labels: true, rotated: true, notes: true }), [enter, enter, double, write, write, write, finish, handle, undo, redo]),
  ...randomCases("notes", 20, 9, scene({ notes: true, count: 3 }), [enter, enter, write, write, write, finish, handle, handle, undo]),
  ...randomCases("arrow labels", 20, 9, scene({ count: 1 }, labelledArrows), [aim, enter, double, write, write, finish, drag, drag, undo]),
  ...randomCases("editing", 30, 10, scene({ texts: true, count: 4 }, looseTexts), [double, double, enter, write, write, write, indent, zoom, resize, finish, handle]),
  ...randomCases("free and bound", 40, 6, scene({ labels: true, texts: true, notes: true, rotated: true }, looseTexts), [hands.act("bindText", "unbindText", "wrapTextInContainer"), hands.act("toggleWrap"), wrapKey, wrapKey, resize, handle, undo, redo]),
  ...[true, false].map((isLabelled): Case => ({
    name: `${isLabelled ? "the label" : "the middle"} of an arrow whose points are open`,
    setup: () => ({ elements: inOrder([
      arrow("arrow", 200, 300, [[0, 0], [300, 80]], isLabelled ? { boundElements: [{ id: "label", type: "text" }] } : {}),
      ...(isLabelled ? [textAt("label", 320, 330, "Label", { containerId: "arrow", textAlign: "center", verticalAlign: "middle" } as any)] : []),
    ]) }),
    script: async r => {
      await r.click(230, 308);
      await r.press("Enter", { mods: "ctrl" });
      await r.doubleClick(350, 340, { wait: 700 });
      await r.wait(100);
      if (r.typing) await r.type("more");
      await r.press("Escape");
      await r.click(800, 600, { wait: 700 });
      await r.action("undo");
    },
  })),
  {
    name: "the side of a text being edited, pulled away from the pointer",
    script: async r => {
      await r.doubleClick(706, 353, { wait: 700 });
      await r.drag([[703, 353], [687, 373], [711, 381], [660, 350]], { wait: 700 });
      await r.press("Escape");
    },
  },
  ...randomCases("free and bound in frames", 20, 6, scene({ labels: true, texts: true, frames: true, groups: true }), [hands.act("bindText", "unbindText", "wrapTextInContainer"), hands.act("toggleWrap"), wrapKey, undo, redo]),
  {
    name: "zoom while drawing a text box, then finish typing",
    async script(r) {
      await r.tool("text");
      await r.down(572, 368);
      await r.move(807, 372, { wait: 16 });
      await r.press("=", { mods: "ctrl" });
      await r.up(807, 372);
      await r.type("Hello");
      await r.press("Escape");
    },
  },
  {
    name: "change modifiers before releasing a new text box",
    async script(r) {
      await r.tool("text");
      await r.down(480, 320, { mods: "ctrl" });
      await r.move(410, 330, { mods: "ctrl", wait: 16 });
      await r.key("Shift", { mods: "ctrl shift" });
      await r.up(410, 330, { mods: "ctrl shift" });
      await r.key("Shift", { mods: "ctrl", up: true });
      await r.key("Control", { up: true });
    },
  },
];

