import { FONT_FAMILY, FRAME_STYLE, THEME, getFontString } from "@excalidraw/common";
import { getLanguage } from "@excalidraw/excalidraw/i18n";
import type { FrameNameBounds } from "@excalidraw/excalidraw/types";
import type { SKRSContext2D } from "@napi-rs/canvas";
import { createNativeCanvas, getFrameLikeTitle, isFrameLikeElement, type AppState, type ExcalidrawElement } from "./upstream";

type LabelState = Pick<AppState, "zoom" | "frameRendering" | "theme" | "searchMatches">;
const metrics = createNativeCanvas().getContext("2d");
const font = getFontString({ fontFamily: FONT_FAMILY.Assistant, fontSize: FRAME_STYLE.nameFontSize });
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Source frame titles are CSS decorations: their font, line box and gap are screen pixels. */
export function layoutFrameLabel(frame: ExcalidrawElement, state: LabelState) {
  if (frame.isDeleted || !isFrameLikeElement(frame) || !state.frameRendering.enabled || !state.frameRendering.name) return null;
  const zoom = state.zoom.value;
  const text = getFrameLikeTitle(frame).replace(/[\t\n\f\r ]+/g, " ").replace(/^ | $/g, "");
  const direction = getLanguage().rtl ? "rtl" as const : "ltr" as const;
  metrics.font = font; metrics.direction = direction;
  const measurement = metrics.measureText(text);
  // Blink lays max-content widths out on its 1/64 CSS pixel grid.
  const naturalWidth = Math.ceil(measurement.width * 64) / 64;
  const focusedMatch = state.searchMatches?.focusedId === frame.id && state.searchMatches.matches.find(match => match.focus)?.id === frame.id;
  const screenWidth = focusedMatch ? naturalWidth : Math.max(0, Math.min(naturalWidth, frame.width * zoom));
  const screenHeight = text ? FRAME_STYLE.nameFontSize * FRAME_STYLE.nameLineHeight : 0;
  const bounds: FrameNameBounds = { x: frame.x, y: frame.y - (screenHeight + FRAME_STYLE.nameOffsetY) / zoom, width: screenWidth / zoom, height: screenHeight / zoom };
  let displayText = text;
  if (naturalWidth > screenWidth && text) {
    const segments = [...graphemes.segment(text)], ellipsis = "\u2026", ellipsisWidth = metrics.measureText(ellipsis).width;
    let low = 0, high = segments.length;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2), end = segments[middle - 1]!.index + segments[middle - 1]!.segment.length;
      if (metrics.measureText(text.slice(0, end)).width + ellipsisWidth <= screenWidth) low = middle;
      else high = middle - 1;
    }
    // CSS clips its first cluster when even that cluster plus the ellipsis cannot fit.
    if (low) displayText = text.slice(0, segments[low - 1]!.index + segments[low - 1]!.segment.length) + ellipsis;
  }
  return {
    bounds, zoom, text, displayText, font, direction, screenWidth, screenHeight,
    // Assistant's 14px CSS line box rounds this alphabetic baseline to a screen pixel.
    baseline: Math.floor((screenHeight + measurement.fontBoundingBoxAscent - measurement.fontBoundingBoxDescent) / 2),
    color: state.theme === THEME.DARK ? FRAME_STYLE.nameColorDarkTheme : FRAME_STYLE.nameColorLightTheme,
    opacity: frame.opacity / 100,
  };
}

export type FrameLabel = NonNullable<ReturnType<typeof layoutFrameLabel>>;

/** Draw into the existing frame SVG; the caller supplies its layer-origin translation. */
export function drawFrameLabel(context: SKRSContext2D, label: FrameLabel) {
  if (!label.screenWidth || !label.screenHeight) return;
  context.save();
  context.translate(label.bounds.x, label.bounds.y); context.scale(1 / label.zoom, 1 / label.zoom);
  context.beginPath(); context.rect(0, 0, label.screenWidth, label.screenHeight); context.clip();
  context.font = label.font; context.direction = label.direction;
  context.textAlign = label.direction === "rtl" ? "right" : "left"; context.textBaseline = "alphabetic";
  context.fillStyle = label.color; context.globalAlpha *= label.opacity;
  context.fillText(label.displayText, label.direction === "rtl" ? label.screenWidth : 0, label.baseline);
  context.restore();
}
