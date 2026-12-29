/** Copying and pasting: `tests/clipboard.test.tsx` of upstream, the branches it leaves out, and random hands. */

import { getNonDeletedElements } from "@excalidraw/element";
import { serializeAsClipboardJSON } from "../../../clipboard";
import { box, frame, inWorld, one, outside, pngFile, scene, textFile } from "../outside";
import { moves, randomCases, randomScene, somewhere } from "../random";

import type { ExcalidrawElement } from "@excalidraw/element/types";
import type { AppState } from "../../../types";
import type { Outside, Part } from "../outside";
import type { Move } from "../random";
import type { Case, Recorder } from "../recorder";

const json = (elements: ExcalidrawElement[]) => serializeAsClipboardJSON({ elements: getNonDeletedElements(elements), files: null });

const LONG = "Excalidraw is an opensource virtual collaborative whiteboard for sketching hand-drawn like diagrams!";
const zoomed = { zoom: { value: 8 } } as Partial<AppState>;

const texts: Case[] = [
  one("fit a wrapped paste to its contents before releasing the shortcut", async (o, r) => {
    await r.move(545, 194);
    await o.paste({ text: LONG });
    await r.click(1033, 191);
  }),
  one("lines are one text that can be split, and undone", async (o, r) => {
    await r.move(300, 300);
    await o.paste({ text: "sajgfakfn\n\n  aaksfnknas\nakefnkasf\n" });
    await o.toastButton();
    await r.press("z", { mods: "ctrl" });
    await r.press("z", { mods: "ctrl shift" });
  }),
  one("a text of blank lines is nothing", o => o.paste({ text: "\n\n\n\n\n" })),
  one("an empty clipboard", o => o.paste({})),
  one("lines are apart by half a line", async (o, r) => {
    await r.move(100, 100);
    await o.paste({ text: "hkhkjhki\njgkjhffjh\n\n\njgkjhffjh" });
    await o.toastButton();
  }),
  ...(["left", "center", "right"] as const).map(currentItemTextAlign => one(`split lines are aligned: ${currentItemTextAlign}`, async (o, r) => {
    await r.move(500, 300);
    await o.paste({ text: "short\nmuch longer line" });
    await o.toastButton();
    await o.paste({ text: "short\nmuch longer line\nthird" });
    await o.toastButton();
  }, [], { currentItemTextAlign })),
  one("long lines wrap and stay wrapped when split", async (o, r) => {
    await r.move(700, 450);
    await o.paste({ text: `short\n${LONG}\n${LONG} ${LONG}\nshort` });
    await o.toastButton();
  }, [], zoomed),
  one("a word that is broken up", async (o, r) => {
    await r.move(700, 450);
    await o.paste({ text: `${"abcdefghijklmnopqrstuvwx".repeat(5)}\nshort` });
    await o.toastButton();
  }, [], zoomed),
  one("a split line that left the frame", async (o, r) => {
    await r.move(300, 300);
    await o.paste({ text: "a\nb\nc\nd" });
    await o.toastButton();
  }, [frame("f", 200, 240, 200, 120)]),
  one("split lines take the place of the text", async (o, r) => {
    await r.move(300, 300);
    await o.paste({ text: "a\nb" });
    await o.paste({ text: await json(scene(box("x", 0, 0))) });
    await r.press("z", { mods: "ctrl" });
    await o.paste({ text: "c\nd" });
    await o.toastButton();
  }),
  one("only the last paste can be split", async (o, r) => {
    await r.move(300, 300);
    await o.paste({ text: "a\nb" });
    await o.paste({ text: "c\nd" }, { isPlain: true });
  }),
  one("the offer goes away by itself", async (o, r) => {
    await o.paste({ text: "a\nb" });
    await r.wait(7900);
    await r.wait(200);
  }),
  one("composed characters", async (o, r) => {
    await r.move(700, 450);
    await o.paste({ text: "Excalidraw is an opensource virtual cafe\u0301 whiteboard\nTAIL" });
    await o.toastButton();
  }, [], zoomed),
  one("split, with many blank lines, around the pointer", async (o, r) => {
    await r.move(300, 300);
    await o.paste({ text: `first${"\n".repeat(50)}second` });
  }, [], { splitOnPaste: true }),
  one("split as chosen before, and joined again", async (o, r) => {
    const text = `short  \n\n${LONG}\nshort`;
    await r.move(700, 450);
    await o.paste({ text });
    await o.toastButton();
    await o.paste({ text }, { isPlain: true });
    await o.paste({ text });
    await o.toastButton();
    await r.press("z", { mods: "ctrl" });
    await o.paste({ text });
  }, [], zoomed),
  one("joining lines that are gone does nothing", async (o, r) => {
    await r.move(300, 300);
    await o.paste({ text: "a\nb\nc" });
    await r.press("z", { mods: "ctrl" });
    await o.toastButton();
  }, [], { splitOnPaste: true }),
  one("a long text is no wider than the view", async (o, r) => {
    await r.move(700, 450);
    await o.paste({ text: `${LONG} ${LONG} ${LONG}` }, { isPlain: true });
  }),
  one("a long text near the corner is moved into view", async (o, r) => {
    await r.move(1350, 880);
    await o.paste({ text: `${LONG} ${LONG} ${LONG}` }, { isPlain: true });
    await r.move(20, 20);
    await o.paste({ text: `${LONG} ${LONG} ${LONG}` });
  }),
  one("tabs and line ends of other systems", async (o, r) => {
    await r.move(300, 300);
    await o.paste({ text: "one\ttwo\r\nthree\rfour\n\t\tfive" });
  }),
  one("with the styles of the next text", async (o, r) => {
    await r.move(300, 300);
    await o.paste({ text: "styled" });
  }, [], { currentItemStrokeColor: "#e03131", currentItemFontSize: 28, currentItemFontFamily: 6, currentItemOpacity: 50, currentItemStrokeWidthKey: "bold", currentItemBackgroundColor: "#ffc9c9" } as Partial<AppState>),
  one("in view mode nothing is pasted", o => o.paste({ text: "hello" }), [], { viewModeEnabled: true }),
  one("html with only text", async (o, r) => {
    await r.move(300, 300);
    await o.paste({ html: "<p>one <b>two</b></p><p>three</p>" });
    await o.paste({ html: "<p>rich</p>", text: "plain" });
    await o.paste({ html: "<p>rich</p>", text: "plain" }, { isPlain: true });
  }),
];

