/** The library: `tests/library.test.tsx` of upstream and the branches it leaves out. */
import { box, frame, one, pngFile, scene, textFile } from "../outside";
import { randomScene, rngOf } from "../random";

import type { Part } from "../outside";
import type { Case } from "../recorder";

const item = (id: string, ...parts: Part[]) => ({ id, status: "unpublished", created: 1, name: `item ${id}`, elements: scene(...parts) });
const library = (...items: object[]) => JSON.stringify({ type: "excalidrawlib", version: 2, source: "x", libraryItems: items });
const arrow = {
  type: "arrow", id: "arrow1", x: 100, y: 0, width: 100, height: 50, points: [[0, 0], [100, 50]], endBinding: { elementId: "rectangle1", fixedPoint: [0.5, 1], mode: "orbit" },
} as unknown as Part;
const bound = [
  { type: "rectangle", id: "rectangle1", x: 0, y: 0, width: 120, height: 90, boundElements: [{ type: "text", id: "text1" }, { type: "arrow", id: "arrow1" }] } as Part,
  { type: "text", id: "text1", x: 20, y: 20, text: "ola", containerId: "rectangle1" } as Part, arrow,
];
const four = library(
  item("i1", box("l1", 0, 0, { width: 100, height: 100 })), item("i2", box("l2", -100, -50, { width: 100, height: 80 })),
  item("i3", box("l3", -100, -50, { width: 40 })), item("i4", box("l4", 0, 0), box("l5", 40, 0, { width: 70, height: 100 })),
);

export const cases: Case[] = [
  one("adds the selection", async (o, r) => {
    await o.action("addToLibrary");
    await r.click(101, 125);
    await o.action("addToLibrary");
    await r.click(301, 301);
    await o.action("addToLibrary");
    await r.press("a", { mods: "ctrl" });
    await o.action("addToLibrary");
  }, [box("a", 100, 100), box("child", 320, 320, { frameId: "f" }), frame("f", 300, 300, 200, 100)]),
  one("some can't be added", async (o, r) => {
    await o.drop(300, 300, { files: [pngFile(80, 60)] });
    await o.action("addToLibrary");
    await o.paste({ text: "https://vimeo.com/123456789" });
    await o.action("addToLibrary");
    await r.press("a", { mods: "ctrl" });
    await o.action("addToLibrary");
  }),
  one("items get new ids and stay bound", async (o, r) => {
    await o.addLibrary(library(item("bound", ...bound)));
    await o.drop(400, 300, { libraryItems: ["bound"] });
    await o.drop(800, 300, { libraryItems: ["bound"] });
    await r.press("z", { mods: "ctrl" });
  }),
  one("several are laid out on a grid", async o => {
    await o.addLibrary(four);
    await o.drop(500, 400, { libraryItems: ["i1", "i2", "i3", "i4"] });
    await o.insertLibrary(["i2", "i4", "i1"]);
    await o.insertLibrary(["i3"]);
    await o.drop(500, 400, { libraryItems: ["nobody"] });
  }),
  one("into a frame", async o => {
    await o.addLibrary(four);
    await o.drop(500, 400, { libraryItems: ["i1"] });
    await o.insertLibrary(["i4"]);
  }, [frame("f", 300, 200, 800, 600)]),
  one("a library on the drag, with the same item twice", async o => {
    const [same] = [item("item1", box("elem1", 0, 0))];
    await o.drop(400, 300, { library: library(same!, same!) });
    await o.drop(400, 300, { library: JSON.stringify({ type: "nothing of the kind" }) });
    await o.drop(400, 300, { library: JSON.stringify({ type: "excalidrawlib", version: 1, library: [scene(box("old", 0, 0))] }) });
  }),
  one("files of libraries", async o => {
    await o.drop(400, 300, { files: [textFile("a.excalidrawlib", "application/vnd.excalidrawlib+json", four)] });
    await o.drop(400, 300, { files: [textFile("a.excalidrawlib", "", four)] });
    await o.drop(400, 300, { files: [textFile("b.excalidrawlib", "", library(item("n", box("n1", 0, 0, { type: "diamond" }))))] });
    await o.drop(400, 300, { files: [textFile("c.excalidrawlib", "", JSON.stringify({ type: "excalidrawlib", version: 1, library: [scene(box("old", 0, 0))] }))] });
    await o.drop(400, 300, { files: [textFile("d.excalidrawlib", "", "{")] });
  }),
  one("random items", async o => {
    const items = Array.from({ length: 11 }, (_, i) => ({ id: `r${i}`, status: "published", created: i, elements: randomScene(rngOf(900 + i), { count: 1 + (i % 4), groups: i % 2 === 0, frames: i % 5 === 0, rotated: true, labels: true }) }));
    await o.addLibrary(library(...items));
    for (let n = 1; n <= items.length; n += 2) await o.insertLibrary(items.slice(0, n).map(({ id }) => id));
    await o.drop(640, 380, { libraryItems: items.map(({ id }) => id) });
  }),
];
