// What upstream's `t` gives for every key in every language, as hashes, and a few filled in ones.
import { languages, setLanguage, t } from "@excalidraw/excalidraw/i18n";
import english from "@excalidraw/excalidraw/locales/en.json";
import { writeFixture } from "./fixture";

type Tree = { [key: string]: string | Tree };
const paths = (tree: Tree, path = ""): string[] =>
  Object.entries(tree).flatMap(([key, value]) => typeof value === "string" ? [path + key] : paths(value, `${path}${key}.`));
const hash = (text: string) => new TextEncoder().encode(text).reduce((h, byte) => Math.imul(h ^ byte, 0x01000193) >>> 0, 0x811c9dc5);

globalThis.document ??= { documentElement: {} } as Document;
const keys = paths(english);
const word = t as (key: string, values?: Record<string, string | number>) => string;
const fills: [string, Record<string, string>][] = [
  ["hints.canvasPanning", { shortcut_1: "Space", shortcut_2: "{{shortcut_1}}" }],
  ["alerts.removeItemsFromsLibrary", { count: "3" }],
  ["imageExportDialog.stopPng.message", { fileName: "Zeichnung äöü.png" }],
  ["toast.copyToClipboardAsPng", { exportSelection: "x", exportColorScheme: "y", unused: "z" }],
  ["labels.undo", { shortcut: "a" }],
];
const cases = [];
for (const language of languages.filter(({ code }) => !code.startsWith("__test__"))) {
  await setLanguage(language);
  cases.push({
    code: language.code, label: language.label, rtl: !!language.rtl,
    words: keys.map(key => hash(word(key))),
    fills: fills.filter(([key]) => keys.includes(key)).map(([key, values]) => ({ key, values: Object.entries(values), text: word(key, values) })),
  });
}
writeFixture("chrome", "words", { keys, cases });
