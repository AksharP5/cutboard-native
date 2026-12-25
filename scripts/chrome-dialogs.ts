// Writes app/chrome/fixtures/dialog_screens.json: where upstream puts the controls and words of its dialogs, sidebar
// and overlays, for app/chrome/dialog_screens_tests.blood.
// Run: bun scripts/chrome-dialogs.ts <folder of captures>, as written by the capture tool: one JSON list of the
// visible elements for each state.
import { existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

type Box = [number, number, number, number];
type Element = { depth: number; tag: string; cls?: string; role?: string; name?: string; text?: string; box: Box };
type Entry = ["text" | "control" | "box", string, ...Box];

/** The part of each capture that is compared. */
const states: Record<string, string> = {
  ...Object.fromEntries([
    "help", "help-narrow", "help-phone",
    "command-palette", "command-palette-search", "palette-phone", "palette-narrow", "palette-none", "palette-recent", "palette-selection",
    "export-image", "export-image-empty", "export-image-svg", "export-image-dark", "export-image-phone", "export-image-narrow",
    "save-to", "save-to-phone", "load-confirm", "load-confirm-phone", "reset-confirm", "reset-confirm-phone", "error-dialog",
    "library-dialog-save", "library-reset", "library-remove",
    "mermaid-flow", "mermaid-error", "mermaid-empty", "mermaid-phone",
    "chart-paste", "chart-paste-two", "chart-paste-phone",
  ].map((state) => [state, "Modal__content"])),
  ...Object.fromEntries([
    "search-empty", "search-none", "search-results",
    "library-empty", "library-items", "library-menu", "library-selected", "library-search", "library-docked", "library-phone", "library-pending",
  ].map((state) => [state, "sidebar"])),
  "element-link": "ElementLinkDialog",
  "element-link-picked": "ElementLinkDialog",
  toast: "Toast",
  "toast-action": "Toast",
  "drop-scene": "file-drop-overlay",
  "drop-keep": "file-drop-overlay",
  "drop-unknown": "file-drop-overlay",
  "drop-library": "file-drop-overlay",
};

/** Parts that are clicked without saying so. */
const clickable = /(^| )(layer-ui__result-item|library-unit)( |$)/;

const isControl = ({ tag, role }: Element) =>
  /^(button|a|input|textarea|select)$/.test(tag) || /^(button|checkbox|radio|tab|switch|textbox|menuitem)$/.test(role ?? "");

const folder = resolve(process.argv[2] ?? "");
const result: Record<string, Entry[]> = {};
for (const [state, root] of Object.entries(states)) {
  const path = join(folder, `${state}.json`);
  if (!existsSync(path)) continue;
  const elements: Element[] = await Bun.file(path).json();
  const first = elements.findIndex(({ cls }) => cls?.split(" ").includes(root));
  if (first < 0) throw new Error(`${state} has no .${root}`);
  const top = elements[first]!.depth;
  let end = first + 1;
  while (end < elements.length && elements[end]!.depth > top) end++;
  const entries: Entry[] = [["box", "", ...elements[first]!.box]];
  let control: { depth: number } | undefined;
  for (const e of elements.slice(first + 1, end)) {
    if (e.cls?.includes("visually-hidden")) continue;
    if (control && e.depth <= control.depth) control = undefined;
    if (control) continue;
    if (clickable.test(e.cls ?? "")) entries.push(["control", "", ...e.box]);
    else if (isControl(e)) {
      control = e;
      entries.push(["control", (e.name ?? e.text ?? "").trim(), ...e.box]);
    } else if (e.text?.trim()) entries.push(["text", e.text.trim(), ...e.box]);
  }
  result[state] = entries;
}
const out = resolve(import.meta.dir, "../app/chrome/fixtures/dialog_screens.json");
writeFileSync(out, `{\n${Object.entries(result).map(([state, list]) => `${JSON.stringify(state)}: [\n${list.map((e) => JSON.stringify(e)).join(",\n")}\n]`).join(",\n")}\n}\n`);
console.log(Object.entries(result).map(([state, list]) => `${state}: ${list.length}`).join("\n"));