const container = {
  type: "ellipse", id: "container-id", x: 554.984375, y: 196.0234375, width: 166, height: 187.01953125, roundness: { type: 2 },
  boundElements: [{ type: "text", id: "text-id" }],
};
const label = {
  type: "text", id: "text-id", x: 560.51171875, y: 202.033203125, width: 154, height: 175, fontSize: 20, fontFamily: 1,
  text: "Excalidraw is a\nvirtual \nopensource \nwhiteboard for \nsketching \nhand-drawn like\ndiagrams", baseline: 168,
  textAlign: "center", verticalAlign: "middle", containerId: "container-id",
  originalText: "Excalidraw is a virtual opensource whiteboard for sketching hand-drawn like diagrams",
};
const raw = (...elements: object[]) => JSON.stringify({ type: "excalidraw/clipboard", elements });

const elements: Case[] = [
  one("elements, plain and not", async (o, r) => {
    await r.move(400, 300);
    const text = await json(scene(box("a", 10, 20), box("b", 100, 200, { type: "ellipse", angle: 0.4 })));
    await o.paste({ text });
    await o.paste({ text }, { isPlain: true });
  }),
  ...["ellipse", "diamond", "rectangle"].flatMap(type => [true, false].map(isPlain => one(`a label that no longer fits: ${type}${isPlain ? ", plain" : ""}`, async (o, r) => {
    await r.move(400, 300);
    await o.paste({ text: raw({ ...container, type }, label) }, { isPlain });
  }))),
  one("into a frame, above its highest child", async (o, r) => {
    await r.move(50, 50);
    await o.paste({ text: await json(scene(box("x", 0, 0))) });
  }, [box("child", 10, 10, { width: 20, height: 20, frameId: "f" }), frame("f", 0, 0, 100, 100)]),
  one("a frame before its child", async (o, r) => {
    await r.move(200, 200);
    await o.paste({ text: await json(scene(frame("f", 0, 0, 100, 100), box("child", 10, 10, { frameId: "f" }))) });
  }),
  one("out of the frame it was in", async (o, r) => {
    await r.move(150, 150);
    await o.paste({ text: await json(scene(box("x", 10, 10, { frameId: "f" }))) });
  }, [frame("f", 0, 0, 100, 100)]),
  one("one inside the frame, one not", async (o, r) => {
    await r.move(90, 90);
    await o.paste({ text: await json(scene(box("x", 0, 0), box("y", 100, 100))) });
  }, [frame("f", 0, 0, 100, 100)]),
  one("a group stays together in the frame", async (o, r) => {
    await r.move(90, 90);
    await o.paste({ text: await json(scene(box("x", 0, 0, { groupIds: ["g1"] }), box("y", 100, 100, { groupIds: ["g1"] }))) });
  }, [frame("f", 0, 0, 100, 100)]),
  one("another frame with its child", async (o, r) => {
    await r.move(90, 90);
    await o.paste({ text: await json(scene(box("x", 0, 0, { groupIds: ["g1"] }), box("y", 55, 55, { frameId: "f2" }), frame("f2", 0, 0, 75, 75))) });
  }, [frame("f", 0, 0, 100, 100)]),
  one("bound arrows keep hold of what is pasted with them", async (o, r) => {
    await r.move(500, 400);
    const arrow = { type: "arrow", id: "arrow", x: 60, y: 25, width: 140, height: 0, points: [[0, 0], [140, 0]], startBinding: { elementId: "a", fixedPoint: [1, 0.5], mode: "orbit" }, endBinding: { elementId: "b", fixedPoint: [0, 0.5], mode: "orbit" } };
    const [a, b] = scene(box("a", 0, 0, { boundElements: [{ type: "arrow", id: "arrow" }] }), box("b", 210, 0, { boundElements: [{ type: "arrow", id: "arrow" }] }));
    await o.paste({ text: raw(a!, b!, arrow) });
    await o.paste({ text: raw(a!, arrow) });
    await o.paste({ text: raw(arrow) });
  }),
  one("locked and invisible ones", async (o, r) => {
    await r.move(500, 400);
    await o.paste({ text: await json(scene(box("a", 0, 0, { locked: true }), box("b", 90, 0, { width: 0, height: 0 }), box("c", 200, 0))) });
  }),
  one("on the grid", async (o, r) => {
    await r.move(517, 411);
    await o.paste({ text: await json(scene(box("a", 3, 4), box("b", 90, 71))) });
  }, [], { gridModeEnabled: true }),
  one("scrolled and zoomed", async (o, r) => {
    await r.move(517, 411);
    await o.paste({ text: await json(scene(box("a", 3, 4), box("b", 90, 71))) });
  }, [], { scrollX: -300, scrollY: 77, zoom: { value: 0.5 } } as Partial<AppState>),
  one("while another tool is chosen", async (o, r) => {
    await r.tool("rectangle");
    await r.move(500, 400);
    await o.paste({ text: await json(scene(box("a", 0, 0))) });
  }),
  one("while a group is being edited", async (o, r) => {
    await r.doubleClick(125, 101);
    await r.move(500, 400);
    await o.paste({ text: await json(scene(box("x", 0, 0), box("y", 80, 0, { groupIds: ["g"] }))) });
  }, [box("a", 100, 100, { groupIds: ["g"] }), box("b", 200, 100, { groupIds: ["g"] })], { selectedElementIds: { a: true, b: true }, selectedGroupIds: { g: true } } as Partial<AppState>),
  one("skeletons made by a program", async (o, r) => {
    await r.move(500, 400);
    await o.paste({ text: JSON.stringify({ type: "excalidraw-api/clipboard", elements: [{ type: "rectangle", id: "r", x: 0, y: 0, label: { text: "made" } }, { type: "arrow", x: 200, y: 0, start: { id: "r" }, end: { type: "ellipse" } }] }) });
  }),
  one("a whole drawing as text", async (o, r) => {
    await r.move(500, 400);
    await o.paste({ text: JSON.stringify({ type: "excalidraw", version: 2, elements: scene(box("a", 0, 0)), appState: { viewBackgroundColor: "#ff0000" } }) });
  }),
  one("almost elements", async (o, r) => {
    await r.move(500, 400);
    await o.paste({ text: '{"type":"excalidraw/clipboard"}' });
    await o.paste({ text: '{"type":"excalidraw/clipboard","elements":[' });
    await o.paste({ text: '{"type":"excalidraw/clipboard","elements":[]}' });
  }),
  one("from other programs, properties we do not know", async (o, r) => {
    await r.move(500, 400);
    await o.paste({ text: raw({ ...box("a", 0, 0), customData: { deep: [1, { a: null }] }, theirs: "kept" }) });
  }),
];

