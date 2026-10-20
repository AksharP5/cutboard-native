import { z } from "zod";
import type { AppViewport } from "@excalidraw/excalidraw/components/App.viewport";
import type { ViewportUIName } from "@excalidraw/excalidraw/types";

const names = ["stylesPanel", "sidebar", "stats"] as const satisfies readonly ViewportUIName[];
const coordinate = z.number().finite();
export const sideUiSchema = z.array(z.object({
  name: z.enum(names), side: z.enum(["left", "right"]),
  left: coordinate, top: coordinate, right: coordinate, bottom: coordinate, visible: z.boolean(),
}).refine(rect => rect.right >= rect.left && rect.bottom >= rect.top, "Panel bounds must have nonnegative width and height")).max(names.length).refine(
  rectangles => new Set(rectangles.map(rect => rect.name)).size === rectangles.length,
  "Each side panel name must occur only once",
);
export type SideUi = z.infer<typeof sideUiSchema>;

/** Hidden right-side rectangles must be reanchored by their native owner after a resize. */
export function nativeViewport(width: number, sideUi: SideUi = []): Pick<AppViewport, "getSideInsets" | "getSideUIRect"> {
  const rectangles = new Map(sideUi.map(rect => [rect.name, rect]));
  return {
    getSideUIRect(name) {
      const rect = rectangles.get(name);
      if (!rect?.visible) return null;
      return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
    },
    getSideInsets(names, options) {
      const insets = { left: 0, right: 0 };
      for (const name of names) {
        const rect = rectangles.get(name);
        if (!rect || !rect.visible && (name === "stats" || !options?.reserve?.[name])) continue;
        const offset = rect.side === "left" ? rect.right : width - rect.left;
        insets[rect.side] = Math.max(insets[rect.side], offset);
      }
      return insets;
    },
  };
}
