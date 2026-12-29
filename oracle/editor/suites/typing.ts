/** The cases of `textWysiwyg.test.tsx` and `textWysiwyg.outside.test.tsx` about texts outside of containers. */
import { at, finish, labelled, LONG, say, selecting, shape, textAt, textOf, toolClick, wrapped, write } from "../texts";

import type { Case, Recorder } from "../texts";

const TAB = "    ";

/** A text being edited, with nothing in it yet. */
const typing = (name: string, script: (r: Recorder) => Promise<void>, state = {}): Case => ({
  name, setup: { state },
  script: async r => {
    await toolClick(r, 300, 300);
    await script(r);
    await finish(r);
  },
});

const indents = ([
  ["a tab at the start of the first line", "Line#1\nLine#2", 0, 0, ""],
  ["a tab at the start of the second line", "Line#1\nLine#2", 10, 10, ""],
  ["a tab at the start of both lines", "Line#1\nLine#2\nLine#3", 2, 9, ""],
  ["no tab at the start of the first line", `${TAB}Line#1\nLine#2`, 0, 0, "shift"],
  ["no tab at the start of the second line", `Line#1\n${TAB}Line#2`, 15, 15, "shift"],
  ["no tab at the start of both lines", `${TAB}Line#1\n${TAB}Line#2\nLine#3`, 6, 17, "shift"],
  ["no tab, with the caret in it", `Line#1\n${TAB}Line#2`, 9, 9, "shift"],
  ["part of a tab removed", "Line#1\n  Line#2", 15, 15, "shift"],
  ["nothing removed", "Line#1\nLine#2", 9, 9, "shift"],
  ["a line before the first tab", `Line#1\n${TAB}Line#2\nLine#3`, 4, 20, "shift"],
  ["other letters", "žluťoučký\nкот\n漢字🎨", 12, 15, ""],
  ["other letters back", `žluť\n${TAB}кот\n ${TAB}漢字🎨`, 6, 16, "shift"],
] as const).map(([name, text, from, to, mods]) => typing(`indent: ${name}`, async r => {
  await write(r, text);
  await r.select(from, to);
  await r.press("Tab", { mods });
  await r.caret();
  await r.key("]", { mods: "ctrl" });
  await r.caret();
  await r.key("[", { mods: "ctrl" });
  await r.caret();
}));

const zooms: Case[] = [
  typing("the caret stays where it is as the zoom changes", async r => {
    await write(r, "abcdef");
    await r.select(3, 3);
    for (const [key, code] of [["-", "Minus"], ["-", "NumpadSubtract"], ["+", "NumpadAdd"], ["=", "Equal"], ["=", "Equal"], ["=", "Equal"], ["0", "Digit0"]]) {
      await r.press(key!, { code, mods: "ctrl" });
    }
  }),
  typing("the caret on a later line and the zoom", async r => {
    await write(r, "one\ntwo\n\nfour");
    for (const n of [5, 8, 9]) {
      await r.select(n, n);
      await r.press("=", { mods: "ctrl" });
    }
  }),
];

