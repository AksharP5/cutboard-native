/** Opening, saving, exporting and dropping drawings. `tests/fileDrop.test.tsx` and `tests/export.test.tsx` of upstream. */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { box, frame, inWorld, one, outside, pngFile, scene, textFile } from "../outside";
import { randomCases, randomScene, rngOf, somewhere } from "../random";

import type { AppState } from "../../../types";
import type { TestFile } from "../browser";
import type { Part } from "../outside";
import type { Move } from "../random";
import type { Case } from "../recorder";

const fixture = (name: string, type: string): TestFile => ({
  name, type, data: readFileSync(join(import.meta.dirname, "../../fixtures", name)).toString("base64"),
});
const drawing = (elements: readonly object[], appState: object = {}, more: object = {}, path?: string) =>
  textFile("scene.excalidraw", "application/json", JSON.stringify({ type: "excalidraw", version: 2, source: "x", elements, appState, ...more }), path);

const ELLIPSE = scene({ type: "ellipse", id: "existing", x: 0, y: 0, width: 100, height: 100 } as Part);
const PICTURE = pngFile(40, 30, 7);
const file = { id: "p1", mimeType: "image/png", dataURL: `data:image/png;base64,${PICTURE.data}`, created: 1 };
const image = { ...scene(box("i", 0, 0, { width: 40, height: 30 }))[0]!, type: "image", fileId: "p1", status: "saved", scale: [1, 1], crop: null };

/** Drops one drawing or another. */
export const drop = (hasGroups: boolean): Move => async (r, rng) => {
  const elements = randomScene(rngOf(rng.int(1, 1e6)), { count: rng.int(1, 4), frames: rng.chance(0.3), groups: rng.chance(0.3) && hasGroups });
  const [x, y] = somewhere(r, rng);
  await outside(r).drop(x, y, { files: [drawing(elements, rng.chance(0.3) ? { viewBackgroundColor: "#ffc9c9" } : {})], mods: rng.pick(["", "shift"]) });
};

const opening: Case[] = [
  one("an empty canvas is opened over without asking", o => o.action("loadScene", { files: [drawing(ELLIPSE, { viewBackgroundColor: "#ff0000", gridModeEnabled: true, name: "Mine" }, {}, "/home/scene.excalidraw")] })),
  one("a drawing is asked about first", async (o, r) => {
    await o.action("loadScene", { confirm: false, files: [drawing(ELLIPSE)] });
    await o.action("loadScene", { confirm: true });
    await o.action("loadScene", { confirm: true, files: [drawing(ELLIPSE, { viewBackgroundColor: "#ff0000" })] });
    await r.press("z", { mods: "ctrl" });
    await r.press("z", { mods: "ctrl shift" });
  }, [box("a", 100, 100)]),
  one("the shortcut", (o, r) => r.press("o", { mods: "ctrl" }).then(() => o.action("loadScene", {}))),
  one("files that are no drawings leave this one alone", async o => {
    for (const files of [
      [textFile("x.excalidraw", "application/json", "{ not json")], [textFile("x.excalidraw", "application/json", "[]")],
      [textFile("x.excalidraw", "", "")], [textFile("x.json", "application/json", '{"type":"other"}')],
      [pngFile(20, 20)], [textFile("x.svg", "image/svg+xml", "<svg/>")], [textFile("x.txt", "text/plain", "hello")],
    ]) await o.action("loadScene", { confirm: true, files });
  }, [box("a", 100, 100)]),
  one("drawings inside of pictures", async o => {
    for (const [name, type] of [["smiley_embedded_v2.png", "image/png"], ["smiley_embedded_v2.svg", "image/svg+xml"], ["test_embedded_v1.png", "image/png"], ["test_embedded_v1.svg", "image/svg+xml"]] as const) {
      await o.action("loadScene", { confirm: true, files: [fixture(name, type)] });
    }
  }),
  one("a drawing with pictures, and what it was saved with", async o => {
    await o.action("loadScene", { files: [drawing([image], {}, { files: { p1: file } }, "/home/pictures.excalidraw")] });
    await o.action("saveToActiveFile");
  }),
  one("old and damaged elements are repaired", o => o.action("loadScene", { files: [drawing([
    { type: "rectangle", id: "old", x: 1, y: 2, width: 3, height: 4, strokeSharpness: "round", boundElementIds: ["gone"] },
    { type: "arrow", id: "arrow", x: 0, y: 0, points: [[0, 0], [50, 50]], startBinding: { elementId: "gone", focus: 0.1, gap: 4 } },
    { type: "text", id: "text", x: 9, y: 9, text: "hi", containerId: "gone" }, { type: "unknown", id: "u" }, { type: "ellipse", id: "tiny", width: 0, height: 0 },
  ])] })),
  one("what we do not know is kept and saved again", async o => {
    const [element] = scene(box("a", 0, 0));
    await o.action("loadScene", { files: [drawing([{ ...element, customData: { mine: [1, null] }, theirs: { deep: true } }], { theirs: 1 }, { theirs: 2 }, "/home/x.excalidraw")] });
    await o.action("saveToActiveFile");
  }),
  one("in view mode nothing is opened", o => o.action("loadScene", { confirm: true, files: [drawing(ELLIPSE)] }), [box("a", 100, 100)], { viewModeEnabled: true }),
];

