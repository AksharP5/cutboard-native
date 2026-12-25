import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { FONT_FAMILY } from "@excalidraw/common";
import { rng, writeFixture } from "./fixture";
import { browserWidths, bundledFont } from "./typeface-browser";

const random = rng(20261224);
const root = resolve(import.meta.dir, "..");
type Group = { font: string; cases: [string, unknown][] };
const groups: Group[] = JSON.parse(readFileSync(join(root, "app/typeface/fixtures/shaping.json"), "utf8"));
// One font for each script, so there is no choice to make.
const fonts = groups.filter(group => !/Naskh|Nastaliq|Serif|-bare/.test(group.font));
// Browsers differ in the box they draw for a code point that isn't a character.
const wordsOf = (group: Group) => group.cases.map(c => c[0]).filter(word => !/\p{Cn}/u.test(word));
const latin = ["Hello", "AVA", "12", "(ok)", "x"];

const lines = fonts.flatMap(group => Array.from({ length: 24 }, () => {
  const words = Array.from({ length: random.int(1, 5) }, () => random.pick(random.next() < 0.8 ? wordsOf(group) : latin));
  return { family: random.pick([FONT_FAMILY.Excalifont, FONT_FAMILY.Nunito, FONT_FAMILY.Cascadia, FONT_FAMILY.Helvetica]), size: random.pick([16, 20, 28, 36]), text: words.join(" ") };
}));
const sans = resolve(root, "upstream/excalidraw/scripts/woff2/assets/LiberationSans-Regular-2048.ttf");
const widths = await browserWidths(lines.map(line => ({ font: bundledFont(line.family, line.size), text: line.text })),
  [sans, ...fonts.map(group => join(root, group.font))]);

// The bundled fonts have emoji without color, which a browser would find before the system's.
const emoji = Array.from({ length: 60 }, () => {
  const words = Array.from({ length: random.int(1, 5) }, () => random.pick(["😀", "👍🏽", "🇺🇸", "❤️", "👍", "😀😀", "x😀", "1", "ok", "(👍)"]));
  return { family: random.pick([FONT_FAMILY.Excalifont, FONT_FAMILY.Nunito, FONT_FAMILY.Helvetica]), size: random.pick([16, 20, 28, 36, 109, 200]), text: words.join(" ") };
});
const emojiWidths = await browserWidths(emoji.map(line => ({ font: bundledFont(line.family, line.size).replace(/, "Sans Full".*/, ""), text: line.text })),
  [join(root, "app/typeface/fixtures/color/NotoColorEmoji.ttf"), ...fonts.map(group => join(root, group.font))]);
writeFixture("typeface", "system_widths", [...lines, ...emoji].map((line, i) => ({ ...line, width: Number([...widths, ...emojiWidths][i]!.toFixed(6)) })));
