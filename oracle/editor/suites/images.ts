/** Pictures: the image tool, dropping and pasting. `tests/image.test.tsx` of upstream and the branches it leaves out. */
import { box, frame, inWorld, one, outside, pngFile, textFile } from "../outside";
import { randomCases, randomScene, somewhere } from "../random";
import { drop } from "./files";

import type { TestFile } from "../browser";
import type { Move } from "../random";
import type { Case } from "../recorder";
import type { AppState } from "../../../types";

const svg = (body: string, name = "picture.svg") => textFile(name, "image/svg+xml", body);
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="120" height="60" fill="red"/></svg>';
const broken: TestFile = { name: "broken.png", type: "image/png", data: "iVBORw0KGgoAAAAN" };

const PICTURES = [pngFile(60, 40, 1), pngFile(300, 200, 2), pngFile(200, 900, 3), pngFile(1600, 700, 4), svg(SVG)];

const insert: Move = async (r, rng) => {
  const files = Array.from({ length: rng.pick([1, 1, 2, 3, 5]) }, () => rng.pick(PICTURES));
  const [x, y] = somewhere(r, rng);
  const o = outside(r);
  await r.move(x, y);
  if (rng.chance(0.4)) await o.paste({ files });
  else if (rng.chance(0.7)) await o.drop(x, y, { files, mods: rng.pick(["", "shift"]) });
  else await o.tool("image", { files });
};

export const cases: Case[] = [
  one("two pictures by the tool", o => o.tool("image", { files: [pngFile(318, 335, 1), pngFile(56, 77, 2)] })),
  one("the tool, but no file", async (o, r) => {
    await r.tool("rectangle");
    await o.tool("image", {});
  }),
  one("two pictures pasted", async (o, r) => {
    await r.move(500, 400);
    await o.paste({ files: [pngFile(318, 335, 1), pngFile(56, 77, 2)] });
    await r.press("z", { mods: "ctrl" });
    await r.press("z", { mods: "ctrl shift" });
  }),
  one("one, two, five and seven dropped", async o => {
    for (const count of [1, 2, 5, 7]) await o.drop(300, 300, { files: Array.from({ length: count }, (_, i) => pngFile(100 + i * 30, 80 + i * 11, count * 10 + i)) });
  }),
  one("one that is too tall and one that is too large", o => o.drop(700, 450, { files: [pngFile(300, 1400, 1), pngFile(3000, 1000, 2)] })),
  one("the same picture twice, and again", async o => {
    await o.drop(700, 450, { files: [pngFile(300, 200, 1), pngFile(300, 200, 1)] });
    await o.drop(300, 250, { files: [pngFile(300, 200, 1)] });
  }),
  one("vector pictures", async o => {
    await o.drop(700, 450, { files: [svg(SVG)] });
    await o.drop(300, 250, { files: [svg('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 30"><circle r="9"/></svg>')] });
    await o.drop(300, 650, { files: [svg("no picture at all"), svg('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10">')] });
  }),
  one("pictures that can't be read", async o => {
    await o.drop(700, 450, { files: [broken] });
    await o.drop(300, 250, { files: [broken, pngFile(90, 60, 1)] });
  }),
  one("a picture and a text", o => o.drop(700, 450, { files: [pngFile(90, 60, 1), textFile("notes.txt", "text/plain", "hello")] })),
  one("a picture that says it is something else", async o => {
    await o.drop(700, 450, { files: [{ ...pngFile(90, 60, 1), type: "image/jpeg", name: "x.jpg" }] });
    await o.drop(200, 450, { files: [{ ...pngFile(90, 60, 2), type: "", name: "x.png" }] });
  }),
  one("a picture that is too heavy", o => o.drop(700, 450, { files: [{ ...pngFile(90, 60, 1), padding: 4 * 1024 * 1024 }] })),
  one("zoomed, scrolled, on a grid", o => o.drop(613, 457, { files: [pngFile(900, 600, 1), pngFile(80, 1200, 2)] }), [],
    { zoom: { value: 0.5 }, scrollX: 210, scrollY: -90, gridModeEnabled: true } as Partial<AppState>),
  one("zoomed in", o => o.drop(613, 457, { files: [pngFile(900, 600, 1), pngFile(80, 1200, 2)] }), [], { zoom: { value: 3 } } as Partial<AppState>),
  one("into a frame", async o => {
    await o.drop(400, 300, { files: [pngFile(90, 60, 1)] });
    await o.drop(400, 300, { files: [pngFile(90, 60, 1), pngFile(500, 400, 2)] });
  }, [frame("f", 200, 150, 500, 400), box("a", 300, 300)]),
  one("in view mode", o => o.drop(400, 300, { files: [pngFile(90, 60, 1)] }), [], { viewModeEnabled: true }),
  ...randomCases("pictures", 40, 6, rng => ({ elements: randomScene(rng, { frames: rng.chance(0.5) }), state: { gridModeEnabled: rng.chance(0.2) } }), [
    insert, insert, insert, async (r, rng) => r.click(...somewhere(r, rng)), async r => r.press("z", { mods: "ctrl" }), async r => r.press("z", { mods: "ctrl shift" }),
    // Groups that are selected and left again are one more undo step upstream, which changes nothing.
    drop(false), async (r, rng) => r.setState({ zoom: { value: rng.pick([0.3, 0.7, 1, 1.8]) } } as Partial<AppState>),
  ]).map(inWorld),
];