const saving: Case[] = [
  one("saves to a place that is asked for once", async (o, r) => {
    await o.action("saveFileToDisk", { path: "/home/one.excalidraw" });
    await r.tool("rectangle");
    await r.drag([[400, 400], [500, 500]]);
    await o.action("saveToActiveFile");
    await r.wait(1600);
    await o.action("saveFileToDisk", { path: "/home/two.excalidraw" });
    await o.action("saveToActiveFile");
    await r.wait(3100);
  }, [box("a", 100, 100)]),
  one("cancelled, or not possible", async o => {
    await o.action("saveFileToDisk");
    await o.action("saveFileToDisk", { path: "/home/one.excalidraw" });
    await o.action("saveToActiveFile", { saveFails: "The disk is full" });
  }, [box("a", 100, 100)]),
  one("deleted ones and pictures of nobody", async (o, r) => {
    await o.drop(300, 300, { files: [pngFile(50, 40, 1)] });
    await r.press("z", { mods: "ctrl" });
    await o.action("saveFileToDisk", { path: "/home/one.excalidraw" });
  }, [box("a", 100, 100), box("b", 200, 100, { isDeleted: true })]),
  one("exports pictures", async (o, r) => {
    await o.exportImage({ kind: "png" }, { path: "/home/a.png" });
    await o.exportImage({ kind: "svg" }, { path: "/home/a.svg" });
    await o.exportImage({ kind: "png", toClipboard: true });
    await o.exportImage({ kind: "svg", toClipboard: true });
    await o.exportImage({ kind: "png" });
    await o.exportImage({ kind: "png", toClipboard: true }, { clipboardFails: true });
    await o.exportImage({ kind: "svg" }, { path: "/home/b.svg", saveFails: "The disk is full" });
    await r.click(101, 125);
    await o.exportImage({ kind: "png", selectedOnly: true }, { path: "/home/c.png" });
    await r.click(301, 301);
    await o.exportImage({ kind: "png", selectedOnly: true }, { path: "/home/d.png" });
    await r.press("a", { mods: "ctrl" });
    await o.exportImage({ kind: "svg", selectedOnly: true }, { path: "/home/e.svg" });
  }, [box("a", 100, 100), box("child", 320, 320, { frameId: "f" }), box("over", 280, 350), frame("f", 300, 300, 200, 100)]),
  one("exports nothing of an empty canvas", async o => {
    await o.exportImage({ kind: "png" }, { path: "/home/a.png" });
    await o.exportImage({ kind: "svg", toClipboard: true });
  }),
  one("pictures with the drawing in them become the file", async o => {
    await o.exportImage({ kind: "svg" }, { path: "/home/a.excalidraw.svg" });
    await o.action("saveToActiveFile");
    await o.exportImage({ kind: "png" }, { path: "/home/a.excalidraw.png" });
    await o.action("saveToActiveFile");
  }, [box("a", 100, 100)], { exportEmbedScene: true }),
];

