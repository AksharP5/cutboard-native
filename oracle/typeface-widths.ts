import { FONT_FAMILY } from "@excalidraw/common";
import { rng, writeFixture } from "./fixture";
import { browserWidths, bundledFont } from "./typeface-browser";

const random = rng(20261223);
const families = Object.values(FONT_FAMILY);
const ranges = [
  [0x20, 0x24f], [0x250, 0x36f], [0x370, 0x58f], [0x1e00, 0x1fff], [0x2000, 0x209f], [0x20a0, 0x214f], [0x2150, 0x23ff],
  [0x2500, 0x25ff], [0x2600, 0x27bf], [0x2c60, 0x2c7f], [0x3000, 0x30ff], [0xa720, 0xa7ff], [0xfb00, 0xfb06], [0xff00, 0xffef],
] as const;
const sampled = Array.from({ length: 400 }, () => random.int(0x3400, 0x9fff));

const chars = families.flatMap(family => [...ranges.map(([from, to]) => Array.from({ length: to - from + 1 }, (_, i) => from + i)), sampled]
  .map(codes => ({ family, codes })));
const singles = await browserWidths(chars.flatMap(({ family, codes }) =>
  codes.map(code => ({ font: bundledFont(family, 100), text: String.fromCodePoint(code) }))));
let at = 0;
writeFixture("typeface", "char_widths", chars.map(({ family, codes }) => {
  const widths = singles.slice(at, at += codes.length).map(width => Math.round(width * 1000));
  // Runs of equal widths are [count, width].
  const packed: (number | [number, number])[] = [];
  for (const width of widths) {
    const last = packed.at(-1);
    if (Array.isArray(last) && last[1] === width) last[0]++;
    else if (last === width) packed[packed.length - 1] = [2, width];
    else packed.push(width);
  }
  return { family, ...(codes === sampled ? { codes } : { from: codes[0] }), widths: packed };
}));

const words = "To AVATAR Wave Yellow. LTd P, fi ffi fl office Tyoe rn VAVA kerning (WA) [Yo] \"Ta\" 'We' 10:45 11/7 3.14 1st 2nd x² r's f) f( Te".split(" ");
const pools = {
  latin: words,
  accents: ["é", "e\u0301", "Å", "A\u030a", "ñandú", "Zu\u0308rich", "Việt", "Vie\u0302\u0323t", "o\u0308\u0304", "ď", "ł", "ßtraße", "ŷ", "q\u0303", "i\u0307\u0301", "Ǻ", "x\u0336", "a\u0308\u0301b"],
  code: ["=>", "->", "!==", "===", "<=>", "www", "0xFF", "//", "/* a */", "|>", "<!--", ">>=", "::", "...", "&&", "++", "a_b", "#{", "[|", "~~>", "fn()", "||=", "<-<", "-->", "==>", "0O1lI", "x=1", "***", "\\n"],
  cyrillic: ["Привет", "мир", "Ґанок", "Її", "Щука", "ГА", "АУ", "Ўзбек", "й", "и\u0306", "№5", "ТУ."],
  greek: ["Ελληνικά", "Ώμος", "ΑΥΤΟ", "ά", "α\u0301", "Ω", "μ", "Τρ"],
  cjk: ["汉字", "漢字かな", "カタカナ", "한국어", "「日本」", "。、", "が", "か\u3099", "全角ＡＢＣ", "ｱｲｳ", "你好，世界！", "中文abc中文", "ー〜", "第一回"],
  emoji: ["😀", "👨‍👩‍👧‍👦", "👍🏽", "🇺🇸", "❤️", "☂", "1️⃣", "🏳️‍🌈", "★", "✓", "→", "🧑‍💻x", "©", "™"],
  symbols: ["∑", "∞", "≠", "√2", "±", "½", "1⁄2", "€10", "£5", "¥", "•", "–", "—", "“q”", "…", "\u00a0", "\u2009", "\u2003", "\u200b", "a\u00adb", "↔", "°C", "\u2011", "x\u200dy", "f\u200ci"],
};
type Pool = keyof typeof pools;
// Which box a browser draws for a character that no font has depends on its neighbours in the word, so words with
// characters only some families have stay apart.
const joiners = (kinds: Pool[]) => kinds.some(kind => kind === "cjk" || kind === "emoji" || kind === "symbols") ? [" ", "  "] : [" ", " ", " ", "", "  "];
const text = (kinds: Pool[], length: number) =>
  Array.from({ length }, () => random.pick(pools[random.pick(kinds)]!)).join(random.pick(joiners(kinds)));
const lines = families.flatMap(family => {
  const mixes: [Pool[], number][] = [
    [["latin"], 60], [["latin", "accents"], 40], [["code"], family === 3 || family === 8 ? 60 : 15], [["latin", "code", "symbols"], 25],
    [["cyrillic", "latin"], 20], [["greek", "latin"], 12], [["cjk"], 15], [["cjk", "latin", "symbols"], 15], [["emoji", "latin"], 15],
    [Object.keys(pools) as Pool[], 25],
  ];
  return mixes.flatMap(([kinds, count]) => Array.from({ length: count }, () => ({
    family, size: random.pick([16, 20, 28, 36, 12, 100, 13.37, 200 / 7]), text: text(kinds, random.int(1, 9)),
  })));
});
// Sizes as resizing leaves them. A browser tells sizes apart by hundredths and mixes up neighbors, so these stay apart.
for (let i = 0; i < 200; i++) {
  const size = i < 180 ? 8 + i * 0.7 + random.range(0, 0.6) : random.range(10, 50) * (i - 170);
  lines.push({ family: random.pick(families), size, text: text(["latin", "accents"], random.int(2, 9)) });
}
const widths = await browserWidths(lines.map(line => ({ font: bundledFont(line.family, line.size), text: line.text })));
writeFixture("typeface", "line_widths", lines.map((line, i) => ({ ...line, width: Number(widths[i]!.toFixed(6)) })));
