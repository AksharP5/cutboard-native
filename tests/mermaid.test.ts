import { expect, test } from "bun:test";
import { loadImage } from "@napi-rs/canvas";
import { parseMermaidElements } from "../engine/mermaid";
import { exportDocument } from "../engine/files";

test("local Mermaid import creates editable bound shapes with fresh IDs and actual exports", async () => {
  const definition = "flowchart LR\nA[Agent] -->|edit| B{Native canvas}";
  const result = await parseMermaidElements(definition);
  expect(result.editable).toBe(true);
  // Recorded independently with Chromium using the pristine upstream font faces.
  expect(result.elements.find(element => element.type === "rectangle")?.width).toBeCloseTo(92.94, 2);
  expect(result.elements.find(element => element.type === "diamond")?.width).toBeCloseTo(210.14, 2);
  const ids = new Set(result.elements.map(element => element.id));
  const arrow = result.elements.find(element => element.type === "arrow");
  if (!arrow || arrow.type !== "arrow") throw new Error("Mermaid did not create an editable arrow");
  expect(ids.has(arrow.startBinding!.elementId)).toBe(true);
  expect(ids.has(arrow.endBinding!.elementId)).toBe(true);
  expect(result.elements.filter(element => element.type === "text").map(element => element.originalText).sort()).toEqual(["Agent", "Native canvas", "edit"]);
  const again = await parseMermaidElements(definition, { fontSize: 28 });
  expect(again.elements.every(element => !ids.has(element.id))).toBe(true);
  expect(again.elements.find(element => element.type === "text")!.fontSize).toBe(28);
  const exported = await exportDocument({ ...result, format: "png", appState: {} });
  expect((await loadImage(Buffer.from(exported.data, "base64"))).width).toBeGreaterThan(100);
}, 30_000);

test("Mermaid layout uses Excalifont metrics for wide and narrow labels", async () => {
  const result = await parseMermaidElements("flowchart LR\nA[WWWWWWWWWW] --> B[iiiiiiiiii]");
  const widths = result.elements.filter(element => element.type === "rectangle").map(element => element.width);
  expect(widths[0]).toBeCloseTo(193.2, 2);
  expect(widths[1]).toBeCloseTo(84.8, 2);
}, 30_000);

test("encoded Mermaid labels use the loaded Latin and CJK font coverage", async () => {
  const result = await parseMermaidElements('flowchart LR\nA["#87;#87;#87;#87;#87;"] --> B["#20013;#25991;"]');
  const shapes = result.elements.filter(element => element.type === "rectangle");
  expect(shapes[0]?.width).toBeCloseTo(114.6, 2);
  expect(shapes[1]?.width).toBeCloseTo(76, 2);
  expect(shapes[1]?.x).toBeCloseTo(194.6, 2);
  expect(result.elements.filter(element => element.type === "text").map(element => element.originalText)).toEqual(["WWWWW", "\u4e2d\u6587"]);
}, 30_000);

test("Mermaid image fallback is explicit and invalid source reports its real error", async () => {
  const result = await parseMermaidElements('pie title Work\n"Native" : 70\n"Agent" : 30');
  expect(result.editable).toBe(false);
  expect(result.elements.every(element => element.type === "image")).toBe(true);
  expect(Object.values(result.files)[0]!.mimeType).toBe("image/svg+xml");
  await expect(parseMermaidElements("flowchart LR\nA[broken")).rejects.toThrow("Parse error");
  await expect(parseMermaidElements(" ")).rejects.toThrow("1 to 50000");
}, 30_000);

test("Pele sequence and swimlane imports remain editable local elements", async () => {
  for (const [definition, labels] of [
    ["sequenceDiagram\nAlice->>Bob: Ping\nBob-->>Alice: Pong", ["Alice", "Bob", "Ping", "Pong"]],
    ["swimlane-beta LR\nsubgraph Customer\nA[Request]\nend\nsubgraph Support\nB[Reply]\nend\nA --> B", ["Request", "Reply"]],
  ] as const) {
    const result = await parseMermaidElements(definition);
    expect(result.editable).toBe(true);
    const text = new Set(result.elements.filter(element => element.type === "text").map(element => element.originalText));
    for (const label of labels) expect(text.has(label)).toBe(true);
  }
}, 30_000);