const widths: Case[] = [
  { name: "a growing text stops at the view", setup: { state: { width: 800, height: 400 } }, script: async r => {
    await toolClick(r, 40, 100);
    await write(r, LONG);
    await write(r, `${LONG} ${LONG}`);
    await finish(r);
  } },
  { name: "it stops short of a sidebar, by the zoom", setup: { state: { zoom: { value: 2 } } as any }, script: async r => {
    await r.panels({ sidebar: [900, 0, 1400, 900] });
    await toolClick(r, 40, 100);
    await write(r, "Excalidraw is an opensource virtual collaborative whiteboard");
    await finish(r);
  } },
  ...[2, 0.5, 0.2].map((value): Case => ({ name: `it stops at the widest width at zoom ${value}`, setup: { state: { width: 2000, zoom: { value } } as any }, script: async r => {
    await toolClick(r, 40, 100);
    await write(r, `${LONG} `.repeat(4));
    await finish(r);
  } })),
  ...([[100, 300, 400, LONG], [236, 300, 200, LONG], [236, 100, 200, LONG], [400, 300, 200, "Excalidraw is"], [400, 100, 200, "Excalidraw is"], [450, 100, 200, "hello\nworld"]] as const).map(([x, y, height, text], i): Case => ({
    name: `a text clear of the panels ${i}`, setup: { state: { width: 800, height: 400 } }, script: async r => {
      await toolClick(r, x, y);
      await r.panels({ stylesPanel: [16, 0, 216, 400], stats: [500, 0, 704, height] });
      await write(r, text);
      await r.type(" and");
      await finish(r);
    } })),
  { name: "a text that starts wrapping is brought into view", setup: { state: { width: 800, height: 400 } }, script: async r => {
    await toolClick(r, 300, 100);
    await write(r, LONG);
    await finish(r);
  } },
  { name: "one taller than the view is not brought in vertically", setup: { state: { width: 800, height: 1200 } }, script: async r => {
    await toolClick(r, 300, 100);
    await write(r, "line\n".repeat(20));
    await r.setState({ height: 400 });
    // The caret stays in view: a browser would follow it, which jsdom does not.
    await r.select(0, 0);
    await r.type(LONG);
    await finish(r);
  } },
  ...(["right", "center"] as const).map((currentItemTextAlign): Case => ({ name: `the anchor of a ${currentItemTextAlign} text where it stops growing`, setup: { state: { currentItemTextAlign, width: 1100 } }, script: async r => {
    await toolClick(r, 700, 300);
    await write(r, "short");
    await write(r, LONG);
    await r.type(" more");
    await finish(r);
  } })),
];

const wraps: Case[] = [
  { name: "an edited text keeps the width it wraps at", setup: () => ({ elements: [textAt("text1", 200, 200, "Excalidraw\nEditor")] }), script: async r => {
    await r.click(250, 210);
    await r.drag([[200 + textOf(r).width + 4, 225], [280, 225], [262, 225]]);
    await r.doubleClick(...at(r, textOf(r)));
    await write(r, `${textOf(r).text} is great!`);
    await write(r, "");
    await write(r, "Excalidraw Editor is great!");
    await finish(r);
  } },
  { name: "the original text comes back when it is unwrapped", setup: () => ({ elements: [textAt("text1", 200, 200, "Excalidraw\neditor\nis great!")] }), script: async r => {
    const pull = async (dx: number) => {
      const [x, y] = at(r, textOf(r), 1);
      await r.drag([[x + 4, y], [x + 4 + dx / 2, y], [x + 4 + dx, y]]);
    };
    await r.click(250, 210);
    await pull(-40);
    await r.doubleClick(...at(r, textOf(r)));
    await finish(r);
    await pull(60);
    await pull(-50);
    await r.doubleClick(...at(r, textOf(r)));
    await write(r, "Excalidraw\neditor\nis great!\nA new line!");
    await finish(r);
    await r.doubleClick(...at(r, textOf(r)));
    await say(r, "Excalidraw\neditor\nis great!");
    await pull(70);
  } },
];

