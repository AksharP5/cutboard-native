import { expect, test } from "bun:test";
import { loadImage } from "@napi-rs/canvas";
import { parseMermaidElements } from "../engine/mermaid";
import { exportDocument } from "../engine/files";
import { DocumentStore } from "../engine/document";
import { semanticDocumentHash } from "../engine/history";
import { isArrowElement } from "../engine/upstream";

test("local Mermaid import creates editable bound shapes with fresh IDs and actual exports", async () => {
  const definition = "flowchart LR\nA[Agent] -->|edit| B{Native canvas}";
  const result = await parseMermaidElements(definition);
  expect(result.editable).toBe(true);
  // Recorded independently with Chromium using the pristine upstream font faces.
  expect(result.elements.find(element => element.type === "rectangle")?.width).toBeCloseTo(92.94, 2);
  expect(result.elements.find(element => element.type === "diamond")?.width).toBeCloseTo(210.14, 2);
  const ids = new Set(result.elements.map(element => element.id));
  const arrow = result.elements.find(isArrowElement);
  if (!arrow || arrow.type !== "arrow") throw new Error("Mermaid did not create an editable arrow");
  expect(arrow.elbowed).toBe(true);
  expect(ids.has(arrow.startBinding!.elementId)).toBe(true);
  expect(ids.has(arrow.endBinding!.elementId)).toBe(true);
  expect(result.elements.filter(element => element.type === "text").map(element => element.originalText).sort()).toEqual(["Agent", "Native canvas", "edit"]);
  const again = await parseMermaidElements(definition, { fontSize: 28 });
  expect(again.elements.every(element => !ids.has(element.id))).toBe(true);
  expect(again.elements.find(element => element.type === "text")!.fontSize).toBe(28);
  const exported = await exportDocument({ ...result, format: "png", appState: {} });
  expect((await loadImage(Buffer.from(exported.data, "base64"))).width).toBeGreaterThan(100);
}, 30_000);

test("Mermaid definitions can override the source flowchart elbow default", async () => {
  const result = await parseMermaidElements('%%{init: {"flowchart":{"curve":"basis"}}}%%\nflowchart LR\nA[Start] --> B[End]');
  const arrows = result.elements.filter(isArrowElement);
  expect(arrows).toHaveLength(1);
  expect(arrows[0]!.elbowed).toBe(false);
}, 30_000);

test("Gantt, quadrant and timeline imports produce editable charts with one undo step", async () => {
  for (const [definition, labels] of [
    ["gantt\n  title Build\n  dateFormat YYYY-MM-DD\n  todayMarker off\n  section Work\n  Plan :done, plan, 2026-11-01, 2d\n  Ship :ship, after plan, 1d", ["Plan", "Ship"]],
    ["quadrantChart\n  title Priorities\n  x-axis Low effort --> High effort\n  y-axis Low impact --> High impact\n  quadrant-1 Plan\n  quadrant-2 Do\n  quadrant-3 Delegate\n  quadrant-4 Avoid\n  Task: [0.3, 0.6]", ["Priorities", "Task"]],
    ["timeline\n  title Project\n  section Release\n  2026 : Plan : Build\n  2027 : Ship", ["Plan", "Ship"]],
  ] as const) {
    const store = new DocumentStore();
    try {
      const before = semanticDocumentHash(store.document);
      expect(await store.execute("import_mermaid", { definition })).toMatchObject({ editable: true });
      const elements = store.document.elements.filter(element => !element.isDeleted);
      expect(elements.length).toBeGreaterThan(1);
      expect(elements.some(element => element.type === "image")).toBe(false);
      const text = new Set(elements.filter(element => element.type === "text").map(element => element.originalText));
      for (const label of labels) expect(text.has(label)).toBe(true);
      const after = semanticDocumentHash(store.document);
      const textX = new Map(elements.filter(element => element.type === "text").map(element => [element.id, element.x]));
      const exported = await store.execute("export_file", { format: "png", embedScene: false }) as { data: string };
      expect((await loadImage(Buffer.from(exported.data, "base64"))).width).toBeGreaterThan(100);
      await store.execute("undo"); expect(semanticDocumentHash(store.document)).toBe(before);
      await store.execute("redo");
      const redone = {
        ...store.document,
        elements: store.document.elements.map(element => {
          if (!definition.startsWith("quadrantChart")) return element;
          // Pristine source History also rounds two quadrant text x coordinates by ~1e-14.
          const x = textX.get(element.id);
          if (x === undefined) return element;
          expect(element.x).toBeCloseTo(x, 12);
          return { ...element, x };
        }),
      };
      expect(semanticDocumentHash(redone)).toBe(after);
      const restored = await store.execute("export_file", { format: "png", embedScene: false }) as { data: string };
      expect(restored.data).toBe(exported.data);
    } finally { store.dispose(); }
  }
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
