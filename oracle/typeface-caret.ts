import { FONT_FAMILY } from "@excalidraw/common";
import { resolve } from "node:path";
import { rng, writeFixture } from "./fixture";
import { bundledFont, inBrowser } from "./typeface-browser";

const random = rng(159);
const hebrew = ["שלום", "עולם", "אבג", "שָׁלוֹם", "ב־3", "(אב)", "ת\"א", "צה״ל"];
const latin = ["office", "fi", "->", "=>", "AVA", "don't", "3.14", "10:45", "e\u0301a", "foo_bar", "x-y", "(a)", "a,b", "Vie\u0302\u0323t", "\"q\"", "...", "!?", "@me", "#1", "a/b", "1,000.5", "C++"];
const wide = ["汉字", "カタカナ", "が", "한국어", "👍🏽", "👨‍👩‍👧", "🇺🇸🇫🇷", "❤️", "★"];
const words = [...hebrew, ...latin];
const make = (pool: string[], count: number) => Array.from({ length: count }, () => random.pick(pool)).join(random.pick([" ", " ", "  ", ""]));

const lines = [
  "", " ", "a", "  two  spaces ", "hello world", "hello, world!", "foo\tbar", "a.b.c", "end.", "--", "- item one", "https://a.com/b?c=d&e",
  "אבג abc דהו", "abc אבג def", "אב 12 גד", "1. שלום", "(שלום) world", "abc אבג", "אבג abc",
  ...Array.from({ length: 60 }, () => make(latin, random.int(1, 6))),
  ...Array.from({ length: 60 }, () => make(words, random.int(2, 6))),
  ...Array.from({ length: 30 }, () => make([...wide, ...latin], random.int(1, 5))),
];
const cases = lines.flatMap(text => (/[\u0590-\u05ff]/.test(text) ? [FONT_FAMILY.Assistant] : [FONT_FAMILY.Excalifont, FONT_FAMILY.Cascadia, FONT_FAMILY.Helvetica].slice(0, random.int(1, 3)))
  .map(family => ({ text, family, size: random.pick([20, 28, 36]), rtl: /[\u0590-\u05ff]/.test(text) && random.next() < 0.5 })));

type Result = { rects: number[][]; selected: number[]; parts: number[][]; hits: number[][]; right: number[]; left: number[]; words: number[][] };
const round = (x: number) => Math.round(x * 1000) / 1000;
async function record(name: string, lines: string[], cases: { text: string; family: number; size: number; rtl: boolean }[], systemFonts?: string[]) {
const spans = lines.map(text => { const a = random.int(0, text.length); return [a, random.int(a, text.length)]; });
const results = await inBrowser<{ text: string; font: string; rtl: boolean; span: number[]; at: number[] }[], Result[]>(
  cases.map(c => ({ ...c, font: bundledFont(c.family, c.size), span: spans[lines.indexOf(c.text)]!, at: Array.from({ length: 6 }, () => random.range(-0.1, 1.1)) })), `
  const all = input.map(c => c.text).join("");
  for (const font of new Set(input.map(c => c.font))) await load(font, [...new Set(all)].join(""));
  await document.fonts.ready;
  const context = document.createElement("canvas").getContext("2d");
  const box = document.createElement("div"), area = document.createElement("textarea");
  box.style.whiteSpace = "pre"; document.body.append(box, area);
  const edges = rects => [...rects].map(r => [r.left, r.right]);
  return input.map(c => {
    context.font = c.font; context.direction = c.rtl ? "rtl" : "ltr"; context.textAlign = "left"; context.textRendering = "optimizeLegibility";
    const metrics = context.measureText(c.text), rects = [], words = [], right = [], left = [], range = document.createRange();
    for (let i = 0; i < c.text.length; i++) rects.push(edges(metrics.getSelectionRects(i, i + 1))[0] ?? []);
    const parts = c.span[0] < c.span[1] ? edges(metrics.getSelectionRects(...c.span)) : [];
    const hits = c.at.map(at => at * metrics.width).map(x => [x, metrics.getIndexFromOffset(x)]);
    box.textContent = c.text;
    for (let i = 0; i < c.text.length; i++) {
      range.setStart(box.firstChild, i); range.collapse(true); range.expand("word"); words.push([range.startOffset, range.endOffset]);
    }
    area.value = c.text; area.focus();
    for (let i = 0; i <= c.text.length; i++) {
      area.setSelectionRange(i, i); getSelection().modify("move", "forward", "word"); right.push(area.selectionStart);
      area.setSelectionRange(i, i); getSelection().modify("move", "backward", "word"); left.push(area.selectionStart);
    }
    return { rects, selected: c.span, parts, hits, right, left, words };
  });`, undefined, systemFonts);
writeFixture("typeface", name, cases.map((c, i) => ({ ...c, ...results[i]!,
  rects: results[i]!.rects.map(r => r.map(round)), parts: results[i]!.parts.map(r => r.map(round)), hits: results[i]!.hits.map(r => r.map(round)) })));
}
await record("carets", lines, cases);

// Directions mixed and overridden, with a font for Arabic that the bundled ones lack.
const arabic = ["سلام", "عَرَبِيّ", "لا", "ب", "١٢٣", "كتاب،", "(نص)"];
const signs = ["12", "3.5", "-", "/", "+4", "(", ")", "!", "$7", "10%", ":"];
const controls = ["\u202e", "\u202d", "\u202b", "\u202a", "\u202c", "\u2067", "\u2066", "\u2068", "\u2069", "\u200f", "\u200e"];
const mixed = [
  "\u202eoffice AVA fi\u202c end", "\u202eVie\u0302\u0323t (a)\u202c", "\u202dשלום AVA\u202c", "\u202dسلام لا\u202c", "abc سلام def", "سلام abc 12 كتاب",
  ...Array.from({ length: 160 }, () => Array.from({ length: random.int(2, 7) }, () => random.pick(random.pick([arabic, arabic, hebrew, latin, signs, controls]))).join(random.pick([" ", " ", ""]))),
].filter(text => /[^\p{Cf} ]/u.test(text));
await record("mixed", mixed, mixed.map(text => ({ text, family: /[\u0590-\u05ff]/.test(text) ? FONT_FAMILY.Assistant : FONT_FAMILY.Excalifont, size: random.pick([20, 28]), rtl: random.next() < 0.5 })), [
  resolve(import.meta.dir, "../upstream/excalidraw/scripts/woff2/assets/LiberationSans-Regular-2048.ttf"), resolve(import.meta.dir, "../app/typeface/fixtures/fonts/NotoSansArabic-Regular.ttf"),
]);