const starts: Case[] = [
  { name: "Enter edits the selected text", setup: () => ({ elements: [textAt("text1", 200, 200, "ola"), shape({ type: "line", x: 150, y: 210, height: 0, points: [[0, 0], [200, 0]] as any })], state: selecting("text1") }), script: async r => {
    await r.press("Enter");
    await finish(r);
  } },
  { name: "Enter edits the selected text in a container", setup: () => ({
    elements: [shape({ type: "rectangle", boundElements: [{ type: "text", id: "a" }] }), textAt("a", 180, 140, "ola", { containerId: "rectangle1" } as any), textAt("b", 180, 140, "olb", { containerId: "rectangle1" } as any)],
    state: selecting("b"),
  }), script: async r => {
    await r.press("Enter");
    await finish(r);
  } },
  { name: "Enter edits the label though another text is above it", setup: () => ({
    elements: [shape({ type: "rectangle", boundElements: [{ type: "text", id: "a" }] }), textAt("a", 180, 140, "ola", { containerId: "rectangle1" } as any), textAt("b", 180, 140, "olb", { containerId: "rectangle1" } as any)],
    state: selecting("rectangle1"),
  }), script: async r => {
    await r.press("Enter");
    await finish(r);
  } },
  { name: "the text tool edits the text at the pointer", setup: () => ({ elements: [textAt("text1", 200, 200, "ola")] }), script: async r => {
    await toolClick(r, ...at(r, textOf(r)));
    await say(r, "ole");
  } },
  { name: "a new text is centered on the pointer", setup: { state: { currentItemFontFamily: 3, currentItemFontSize: 40 } }, script: async r => {
    await toolClick(r, 320, 280);
    await say(r, "new");
  } },
  { name: "a new text goes to the corner of its grid cell", setup: { state: { currentItemFontFamily: 3, currentItemFontSize: 40, gridModeEnabled: true, gridSize: 24 } }, script: async r => {
    await toolClick(r, 313, 286);
    await say(r, "new");
  } },
  { name: "Escape selects the text again", setup: () => ({ elements: [textAt("text1", 200, 200, "ola")], state: selecting("text1") }), script: async r => {
    await r.tool("selection");
    await r.press("Enter");
    await finish(r);
    await r.press("Enter");
    await r.key("Enter", { mods: "ctrl" });
  } },
  { name: "a click on a selected label edits it, one beside it doesn't", setup: () => ({ elements: labelled(shape({ type: "rectangle", width: 200, height: 90 }) as any, "Hello World!"), state: selecting("rectangle1") }), script: async r => {
    await r.click(110, 110);
    await r.click(200, 145);
    await finish(r);
  } },
  { name: "text is one step of history", script: async r => {
    await toolClick(r, 400, 400);
    await say(r, "plain");
    await r.press("z", { mods: "ctrl" });
    await r.press("z", { mods: "ctrl shift" });
    await r.doubleClick(...at(r, textOf(r)));
    await say(r, "");
    await r.press("z", { mods: "ctrl" });
  } },
  { name: "nothing typed leaves nothing", script: async r => {
    await toolClick(r, 400, 400);
    await finish(r);
    await toolClick(r, 400, 400);
    await write(r, "  \n ");
    await r.down(700, 700);
    await r.up(700, 700);
  } },
  { name: "a locked text tool starts the next text", script: async r => {
    await r.tool("text", { locked: true });
    await r.click(300, 300);
    await r.type("one");
    await r.click(600, 500);
    await r.click(600, 500);
    await r.type("two");
    await r.click(300, 600);
    await r.press("Escape");
    await r.press("Escape");
  } },
  { name: "clicks beside the text end the edit", setup: () => ({ elements: [textAt("text1", 200, 200, "ola"), shape({ type: "rectangle", x: 500, backgroundColor: "#ffc9c9" })] }), script: async r => {
    await r.doubleClick(...at(r, textOf(r)));
    await r.type("changed");
    await r.click(600, 150);
    await r.doubleClick(...at(r, textOf(r)));
    await r.type("again");
    await r.click(900, 700, { button: 2 });
    await r.setState({ contextMenu: null });
    await r.doubleClick(...at(r, textOf(r)));
    await r.type("last");
    await r.drag([[500, 400], [400, 100], [150, 150]]);
  } },
  { name: "typed line breaks and characters", script: async r => {
    await toolClick(r, 400, 400);
    await r.type("a");
    await r.type("\n");
    await r.type("bc");
    await r.type("\n\n");
    await r.type("漢字🎨 שלום");
    await r.select(2, 4);
    await r.type("");
    await r.type("x\ty");
    await finish(r);
  } },
  { name: "pasted text", script: async r => {
    await toolClick(r, 400, 400);
    await r.paste("one\r\ntwo\tthree");
    await r.select(1, 5);
    await r.paste("-");
    await r.paste("", JSON.stringify({ type: "excalidraw/clipboard", elements: [textAt("a", 0, 0, "first"), shape({ type: "rectangle" }), textAt("b", 0, 40, "second")] }));
    await r.paste("not this", JSON.stringify({ type: "excalidraw/clipboard", elements: [shape({ type: "rectangle" })] }));
    await finish(r);
  } },
];

