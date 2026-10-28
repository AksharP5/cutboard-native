import { expect, test } from "bun:test";
import { loadImage } from "@napi-rs/canvas";
import { parseMermaidElements } from "../engine/mermaid";
import { exportDocument } from "../engine/files";

test("local Mermaid import creates editable bound shapes with fresh IDs and actual exports", async () => {
  const definition = "flowchart LR\nA[Agent] -->|edit| B{Native canvas}";
  const result = await parseMermaidElements(definition);
  expect(result.editable).toBe(true);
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
