import { rng, writeFixture } from "./fixture";
import { inBrowser } from "./typeface-browser";

// Where ctrl+arrows go from every place in a text area, as on Linux and as on Windows.
const random = rng(2026);
const pieces = [
  "\n", "\n", "\n", "\n\n", "\t", "\t", " ", " ", " ", "  ", "one", "two", "a", "3.14", "10", "foo_bar", "_", "don't", ".", ".", ",", "...", "!?", "(", ")", "\"", "-", "->", "=", "+", "$5", "@me",
  "/", ":", "é", "e\u0301", "\u0301", "\u00a0", "\u2009", "\u3000", "\u200b", "\u00ad", "½", "²", "№", "“q”", "–", "שלום", "אב", "мир", "👍", "👍🏽", "👩‍👩‍👧", "🇺🇸", "𝒜", "★", "。", "漢", "か", "한",
];
// Left out: neighbours that only a dictionary could part, and an accent on a flag, where Chromium's caret gets stuck.
const isSettled = (text: string) => !/[かカ漢]{2}|🇺🇸\u0301/u.test(text);
const texts = [
  "", "\n", "\n\n", "end.\nnext", "one\n\n\ttabbed", "  indented\n\ttabbed words here and there\n", "a.\n\nb", "x \n y", ".\n.", "one. \ntwo", "word ... more", "word ...\nmore",
  ...Array.from({ length: 1200 }, () => Array.from({ length: random.int(2, 9) }, () => random.pick(pieces)).join("")),
].filter(isSettled);
const moves = (kind: number) => inBrowser<string[], [number[], number[]][]>(texts, `
  const area = document.createElement("textarea");
  area.style.cssText = "width:4000px;height:2000px";
  document.body.append(area);
  return input.map(text => {
    area.value = text;
    area.focus();
    const go = (from, way) => { area.setSelectionRange(from, from); getSelection().modify("move", way, "word"); return area.selectionStart; };
    const every = way => Array.from({ length: text.length + 1 }, (_, i) => go(i, way));
    return [every("forward"), every("backward")];
  });
`, undefined, undefined, [`--blink-settings=editingBehaviorType=${kind}`]);
const linux = await moves(2), windows = await moves(1);
writeFixture("typeface", "word_moves", texts.map((text, i) => [text, linux[i]![0], windows[i]![0], linux[i]![1]]));
let same = 0;
for (let i = 0; i < texts.length; i++) if (JSON.stringify(linux[i]) === JSON.stringify(windows[i])) same++;
console.log(`${same} of ${texts.length} texts have the same moves on both`);

// A double click in a dictionary script, and the two word moves that span the same selection.
const paragraphs = [
  "你好世界", "中文分词测试", "明天去学校", "私は学生です", "東京都に行きます", "ここでコーヒーを飲む",
  "ภาษาไทยภาษาไทย", "ພາສາລາວ", "ភាសាខ្មែរខ្មែរ", "ကမ္ဘာမြေ", "Rock中文测试Hello", "𠮷野家日本語", "27ภาษาไทย", "123々",
];
const selections = await inBrowser<string[], string[][]>(paragraphs, `
  const box = document.createElement("div"), area = document.createElement("textarea");
  document.body.append(box, area);
  return input.map(text => {
    area.value = box.textContent = text;
    area.focus();
    const go = (at, way) => {
      area.setSelectionRange(at, at);
      getSelection().modify("move", way, "word");
      return area.selectionStart;
    };
    const words = [];
    for (let start = 0; start < text.length;) {
      const range = document.createRange();
      range.setStart(box.firstChild, start);
      range.collapse(true);
      range.expand("word");
      const end = range.endOffset;
      if (range.startOffset !== start || end <= start || go(start, "forward") !== end || go(end, "backward") !== start) {
        throw new Error("Different word boundaries in " + text + " at " + start);
      }
      words.push(range.toString());
      start = end;
    }
    return words;
  });
`);
writeFixture("cutboard", "dictionary", selections);
