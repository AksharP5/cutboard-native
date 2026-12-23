import { resolve } from "node:path";
import { FONT_FAMILY } from "@excalidraw/common";
import { rng, writeFixture } from "./fixture";
import { bundledFont, inBrowser } from "./typeface-browser";

const random = rng(4242);
const pieces = {
  latin: "The quick brown fox jumps over the lazy dog. Kerning AVATAR To Wave, office well-known state-of-the-art (parenthesised) [link] {x}, e.g. 1.5 and/or 10:45; \"quoted\" don't stop! really? http://example.com/a/very/long/path?query=1&b=2 supercalifragilisticexpialidocious A B C a - b -- c".split(" "),
  accents: ["é", "Zu\u0308rich", "Vie\u0302\u0323t", "ñandú", "naïve", "ß", "c\u030c", "Ångström"],
  cyrillic: "Съешь же ещё этих мягких французских булок да выпей чаю".split(" "),
  cjk: ["漢字かな交じり文", "你好，世界！", "「引用」です。", "カタカナ・ひらがな", "（括弧）", "한국어 문장입니다", "全角ＡＢＣ１２３", "￥1000", "第一回〜第二回", "〔注〕", "、", "か\u3099き", "abc中文def", "中(文)字", "－ー", "\u3000", "〝引用〟"],
  emoji: ["😀", "😀😃😄", "👨‍👩‍👧‍👦", "👩🏽‍🦰", "👍🏽", "🇺🇸🇨🇦", "❤️", "☂", "1️⃣", "🏴󠁧󠁢󠁥󠁮󠁧󠁿", "🏳️‍🌈", "©", "™️", "a😀b", "✌🏿", "🇺"],
  space: ["\t", "  ", "     ", "\u00a0", "\u2003", "\u200b", "\ufeff", "\n", "\n\n", " \n ", "\r\n", "\u2028"],
  punctuation: ["...", "…", "—", "–", "->", "=>", "<b>", "a>b<c", "](", ")(", ".<", "!?", "/", "//", "-", "- item", "$5", "€", "％"],
};
type Kind = keyof typeof pieces;
const compose = (kinds: Kind[], count: number, joiner: string) =>
  Array.from({ length: count }, () => random.pick(pieces[random.pick(kinds)]!)).join(joiner);
const mixes: Kind[][] = [
  ["latin"], ["latin", "accents"], ["latin", "punctuation"], ["cyrillic"], ["cjk"], ["cjk", "latin"], ["emoji"], ["emoji", "latin", "cjk"],
  ["latin", "space"], Object.keys(pieces) as Kind[],
];
const families = Object.values(FONT_FAMILY);
// Boxes for characters no font has differ from a browser's (see typeface-widths), so only Excalifont wraps CJK here.
const needsFallback = (kinds: Kind[]) => kinds.some(kind => kind === "cjk" || kind === "emoji" || kind === "space" || kind === "punctuation");
const wraps = Array.from({ length: 1200 }, (_, i) => {
  const kinds = mixes[i % mixes.length]!;
  const size = random.pick([16, 20, 28, 36, 13.37]);
  return {
    family: needsFallback(kinds) ? 5 : random.pick(families), size, text: compose(kinds, random.int(1, 14), random.pick([" ", " ", ""])),
    max: random.pick([0, 1, size, size * 3, random.range(size, size * 25), random.range(size * 3, size * 12), random.range(size * 3, size * 12)]),
  };
});
wraps.push(
  ...[-1, Infinity, NaN].map(max => ({ family: 5, size: 20, text: "one two\nthree four", max })),
  { family: 5, size: 20, text: "", max: 100 }, { family: 5, size: 20, text: "\n", max: 0 }, { family: 5, size: 20, text: "   ", max: 5 },
  { family: 5, size: 20, text: compose(["latin"], 120, " "), max: 300 },
);
const tokens = Array.from({ length: 700 }, () =>
  compose(random.pick(mixes), random.int(1, 6), random.pick([" ", "", "", "-"])).replaceAll(/[\r\n]/g, ""));
const oddities = [..."<([{>)]}.,:;!?…/-｀＇＾〃〰〆＃＆＊＋－ー／＼＝｜￤〒￢￣（［｛〈《｟｢「『【〖〔〘〚＜〝）］｝〉》｠｣」』】〗〕〙〛＞。．，、〟‥？！：；・〜〞￥￦￡￠＄漢かカ한a1 \u00a0\u3000%#*", "😀", "❤️", "1️⃣", "\u0301", "\u200d", "\ufe0f", "🇺🇸", "ㄅ", "々", "〇", "ｱ", "ﾞ", "ﬀ", "ᄀ", "𠀀"];
for (const a of oddities) tokens.push(oddities.map(b => a + b).join(" x "));
const measured = Array.from({ length: 200 }, () => ({
  family: random.pick(families), size: random.pick([16, 20, 28, 13.37]), lineHeight: random.pick([1.25, 1.2, 1.15, 1.35]),
  text: random.pick(["", "\n", "a\n\nb", "\ta\tb", "x\r\ny\rz", " \n "]) + compose(["latin"], random.int(0, 5), random.pick([" ", "\n", "\t"])),
}));

const bundle = await Bun.build({
  entrypoints: [resolve(import.meta.dir, "typeface-wrap-page.ts")], tsconfig: resolve(import.meta.dir, "tsconfig.json"), target: "browser", format: "iife",
  define: { "import.meta.env": "({})", "process.env.NODE_ENV": '"production"' },
});
if (!bundle.success) throw new AggregateError(bundle.logs, "Bundling the upstream wrapping failed");
type Line = { text: string; start: number; end: number };
const result = await inBrowser<object, { wraps: Line[][]; tokens: string[][]; measured: { width: number; height: number }[]; min: number[]; max: number[]; approx: number[] }>({
  wraps: wraps.map(({ family, size, text, max }) => ({ font: bundledFont(family, size), text, max: Number.isFinite(max) ? max : String(max) })),
  tokens, measured: measured.map(({ family, size, text, lineHeight }) => ({ font: bundledFont(family, size), text, lineHeight })),
}, `${await bundle.outputs[0]!.text()}; return await globalThis.runWrap(input, load);`);

const byte = (text: string, offset: number) => Buffer.byteLength(text.slice(0, offset));
writeFixture("typeface", "wraps", wraps.map((c, i) => ({
  ...c, max: Number.isFinite(c.max) ? c.max : String(c.max), lines: result.wraps[i]!.map(line => line.text),
  ranges: c.text === c.text.normalize("NFC") ? result.wraps[i]!.flatMap(line => [byte(c.text, line.start), byte(c.text, line.end)]) : null,
})));
writeFixture("typeface", "tokens", tokens.map((text, i) => ({ text, tokens: result.tokens[i] })));
writeFixture("typeface", "measured", measured.map((c, i) => ({
  ...c, ...result.measured[i], minElement: result.min[i], approx: result.approx[i], maxChar: result.max[i],
})));
