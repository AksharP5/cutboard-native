/**
 * Pasted Mermaid definitions and tables. The definitions are those that `app/mermaid` is tested with: here the real
 * converter measures with the fonts of the elements, and the real editor inserts what it made.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { vi } from "vitest";
import { getLineWidth } from "@excalidraw/element";
import { parseMermaidToExcalidraw } from "@excalidraw/mermaid-to-excalidraw";

import { isMaybeMermaidDefinition, MERMAID_TO_EXCALIDRAW_CONFIG } from "../../../mermaid";
import { box, frame, one } from "../outside";

import type { FontString } from "@excalidraw/element/types";
import type { AppState } from "../../../types";
import type { Case } from "../recorder";

/** As `DiagramWidths` of `app/editor/paste_diagram.blood`. */
const measured = (font: string) => {
  const [, size, family] = /([\d.e+-]+)px (.*)$/.exec(font)!;
  return `${size}px ${family === "monospace" ? "Cascadia" : family!.startsWith("Excalifont") ? "Excalifont" : "Helvetica"}` as FontString;
};
const { getContext } = HTMLCanvasElement.prototype;
HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: unknown[]) {
  const context = getContext.apply(this, args as [string]);
  if (!context || !("measureText" in context)) return context;
  context.measureText = text => ({ width: getLineWidth(text, measured(context.font)) }) as TextMetrics;
  return context;
} as typeof getContext;
Object.assign(globalThis, { OffscreenCanvas: class { getContext() { return document.createElement("canvas").getContext("2d"); } } });

const FLOWCHART = "flowchart TD\n  A[Start] --> B{Is it?}\n  B -->|Yes| C[OK]\n  B -->|No| D[Not OK]\n  C --> E((End))";
const PIE = 'pie title Pets\n  "Dogs" : 386\n  "Cats" : 85';

/** Loads what the converter needs for the text first, which takes longer than a step waits. */
const mermaid = (name: string, text: string, isPlain = false, elements: Parameters<typeof one>[2] = [], state: Partial<AppState> = {}) =>
  one(name, async (o, r) => {
    await parseMermaidToExcalidraw(text, MERMAID_TO_EXCALIDRAW_CONFIG).catch(() => {});
    await r.move(500, 350);
    await o.paste({ text }, { isPlain });
    await r.press("z", { mods: "ctrl" });
    await r.press("z", { mods: "ctrl shift" });
  }, elements, state);

const corpus = join(import.meta.dirname, "../corpus");
const definitions = readdirSync(corpus).sort().flatMap(file => {
  const all = JSON.parse(readFileSync(join(corpus, file), "utf8")) as string[];
  const short = all.filter(text => text.length < 500 && isMaybeMermaidDefinition(text));
  return short.length ? [0.05, 0.3, 0.55].map(part => mermaid(`${file.replace(".json", "")} ${part}`, short[Math.floor(short.length * part)]!)) : [];
});

/** Each table has a title: where the axes end, which would be what is furthest up, is random. */
const chart = (name: string, text: string, ...kinds: ("bar" | "line" | "radar" | "text")[]) => one(name, async (o, r) => {
  const random = vi.spyOn(Math, "random").mockReturnValue(0.3);
  await r.move(600, 400);
  for (const kind of kinds) {
    await o.paste({ text });
    await o.chart(kind);
  }
  await r.press("z", { mods: "ctrl" });
  random.mockRestore();
});

export const cases: Case[] = [
  mermaid("a flowchart", FLOWCHART),
  mermaid("a flowchart, pasted plain", FLOWCHART, true),
  mermaid("a flowchart into a frame, on a grid", FLOWCHART, false, [frame("f", 200, 100, 700, 700), box("a", 300, 300)], { gridModeEnabled: true }),
  mermaid("a flowchart, zoomed and scrolled", FLOWCHART, false, [], { zoom: { value: 0.6 }, scrollX: 120, scrollY: -40 } as Partial<AppState>),
  mermaid("a picture of a diagram", PIE),
  mermaid("a definition with a mistake is text", "flowchart TD\n  A[Start --> B"),
  mermaid("words that begin like a definition", "graph paper is nice"),
  mermaid("settings before it", `%%{init: {"theme": "dark"}}%%\n${FLOWCHART}`),
  ...definitions,
  chart("one column of numbers", "time\tvalue\n1\t10\n2\t20\n3\t30", "bar", "line", "text"),
  chart("several series", "Player\tSpeed\tPower\tSkill\nAnn\t10\t20\t30\nBob\t15\t5\t25\nCay\t8\t18\t12", "bar", "line", "radar", "text"),
  chart("commas, money and quotes", '"Item, name";"Price"\n"A ""good"" one";$1.50\nB;$20\nC;$3.25', "bar", "line"),
];
