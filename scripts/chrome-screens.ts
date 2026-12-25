// Writes app/chrome/fixtures/screens.json: where upstream's own interface puts its controls and words in every state
// that `app/chrome/screens_tests.blood` plays through.
// Run: bun scripts/chrome-screens.ts <folder of captures>, each a JSON list of the visible elements of one state.
import { readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

type Element = { depth: number; tag: string; cls?: string; role?: string; name?: string; text?: string; testid?: string; box: [number, number, number, number]; style: Record<string, string> };

/** States whose dialogs and panels have tests of their own. */
const elsewhere = /^(chart-paste|command-palette.*|export-image.*|help|library-.*|load-overwrite|mermaid|reset-confirm|search|toast|eyedropper)$/;
/** Text of the drawing, and what is only there for screen readers. */
const outside = /visually-hidden|drag-input-unit|excalidraw-textEditorContainer|excalidraw-wysiwyg|^SVGLayer|value-bubble|zero-label|encrypted-icon/;
/** Controls that upstream leaves without a name of their own. */
const nameless = ({ cls = "", testid }: Element, before: Element[]) =>
  before.at(-1)?.cls === "frame-name" ? "Frame tool"
  : cls === "excalidraw-hyperlinkContainer-input" ? "Type or paste your link here"
  : cls === "close" ? "Close"
  : /drag-input$/.test(cls) ? (before.findLast((e) => e.cls === "drag-input-label")?.text ?? ["A", "Sweep", "Start"][before.filter((e) => e.cls === "drag-input-label" && !e.text).length - 1])
  : (testid === "main-menu-trigger" ? "Menu" : cls.includes("disable-view-mode") ? "View mode" : undefined);
/** Upstream names these by the type of the tool, which is not translated. */
const names: Record<string, string> = { Lasso: "Lasso selection", Freedraw: "Draw", Autoshape: "Draw to shape" };
const inside = ([x, y, w, h]: Element["box"], [px, py, pw, ph]: Element["box"]) => x >= px - 1 && y >= py - 1 && x + w <= px + pw + 1 && y + h <= py + ph + 1;

/** The versions and the storage of the website are not in this app, and what is below them moves up. */
const leaveOutWebsite = (elements: Element[]) => {
  const panel = elements.find(({ cls }) => cls === "exc-stats");
  const from = elements.findIndex(({ text }) => text === "Version") - 1;
  const rows = elements[from];
  if (!panel || !rows) return;
  const [, top, , height] = rows.box;
  elements.splice(from, elements.slice(from).findIndex((e, i) => i > 0 && e.depth <= rows.depth));
  for (const { box } of elements) if (inside(box, panel.box) && box[1] >= top) box[1] -= height;
};

const folder = resolve(process.argv[2] ?? "");
const result: [string, number, number, [string, ...number[]][]][] = [];
for (const file of readdirSync(folder).filter((f) => f.endsWith(".json")).sort()) {
  const state = file.slice(0, -5);
  if (elsewhere.test(state)) continue;
  // Zen mode has these fading out.
  const isLeaving = (label: string) => state === "zen" && /^(Undo|Redo|Duplicate|Delete)$/.test(label);
  const known = (label: string) => names[label] ?? label;
  const elements: Element[] = await Bun.file(join(folder, file)).json();
  const [, , width, height] = elements[0]!.box;
  const list: [string, ...number[]][] = [];
  let skipped: Element | undefined;
  leaveOutWebsite(elements);
  for (const [i, { depth, tag, cls, role, name, text, box, style }] of elements.entries()) {
    // Parents without a box of their own are not in the capture, so depth alone does not tell.
    if (skipped && depth > skipped.depth && (inside(box, skipped.box) || outside.test(skipped.cls ?? "") || skipped.style.opacity === "0")) continue;
    skipped = undefined;
    const isFrameName = cls === "frame-name" && elements[i + 1]?.tag !== "input";
    // Layers over the whole window have nothing of their own, but the box of what comes after them is inside theirs.
    if (cls && outside.test(cls) && box[2] === width && box[3] === height) continue;
    if ((cls && outside.test(cls)) || isFrameName || style.opacity === "0") {
      skipped = elements[i];
      continue;
    }
    const mayBeControl = (/^(button|a|input|textarea|select|label|li)$/.test(tag) && !/control-label/.test(cls ?? "")) || /eye-dropper-trigger|RadioGroup__choice|UnlockPopup|^close$/.test(cls ?? "") || role === "menuitem";
    if (mayBeControl) {
      const end = elements.findIndex((e, j) => j > i && e.depth <= depth);
      const words = elements.slice(i + 1, end < 0 ? undefined : end).map((e) => e.text);
      const label = name ?? text ?? nameless(elements[i]!, elements.slice(0, i)) ?? words.find(Boolean);
      if (label) {
        if (!isLeaving(label)) list.push([known(label), ...box]);
        // What is written inside a control is a part of it.
        skipped = elements[i];
      }
      continue;
    }
    // The words around keys are one line with them, and the title of a color repeats the name of its button.
    const next = elements[i + 1];
    if (!text || tag === "h1" || tag === "option" || (tag === "span" && next?.tag === "kbd") || (tag === "h3" && /color-picker/.test(next?.cls ?? ""))) continue;
    // The titles of the panel's sections can be pressed all along their line.
    if (tag === "h3" && elements[i - 1]?.box[2] === 180) box.splice(0, 4, ...elements[i - 1]!.box);
    const [l, t, r, b] = /^(drag-input-label|drag-input-unit)$/.test(cls ?? "") ? [0, 0, 0, 0] : [style.paddingLeft, style.paddingTop, style.paddingRight, style.paddingBottom].map((v) => parseFloat(v ?? "0"));
    const label = cls?.includes("center__heading") ? "welcome heading" : text;
    list.push([label, box[0] + l!, box[1] + t!, box[2] - l! - r!, box[3] - t! - b!].map((v) => (typeof v === "number" ? Math.round(v * 100) / 100 : v)) as [string, ...number[]]);
  }
  result.push([state, width, height, list]);
}
writeFileSync(
  resolve(import.meta.dir, "../app/chrome/fixtures/screens.json"),
  `[\n${result.map(([state, w, h, list]) => `[${JSON.stringify(state)}, ${w}, ${h}, [\n${list.map((e) => JSON.stringify(e)).join(",\n")}\n]]`).join(",\n")}\n]\n`,
);
console.log(`${result.length} states, ${result.reduce((n, r) => n + r[3].length, 0)} controls and words`);
