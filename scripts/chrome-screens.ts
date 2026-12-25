// Writes app/chrome/fixtures/screens.json: where upstream's own interface puts its controls and words in every state
// that `app/chrome/screens_tests.blood` plays through.
// Run: bun scripts/chrome-screens.ts <folder of captures>, each a JSON list of the visible elements of one state.
import { readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

type Element = { depth: number; tag: string; cls?: string; role?: string; name?: string; text?: string; box: [number, number, number, number] };

/** States whose dialogs and panels have tests of their own. */
const elsewhere = /^(chart-paste|command-palette.*|export-image.*|help|library-.*|load-overwrite|mermaid|reset-confirm|search|toast|eyedropper)$/;
/** Text of the drawing, and what is only there for screen readers. */
const outside = /visually-hidden|excalidraw-textEditorContainer|excalidraw-wysiwyg|SVGLayer|frame-name/;

const folder = resolve(process.argv[2] ?? "");
const result: [string, number, number, [string, ...number[]][]][] = [];
for (const file of readdirSync(folder).filter((f) => f.endsWith(".json")).sort()) {
  const state = file.slice(0, -5);
  if (elsewhere.test(state)) continue;
  const elements: Element[] = await Bun.file(join(folder, file)).json();
  const [, , width, height] = elements[0]!.box;
  const list: [string, ...number[]][] = [];
  let skipped = Infinity;
  for (const { depth, tag, cls, name, text, box } of elements) {
    if (depth > skipped) continue;
    skipped = Infinity;
    if (cls && outside.test(cls)) {
      skipped = depth;
      continue;
    }
    const isControl = /^(button|a|input|textarea|select|label|li)$/.test(tag) && !!(name ?? text) && !/control-label/.test(cls ?? "");
    const label = isControl ? (name ?? text) : text;
    if (label && tag !== "h1" && tag !== "option") list.push([label, ...box]);
    // What is written inside a control is a part of it.
    if (isControl) skipped = depth;
  }
  result.push([state, width, height, list]);
}
writeFileSync(
  resolve(import.meta.dir, "../app/chrome/fixtures/screens.json"),
  `[\n${result.map(([state, w, h, list]) => `[${JSON.stringify(state)}, ${w}, ${h}, [\n${list.map((e) => JSON.stringify(e)).join(",\n")}\n]]`).join(",\n")}\n]\n`,
);
console.log(`${result.length} states, ${result.reduce((n, r) => n + r[3].length, 0)} controls and words`);
