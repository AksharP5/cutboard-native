import { FONT_FAMILY, FONT_METADATA, FONT_TOP_PICKS_SLOTS } from "@excalidraw/common";
import { restoreAppState } from "@excalidraw/excalidraw/data/restore";
import type { AppState, ExcalidrawElement } from "./upstream";

type FontFamily = NonNullable<AppState["fontTopPicks"]>[number];

// FontPicker.tsx keeps these defaults and its padding policy private to the UI.
export const defaultFontTopPicks = [FONT_FAMILY.Excalifont, FONT_FAMILY.Nunito, FONT_FAMILY["Comic Shanns"]] as const;
if (defaultFontTopPicks.length !== FONT_TOP_PICKS_SLOTS) throw new Error("Upstream font-picker slot count changed.");

export function restoreFontTopPicks(value: unknown) {
  return restoreAppState({ fontTopPicks: value } as Partial<AppState>, null).fontTopPicks;
}

export function fontTopPicksState(topPicks: AppState["fontTopPicks"] | undefined) {
  const picks = [...new Set(topPicks?.filter(family => typeof family === "number"))].slice(0, FONT_TOP_PICKS_SLOTS);
  for (const family of defaultFontTopPicks) {
    if (picks.length === FONT_TOP_PICKS_SLOTS) break;
    if (!picks.includes(family)) picks.push(family);
  }
  return { picks, customized: !!topPicks?.length };
}

function fontIcon(family: FontFamily) {
  switch (family) {
    case FONT_FAMILY.Excalifont: case FONT_FAMILY.Virgil: return "hand-drawn";
    case FONT_FAMILY["Lilita One"]: return "heading";
    case FONT_FAMILY["Comic Shanns"]: case FONT_FAMILY.Cascadia: return "code";
    default: return "normal";
  }
}

const fonts = Object.entries(FONT_FAMILY)
  .filter(([, family]) => !FONT_METADATA[family]?.private && !FONT_METADATA[family]?.fallback)
  .map(([text, value]) => ({ value, text, deprecated: !!FONT_METADATA[value]?.deprecated, icon: fontIcon(value) }))
  .sort((a, b) => a.text.toLowerCase() > b.text.toLowerCase() ? 1 : -1);

/** Scene-dependent rows are requested when opening the picker, never during hover/snapshot. */
export function fontPicker(elements: readonly ExcalidrawElement[], topPicks: AppState["fontTopPicks"] | undefined, query = "") {
  const families = new Set(elements.flatMap(element => !element.isDeleted && element.type === "text" ? [element.fontFamily] : []));
  const term = query.trim().toLowerCase();
  const rows = fonts.map(font => ({ ...font, scene: families.has(font.value) }));
  const { picks, customized } = fontTopPicksState(topPicks);
  return {
    fonts: [...rows.filter(font => font.scene), ...rows.filter(font => !font.scene && !font.deprecated)]
      .filter(font => font.text.toLowerCase().includes(term)),
    topPicks: picks, defaultTopPicks: defaultFontTopPicks, customized,
  };
}