const copying: Case[] = [
  one("copies what is selected, with labels and children of frames", async (o, r) => {
    await o.copy();
    await r.click(125, 101);
    const text = await o.copy();
    await r.move(600, 500);
    await o.paste({ text });
    await r.click(301, 350);
    const framed = await o.copy();
    await r.move(700, 200);
    await o.paste({ text: framed });
    await r.press("z", { mods: "ctrl" });
  }, [box("a", 100, 100), box("child", 320, 320, { frameId: "f" }), frame("f", 300, 300, 200, 100), { type: "ellipse", id: "loose", x: 900, y: 700, width: 60, height: 60 } as Part]),
  one("copies while the clipboard is closed", o => o.action("copy", { clipboardFails: true }), [box("a", 100, 100)], { selectedElementIds: { a: true } }),
  one("copies by the menu", o => o.action("copy"), [box("a", 100, 100)], { selectedElementIds: { a: true } }),
  one("copies pictures of all or of the selection", async (o, r) => {
    await o.action("copyAsPng");
    await o.action("copyAsSvg");
    await r.click(125, 101);
    await o.action("copyAsPng");
    await o.action("copyAsSvg");
    await o.action("copyAsPng", { clipboardFails: true });
  }, [box("a", 100, 100), box("b", 300, 100)]),
  one("copies dark pictures", async o => {
    await o.action("copyAsPng");
    await o.action("copyAsSvg");
  }, [box("a", 100, 100)], { exportWithDarkMode: true }),
  one("copies text", async (o, r) => {
    await r.click(110, 110);
    await o.action("copyText");
    await r.press("a", { mods: "ctrl" });
    await o.action("copyText");
  }, [{ type: "text", id: "t", x: 100, y: 100, text: "first" } as Part, { type: "text", id: "u", x: 100, y: 200, text: "second\nline" } as Part, box("a", 400, 100)], { selectedElementIds: { u: true } }),
];

