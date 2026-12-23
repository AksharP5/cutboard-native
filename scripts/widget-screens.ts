// Writes app/widget/fixtures/screens.json: where upstream's own interface puts its controls and words, for the
// tests that describe the same interface with this toolkit.
// Run: bun scripts/widget-screens.ts <folder of captures>, each a JSON list of the visible elements of one state.
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

type Element = { depth: number; tag: string; cls?: string; role?: string; name?: string; text?: string; box: [number, number, number, number] };

/** Which part of which capture each scene is. */
const scenes = {
  toolbar: ["tool-rectangle", "Island App-toolbar"],
  properties: ["sel-diamond", "Island App-menu__left"],
  "main menu": ["main-menu", "dropdown-menu main-menu"],
  submenu: ["preferences", "dropdown-menu dropdown-submenu"],
  "context menu": ["context-rect", "context-menu"],
  confirm: ["reset-confirm", "Modal__content"],
  stats: ["stats", "exc-stats"],
  toast: ["toast", "Toast"],
  colors: ["background-picker", "properties-content"],
  fonts: ["font-picker", "FontPicker__search"],
  palette: ["command-palette", "Modal__content"],
  help: ["help", "Modal__content"],
  export: ["export-image", "Modal__content"],
  search: ["search", "Island sidebar"],
} as const;

const folder = resolve(process.argv[2] ?? "");
const result: Record<string, [string, ...number[]][]> = {};
for (const [scene, [state, root]] of Object.entries(scenes)) {
  const elements: Element[] = await Bun.file(join(folder, `${state}.json`)).json();
  const first = elements.findIndex(({ cls }) => cls?.includes(root));
  if (first < 0) throw new Error(`${state} has no .${root}`);
  const top = elements[first]!.depth;
  let end = first + 1;
  while (end < elements.length && elements[end]!.depth > top) end++;
  result[scene] = elements.slice(first, end).flatMap(({ tag, name, text, box, cls }, i): [string, ...number[]][] => {
    if (i === 0) return [["", ...box]];
    if (cls?.includes("visually-hidden")) return [];
    const isControl = /^(button|a|label|input|textarea)$/.test(tag);
    if (text) return [[text, ...box]];
    return isControl && name ? [[name, ...box]] : [];
  });
}
const out = resolve(import.meta.dir, "../app/widget/fixtures");
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "screens.json"), `{\n${Object.entries(result).map(([scene, list]) => `${JSON.stringify(scene)}: [\n${list.map((e) => JSON.stringify(e)).join(",\n")}\n]`).join(",\n")}\n}\n`);
console.log(Object.entries(result).map(([scene, list]) => `${scene}: ${list.length}`).join("\n"));
