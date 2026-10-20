import { z } from "zod";
import { isSpreadsheetValidForChartType, renderSpreadsheet, tryParseSpreadsheet, type Spreadsheet } from "@excalidraw/excalidraw/charts";
import { t } from "@excalidraw/excalidraw/i18n";
import type { ChartType as UpstreamChartType } from "@excalidraw/element/types";
import { renderEnvironment } from "./upstream";

export const chartTypeSchema = z.enum(["bar", "line", "radar"] as const satisfies readonly UpstreamChartType[]);
export const chartRenderSchema = z.object({
  type: chartTypeSchema,
  x: z.number().finite().default(0),
  y: z.number().finite().default(0),
  colorSeed: z.number().finite().optional(),
});
export type ChartRenderParams = z.infer<typeof chartRenderSchema>;
export type { Spreadsheet };

/** Parsing and preview generation do not insert elements or change document state. */
export function parseChartPaste(text: string) {
  const result = tryParseSpreadsheet(text);
  if (!result.ok) return result;
  // The source number parser accepts "." as NaN; never produce invalid geometry.
  if (result.data.series.some(series => series.values.some(value => !Number.isFinite(value)))) {
    return { ok: false as const, reason: "Spreadsheet contains a nonfinite number" };
  }
  return {
    ...result,
    chartTypes: chartTypeSchema.options.filter(type => isSpreadsheetValidForChartType(result.data, type)).map(type => ({ type, label: t(`labels.chartType_${type}`) })),
  };
}

/** The caller owns the parsed spreadsheet and commits a chosen preview in one transaction. */
export function renderChart(data: Spreadsheet, params: ChartRenderParams) {
  if (!isSpreadsheetValidForChartType(data, params.type)) throw new Error(`This spreadsheet cannot be rendered as a ${params.type} chart`);
  const elements = renderSpreadsheet(params.type, data, params.x, params.y, params.colorSeed, renderEnvironment());
  if (!elements) throw new Error(`Upstream could not render a ${params.type} chart`);
  return elements;
}
