/** Styles changed while a text is being edited: loose, wrapped, turned, in shapes, notes and arrows, or not typed yet. */
import { CLASSES } from "@excalidraw/common";

import { fireEvent } from "../../test-utils";
import { components } from "../panels";
import { arrow, inOrder } from "../scenes";
import { at, finish, labelled, selecting, shape, textAt, textOf, toolClick, wrapped, write } from "../texts";

import type { ExcalidrawElement } from "@excalidraw/element/types";
import type { ActionName } from "../../../actions/types";
import type { Case, Recorder } from "../texts";

const NUNITO = { currentItemFontFamily: 6 }, COMIC = { currentItemFontFamily: 8 };

const CHANGES: [name: string, changes: [ActionName, unknown?][]][] = [
  ["size", [["changeFontSize", 36], ["increaseFontSize"], ["decreaseFontSize"], ["changeFontSize", 16]]],
  ["family", [["changeFontFamily", NUNITO], ["changeFontFamily", COMIC]]],
  ["alignment", [["changeTextAlign", "right"], ["changeTextAlign", "center"], ["changeTextAlign", "left"], ["changeVerticalAlign", "bottom"], ["changeVerticalAlign", "top"]]],
  ["look", [["changeStrokeColor", { color: "#1971c2" }], ["changeBackgroundColor", { color: "#ffec99" }], ["changeOpacity", 50]]],
];

const around = (type: string, more = {}) => () => labelled({ id: "box", type, x: 200, y: 200, width: 200, height: 120, ...more } as any, "In a shape");

const label = () => textAt("label", 320, 330, "Label", { containerId: "arrow", textAlign: "center", verticalAlign: "middle" } as any);

const PLACES: [name: string, elements: () => ExcalidrawElement[]][] = [
  ["a text", () => [textAt("text1", 200, 200, "some words\nand more")]],
  ["a centered text", () => [textAt("text1", 200, 200, "some words\nand more", { textAlign: "center" } as any)]],
  ["a turned text", () => [textAt("text1", 200, 200, "some words\nand more", { textAlign: "right", angle: 0.7 } as any)]],
  ["a wrapped text", () => [wrapped()]],
  ["a rectangle", around("rectangle")],
  ["a turned diamond", around("diamond", { angle: 0.4 })],
  ["a sticky note", around("stickynote", { height: 200, baseHeight: 200, backgroundColor: "#ffec99" })],
  ["an arrow", () => [arrow("arrow", 200, 300, [[0, 0], [300, 80]], { boundElements: [{ id: "label", type: "text" }] }), label()]],
];

const edit = async (r: Recorder) => {
  await r.setState(selecting(r.elements[0]!.id));
  await r.press("Enter");
};

const places: Case[] = PLACES.flatMap(([place, elements]) => CHANGES.map(([change, actions]): Case => ({
  name: `${change} in ${place}`,
  setup: () => ({ elements: inOrder(elements()) }),
  script: async r => {
    await edit(r);
    await r.select(2, 5);
    for (const [name, value] of actions) {
      await r.action(name, value);
      await r.caret();
      await r.type("w ");
    }
    await finish(r);
    await r.action("undo");
    await r.action("undo");
    await r.action("redo");
  },
})));

const fresh: Case[] = CHANGES.map(([change, actions]): Case => ({
  name: `${change} before the first letter`,
  script: async r => {
    await toolClick(r, 400, 300);
    for (const [name, value] of actions) await r.action(name, value);
    await r.type("abc");
    await finish(r);
    await toolClick(r, 400, 500);
    await r.type("like the last");
    await finish(r);
  },
}));

const picker = () => components("FontPicker")[0]!.props;

const others: Case[] = [
  { name: "only the edited text and the selection change", setup: () => ({ elements: inOrder([textAt("text1", 200, 200, "edited"), textAt("text2", 200, 300, "another"), shape({ type: "rectangle", x: 500 })]) }), script: async r => {
    await r.setState(selecting("text1"));
    await r.press("Enter");
    await r.action("changeFontSize", 28);
    await r.action("changeTextAlign", "right");
    await finish(r);
    await r.setState(selecting("text2"));
    await r.action("changeFontSize", 36);
  } },
  { name: "fonts tried while typing", setup: () => ({ elements: inOrder([textAt("text1", 200, 200, "edited")]) }), script: async r => {
    await edit(r);
    // Upstream hears presses on its panels from the next frame on.
    await r.wait(100);
    // The press is what keeps the edit going while the picker has the keyboard.
    await r.use(() => { fireEvent.pointerDown(document.querySelector(`.${CLASSES.SHAPE_ACTIONS_MENU}`)!); picker().onPopupChange(true); });
    await r.use(() => picker().onHover(6));
    await r.use(() => picker().onHover(7));
    await r.use(() => picker().onLeave());
    await r.use(() => picker().onHover(8));
    await r.use(() => picker().onSelect(8));
    await r.use(() => picker().onPopupChange(false));
    await r.type("more");
    await finish(r);
  } },
  { name: "a label grows its shape", setup: () => ({ elements: inOrder(around("rectangle", { height: 40 })()) }), script: async r => {
    await edit(r);
    await write(r, "several words that need some room");
    await r.action("changeFontSize", 36);
    await r.action("changeFontSize", 16);
    await finish(r);
  } },
  { name: "a click beside it after a change", setup: () => ({ elements: inOrder([textAt("text1", 200, 200, "edited")]) }), script: async r => {
    await r.doubleClick(...at(r, textOf(r)));
    await r.action("changeFontSize", 36);
    await r.click(700, 600);
    await r.action("undo");
  } },
];

export const cases: Case[] = [...places, ...fresh, ...others];
