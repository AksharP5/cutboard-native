import { FONT_FAMILY } from "@excalidraw/common";
import { rng, writeFixture } from "./fixture";
import { browserWidths, bundledFont, inBrowser } from "./typeface-browser";

const random = rng(500);
const words = "To AVATAR Wave Yellow. LTd P, fi office Tyoe VAVA (WA) \"Ta\" 10:45 3.14 Export image Library שלום עולם שָׁלוֹם Ż ñandú 漢字 ★ → x².".split(" ");
const { Assistant, Cascadia, Excalifont, Helvetica, Nunito } = FONT_FAMILY;
const lines = Array.from({ length: 240 }, (_, i) => ({
  family: i < 180 ? Assistant : random.pick([Cascadia, Excalifont, Helvetica, Nunito]), weight: random.pick([500, 600, 700]),
  size: random.pick([12, 13, 14, 16, 20, 24, 14.4]), text: Array.from({ length: random.int(1, 6) }, () => random.pick(words)).join(" "),
}));
const widths = await browserWidths(lines.map(line => ({ font: bundledFont(line.family, line.size, line.weight), text: line.text })));

const pictures = [Assistant, Cascadia, Excalifont, Helvetica].flatMap(family => [500, 600, 700].flatMap(weight =>
  [16, 48].map(size => ({ family, weight, size, text: "Rag&8 e漢", x: 4, y: size * 1.25, width: size * 6, height: size * 2 }))));
const drawn = await inBrowser<object[], string[]>(pictures.map(p => ({ ...p, font: bundledFont(p.family, p.size, p.weight) })), `
  const out = [];
  for (const p of input) {
    await load(p.font, p.text);
    const canvas = Object.assign(document.createElement("canvas"), { width: p.width, height: p.height });
    const context = canvas.getContext("2d");
    context.font = p.font;
    context.textRendering = "optimizeLegibility";
    context.fillText(p.text, p.x, p.y);
    out.push(canvas.toDataURL("image/png").split(",")[1]);
  }
  return out;
`);
writeFixture("typeface", "weights", {
  lines: lines.map((line, i) => ({ ...line, width: Number(widths[i]!.toFixed(6)) })),
  pictures: pictures.map((picture, i) => ({ ...picture, png: drawn[i] })),
});
