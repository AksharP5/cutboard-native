import { expect, test } from "bun:test";
import { tryParseSpreadsheet } from "@excalidraw/excalidraw/charts";
import { t } from "@excalidraw/excalidraw/i18n";
import { chartRenderSchema, parseChartPaste, renderChart } from "../engine/charts";
import { DocumentStore } from "../engine/document";
import { renderDocumentSvg } from "../engine/render";
import { parseParams } from "../engine/protocol";

test("spreadsheet parsing uses source delimiter, header, transposition and chart eligibility rules", () => {
  for (const delimiter of ["\t", ",", ";"]) {
    const text = [["Month", "Revenue"], ["Jan", "20"], ["Feb", "35"]].map(row => row.join(delimiter)).join("\r\n");
    const result = parseChartPaste(text), source = tryParseSpreadsheet(text);
    if (!result.ok || !source.ok) throw new Error("Expected parsed spreadsheet");
    expect(result.data).toEqual(source.data);
    expect(result.chartTypes).toEqual((["bar", "line"] as const).map(type => ({ type, label: t(type === "bar" ? "labels.chartType_bar" : "labels.chartType_line") })));
  }
  const wide = parseChartPaste("Metric,Speed,Power,Stamina\nAlpha,80,65,70\nBeta,60,85,90");
  if (!wide.ok) throw new Error(wide.reason);
  expect(wide.data).toEqual({ title: "Metric", labels: ["Speed", "Power", "Stamina"], series: [{ title: "Alpha", values: [80, 65, 70] }, { title: "Beta", values: [60, 85, 90] }] });
  expect(wide.chartTypes.map(chart => chart.type)).toEqual(["bar", "line", "radar"]);
});

test("ordinary text and unsupported numeric input never yield invalid chart geometry", () => {
  for (const text of ["", "A human paragraph", "1", "Name,Value\nAlpha,missing\nBeta,2", 'Name,Value\n"Alpha, Inc",20\nBeta,35']) expect(parseChartPaste(text).ok).toBe(false);
  const malformed = "A\t.\nB\t2";
  expect(tryParseSpreadsheet(malformed).ok).toBe(true);
  expect(parseChartPaste(malformed)).toEqual({ ok: false, reason: "Spreadsheet contains a nonfinite number" });
  expect(() => chartRenderSchema.parse({ type: "pie" })).toThrow();
  expect(() => chartRenderSchema.parse({ type: "bar", colorSeed: Infinity })).toThrow();
  expect(parseParams("chart_preview", { type: "plaintext" })).toEqual({ type: "plaintext" });
  expect(parseParams("chart_close", { dialogId: "pending-chart" })).toEqual({ dialogId: "pending-chart" });
  expect(() => parseParams("chart_insert", { type: "pie" })).toThrow();
  const twoRows = parseChartPaste("1\n2");
  if (!twoRows.ok) throw new Error(twoRows.reason);
  expect(() => renderChart(twoRows.data, chartRenderSchema.parse({ type: "radar" }))).toThrow("cannot be rendered");
});

test("actual source chart previews remain editable, render natively and leave drawing and input data untouched", async () => {
  const parsed = parseChartPaste("Metric,Alpha,Beta\nSpeed,80,60\nPower,65,85\nStamina,70,90");
  if (!parsed.ok) throw new Error(parsed.reason);
  const dataBefore = structuredClone(parsed.data), drawing = new DocumentStore(), before = structuredClone(drawing.document), revision = drawing.revision;
  for (const { type } of parsed.chartTypes) {
    const elements = renderChart(parsed.data, chartRenderSchema.parse({ type, x: 100, y: 200, colorSeed: 0.25 }));
    expect(elements.length).toBeGreaterThan(0);
    expect(elements.every(element => [element.x, element.y, element.width, element.height, element.angle].every(Number.isFinite))).toBe(true);
    expect(elements.some(element => element.type === "text" && element.originalText === "Alpha")).toBe(true);
    const svg = await renderDocumentSvg(elements, {}, {});
    expect(svg).toContain("<svg"); expect(svg).not.toMatch(/NaN|Infinity/);
    if (type === "bar") expect(elements.filter(element => element.type === "rectangle" && element.y < 200)).toHaveLength(6);
    if (type === "line") expect(elements.some(element => element.type === "line" && element.points.length === 3)).toBe(true);
    if (type === "radar") expect(elements.some(element => element.type === "line" && element.points.length === 4)).toBe(true);
  }
  expect(parsed.data).toEqual(dataBefore); expect(drawing.document).toEqual(before); expect(drawing.revision).toBe(revision);
  expect(typeof document).toBe("undefined");
});
