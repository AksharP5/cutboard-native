// How upstream's command palette and library search compare what is typed with names.
// Run: bun --tsconfig-override=oracle/tsconfig.json oracle/chrome-search.ts
import fuzzy from "fuzzy";
import { deburr } from "@excalidraw/excalidraw/deburr";
import { rng, writeFixture } from "./fixture";

const { next, int, pick } = rng(11);
const labels = (await Promise.all(["en", "fr-FR", "pl-PL", "de-DE", "vi-VN", "ru-RU", "ar-SA", "zh-CN"].map(async (code) => {
  const { labels } = await Bun.file(new URL(`../upstream/excalidraw/packages/excalidraw/locales/${code}.json`, import.meta.url)).json() as { labels: Record<string, unknown> };
  return Object.values(labels).filter((label) => typeof label === "string");
}))).flat();
const letters = Array.from({ length: 0x180 - 0xa0 }, (_, i) => String.fromCharCode(0xa0 + i)).join("");
const plain = [letters, "e\u0301 a\u20d0b\ufe20c", "\u{1f600} Café 中文", ...Array.from({ length: 120 }, () => pick(labels))];

const parts = (text: string) => {
  const from = int(0, text.length - 1);
  const run = text.slice(from, from + int(1, 6));
  return next() < 0.5 ? run : [...text].filter(() => next() < 0.3).join("");
};
const texts = [...Array.from({ length: 300 }, () => pick(labels)), "\u{1f600} smile \u{1f600}\u{1f600}", "Zoom zoom ZOOM"];
const exact = pick(labels);
const matches = [...texts, exact].map((label) => {
  const text = deburr(label.toLocaleLowerCase());
  const pattern = deburr((label === exact ? label : next() < 0.15 ? pick(labels).slice(0, 3) : parts(label)).toLocaleLowerCase().replace(/[<>_| -]/g, ""));
  return { pattern, text, score: String(fuzzy.match(pattern, text)?.score ?? "none") };
});
writeFixture("chrome", "search", { plain: plain.map((text) => [text, deburr(text)]), matches });
