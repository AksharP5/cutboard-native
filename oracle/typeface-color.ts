import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { writeFixture } from "./fixture";
import { inBrowser } from "./typeface-browser";

// Fonts by `typeface-color.py`, each glyph drawn on a canvas of its own.
const fonts = resolve(import.meta.dir, "../app/typeface/fixtures/color");
const paints: string[] = JSON.parse(readFileSync(join(fonts, "paints.json"), "utf8"));
const at = (names: string[]) => names.map((name, i) => ({ name, text: String.fromCodePoint(0xe000 + i) }));
const pages = [
  { file: "NotoColorEmoji", size: 109, room: 150, x: 8, y: 118, glyphs: ["😀", "👍", "👍🏽", "🇺🇸", "❤️"].map(text => ({ name: text, text })) },
  { file: "layers", size: 64, room: 72, x: 4, y: 58, glyphs: at(["one", "two", "three", "plain"]) },
  { file: "paints", size: 64, room: 72, x: 4, y: 58, glyphs: at(paints) },
  // FreeType doesn't follow a bitmap that says it is the same as another, so the second is left out.
  { file: "strikes", size: 64, room: 80, x: 4, y: 68, glyphs: at(["picture", "same", "photo", "plain"]).filter(glyph => glyph.name !== "same") },
  { file: "strikes", size: 32, room: 40, x: 4, y: 34, glyphs: at(["picture"]) },
];
const drawn = await inBrowser<typeof pages, string[][]>(pages, `
  const out = [];
  for (const page of input) {
    await load("20px " + page.file, "\\ue000😀");
    out.push(page.glyphs.map(glyph => {
      const canvas = Object.assign(document.createElement("canvas"), { width: page.room, height: page.room });
      const context = canvas.getContext("2d");
      context.font = page.size + "px " + page.file;
      context.fillStyle = "#c02040";
      context.fillText(glyph.text, page.x, page.y);
      return canvas.toDataURL("image/png").split(",")[1];
    }));
  }
  return out;
`, ["NotoColorEmoji", "layers", "paints", "strikes"].map(family => ({ family, uri: join(fonts, `${family}.ttf`), descriptors: {} })));
writeFixture("typeface", "color/drawn", pages.map(({ glyphs, ...page }, i) => ({ ...page, glyphs: glyphs.map((glyph, j) => ({ ...glyph, png: drawn[i]![j] })) })));