const collaborator = { elements: () => [textAt("text1", 200, 200, "Hello")] };
const outside: Case[] = [
  { name: "the edit goes on when the window goes away", setup: () => ({ elements: collaborator.elements() }), script: async r => {
    await r.doubleClick(...at(r, textOf(r)));
    await r.type("mine");
    await r.away();
    await r.change("text1", { text: "theirs", originalText: "theirs" });
    await r.type("!");
    await r.change("text1", { text: "theirs", originalText: "theirs" });
    await finish(r);
  } },
  { name: "it ends when the keyboard goes elsewhere", setup: () => ({ elements: collaborator.elements() }), script: async r => {
    await r.doubleClick(...at(r, textOf(r)));
    await r.type("mine");
    await r.leave();
  } },
  { name: "a change from outside is taken until something is typed", setup: () => ({ elements: collaborator.elements() }), script: async r => {
    await r.doubleClick(...at(r, textOf(r)));
    await r.select(2, 5);
    await r.change("text1", { text: "Hi", originalText: "Hi" });
    await r.caret();
    await r.change("text1", { x: 300 });
    await r.type("there");
    await r.change("text1", { text: "no", originalText: "no" });
    await finish(r);
  } },
  { name: "it ends when the text is deleted", setup: () => ({ elements: collaborator.elements() }), script: async r => {
    await r.doubleClick(...at(r, textOf(r)));
    await r.type("mine");
    await r.change("text1", { isDeleted: true });
  } },
  { name: "a label and its container in step with the outside", setup: () => ({ elements: labelled(shape({ type: "rectangle", width: 120, height: 60 }) as any, "Hello") }), script: async r => {
    await r.doubleClick(160, 130);
    await r.change("rectangle1-label", { text: "one\ntwo\nthree\nfour", originalText: "one\ntwo\nthree\nfour", height: 100 });
    await r.change("rectangle1", { x: 300 });
    await finish(r);
  } },
];

/** jsdom shows the styles panel without a size, which our editor cannot know. */
const withoutPanels = (kase: Case): Case => ({ ...kase, script: async r => {
  await r.panels({ stylesPanel: [0, 0, 0, 0] });
  await kase.script(r);
} });

const edges: Case[] = [
  {
    name: "click just outside a text box with a fractional width",
    setup: () => ({ elements: [{ ...textAt("a", 410.25, 300, "two\nlines"), textAlign: "center", autoResize: false, width: 84.5 }] }),
    async script(r) {
      await toolClick(r, 495, 325);
      await r.move(494, 325);
      await r.move(495, 325);
      await finish(r);
    },
  },
  {
    name: "the right edge of a label includes room for its caret",
    setup: () => ({ elements: labelled({ type: "rectangle", id: "box", x: 399.95, y: 300, width: 140, height: 100 }, "Yes") }),
    async script(r) {
      await toolClick(r, 470, 350);
      await r.move(486, 350);
      await r.move(487, 350);
      await finish(r);
    },
  },
  {
    name: "zoom while the pointer is on the start of an empty text",
    async script(r) {
      await r.doubleClick(862, 584);
      await r.press("=", { mods: "ctrl" });
      await finish(r);
    },
  },
];

export const cases = [...starts, ...indents, ...zooms, ...widths.map(withoutPanels), ...wraps, ...outside, ...edges];