const routing: Case[] = [
  one("the code of an embed with its script", async (o, r) => {
    await r.move(500, 400);
    await o.paste({ text: `<blockquote class="instagram-media" data-instgrm-permalink="https://www.instagram.com/p/BsOGulcndj-/?utm_source=ig_embed&amp;utm_campaign=loading" data-instgrm-version="14"><div style="padding:16px;"> <a href="https://www.instagram.com/p/BsOGulcndj-/?utm_source=ig_embed&amp;utm_campaign=loading" target="_blank">View this post on Instagram</a></div></blockquote>\n<script async src="//www.instagram.com/embed.js"></script>` });
  }),
  one("addresses that can be shown, and those that can't", async (o, r) => {
    await r.move(200, 400);
    await o.paste({ text: "https://www.youtube.com/watch?v=gkGMXY0wekg\nhttps://vimeo.com/123456789" });
    await o.paste({ text: "https://example.com/page" });
    await o.paste({ text: "https://www.youtube.com/watch?v=gkGMXY0wekg\nnot an address" });
    await o.paste({ text: "https://www.youtube.com/watch?v=gkGMXY0wekg" }, { isPlain: true });
    await o.paste({ text: "https://youtube.com/shorts/abcdefghijk" });
    await o.paste({ text: "https://www.figma.com/file/abc/name" });
    await o.paste({ text: "https://twitter.com/excalidraw/status/1234567890" });
    await o.paste({ text: "https://gist.github.com/dwelle/0123456789abcdef0123456789abcdef" });
  }),
  one("an embed into a frame", async (o, r) => {
    await r.move(500, 400);
    await o.paste({ text: "https://vimeo.com/123456789" });
  }, [frame("f", 100, 100, 900, 700)]),
  one("a spreadsheet opens the charts", async o => {
    await o.paste({ text: "time\tvalue\n1\t10\n2\t20\n3\t30" });
  }),
  one("a spreadsheet pasted plain is text", o => o.paste({ text: "time\tvalue\n1\t10\n2\t20\n3\t30" }, { isPlain: true })),
  one("a page with pictures and text", async (o, r) => {
    await r.move(500, 400);
    const html = '<p>hello</p><img src="https://example.com/a.png" /><p>world</p><img src="https://example.com/b.png" />';
    await o.paste({ html }, { answers: { web: { "https://example.com/a.png": pngFile(120, 80, 10), "https://example.com/b.png": pngFile(60, 90, 20) } } });
    await o.paste({ html }, { answers: { web: { "https://example.com/a.png": pngFile(120, 80, 30) } } });
    await o.paste({ html }, { isPlain: true });
    await o.paste({ html: "<p>hello</p><p>world</p>" });
  }),
  one("a page whose picture is no picture", async (o, r) => {
    await r.move(500, 400);
    await o.paste({ html: '<p>hello</p><img src="https://example.com/a.txt" />' }, { answers: { web: { "https://example.com/a.txt": textFile("a.txt", "text/plain", "hello") } } });
  }),
  one("the source of an svg", async (o, r) => {
    await r.move(500, 400);
    const text = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="120" height="60" fill="red"/></svg>';
    await o.paste({ text });
    await o.paste({ text }, { isPlain: true });
    await o.paste({ text: "<svg>broken</svg" });
  }),
  one("a file and a text are the file", async (o, r) => {
    await r.move(500, 400);
    await o.paste({ text: "picture.png", files: [pngFile(200, 100)] });
  }),
  one("a file that is no picture", async (o, r) => {
    await r.move(500, 400);
    await o.paste({ files: [textFile("notes.txt", "text/plain", "hello")] });
  }),
];