const dropping: Case[] = [
  one("a drawing replaces this one, and can be undone", async (o, r) => {
    await o.drop(200, 200, { files: [drawing(ELLIPSE, { viewBackgroundColor: "#ff0000" })] });
    await r.press("z", { mods: "ctrl" });
    await r.press("z", { mods: "ctrl shift" });
    await r.wait(8100);
  }, [{ type: "rectangle", id: "existing", x: 0, y: 0, width: 100, height: 100 } as Part], { viewBackgroundColor: "#ffffff" }),
  one("with shift it is added", async (o, r) => {
    await o.drop(200, 200, { files: [drawing(ELLIPSE, { viewBackgroundColor: "#ff0000" })], mods: "shift" });
    await r.press("z", { mods: "ctrl" });
    await r.press("z", { mods: "ctrl shift" });
  }, [{ type: "rectangle", id: "existing", x: 0, y: 0, width: 100, height: 100 } as Part], { viewBackgroundColor: "#ffffff" }),
  ...["", "shift"].map(mods => one(`drawings inside of pictures${mods && ", added"}`, async (o, r) => {
    await o.drop(300, 300, { files: [fixture("smiley_embedded_v2.png", "image/png")], mods });
    await r.press("z", { mods: "ctrl" });
    await o.drop(300, 300, { files: [fixture("smiley_embedded_v2.svg", "image/svg+xml")], mods });
  }, [box("a", 100, 100)])),
  one("two pictures with drawings are pictures", o => o.drop(300, 300, { files: [fixture("smiley_embedded_v2.png", "image/png"), pngFile(50, 40, 1)] }), [box("a", 100, 100)]),
  one("not a drawing", async o => {
    await o.drop(300, 300, { files: [textFile("x.excalidraw", "application/json", "{ not json")] });
    await o.drop(300, 300, { files: [textFile("notes.txt", "text/plain", "hello")] });
  }, [box("a", 100, 100)]),
  one("a drawing with places in the order that are taken", async (o, r) => {
    await r.click(101, 125);
    await o.drop(300, 300, { files: [drawing(scene(box("a", 0, 0), box("b", 80, 0), box("c", 160, 0)))] });
    await r.press("z", { mods: "ctrl" });
    await r.press("z", { mods: "ctrl shift" });
  }, [box("a", 100, 100), box("x", 200, 100), box("c", 300, 100), box("y", 400, 100)]),
  one("a drawing with pictures", async o => {
    await o.drop(300, 300, { files: [drawing([image], {}, { files: { p1: file } })] });
    await o.drop(300, 300, { files: [drawing([{ ...image, id: "j" }], {}, { files: { p1: file } })], mods: "shift" });
  }),
  one("in view mode nothing happens", async o => {
    await o.drop(300, 300, { files: [drawing(ELLIPSE)] });
    await o.drop(300, 300, { files: [pngFile(50, 40)] });
  }, [box("a", 100, 100)], { viewModeEnabled: true }),
  one("addresses and texts", async o => {
    await o.drop(300, 300, { text: "https://www.youtube.com/watch?v=gkGMXY0wekg" });
    await o.drop(700, 300, { text: "https://example.com" });
    await o.drop(300, 600, { text: "just a text" });
  }),
];

export const cases: Case[] = [
  ...opening, ...saving, ...dropping,
  ...randomCases("drawings", 60, 6, rng => ({ elements: randomScene(rng, { frames: rng.chance(0.3), groups: rng.chance(0.3) }) }), [
    drop(true), drop(true), drop(true), async (r, rng) => r.click(...somewhere(r, rng)), async r => r.press("z", { mods: "ctrl" }), async r => r.press("z", { mods: "ctrl shift" }),
    async r => outside(r).action("saveFileToDisk", { path: "/home/random.excalidraw" }),
    async (r, rng) => outside(r).action("loadScene", { confirm: true, files: [drawing(randomScene(rngOf(rng.int(1, 1e6)), { count: 3 }))] }),
  ]).map(inWorld),
];