const PASTED = ["one", "two\nlines", "a\n\nb\nc", LONG, "https://vimeo.com/123456789", "x\ty\n1\t2"];

type Hand = { o: Outside; held: string };
const known = new WeakMap<Recorder, Hand>();
const handOf = (r: Recorder): Hand => {
  const hand = known.get(r) ?? { o: outside(r), held: "" };
  known.set(r, hand);
  return hand;
};

/** The keys below would go to the text being edited. */
const leaveText = async (r: Recorder) => { if (r.typing) await r.press("Escape"); };

const paste: Move = async (r, rng) => {
  await leaveText(r);
  const { o, held } = handOf(r);
  await r.move(...somewhere(r, rng));
  if (held) await o.paste({ text: held }, { isPlain: rng.chance(0.2) });
};
const copy: Move = async r => {
  await leaveText(r);
  const hand = handOf(r);
  const copied = await hand.o.copy();
  if (copied) hand.held = copied;
};
const text: Move = async (r, rng) => {
  await leaveText(r);
  const { o } = handOf(r);
  await r.move(...somewhere(r, rng));
  await o.paste({ text: rng.pick(PASTED) }, { isPlain: rng.chance(0.3) });
  if (r.h.state.openDialog) await r.setState({ openDialog: null });
  if (r.h.state.toast?.action && rng.chance(0.5)) await o.toastButton();
};
const cut: Move = async r => {
  const hand = handOf(r);
  const copied = await hand.o.copy("x");
  if (copied) hand.held = copied;
};
/** Copies and pastes among other things a hand does. */
const hands = [copy, copy, paste, paste, paste, text, moves.click, moves.click, moves.box, moves.drag, moves.undo, moves.redo, moves.escape];

const random = (name: string, seeds: number, options: Parameters<typeof randomScene>[1], does = hands): Case[] =>
  randomCases(name, seeds, 12, rng => ({ elements: randomScene(rng, options) }), does).map(inWorld);

export const cases: Case[] = [
  ...texts, ...elements, ...copying, ...routing,
  ...random("paste, any", 40, { labels: true, texts: true }),
  ...random("paste, groups", 40, { groups: true, rotated: true, labels: true }),
  ...random("paste, frames", 40, { frames: true, groups: true, labels: true, notes: true }),
  ...random("paste, locked", 20, { locked: true, fractions: true }),
  ...random("cut", 40, { frames: true, groups: true, labels: true, notes: true }, [cut, cut, ...hands]),
];
