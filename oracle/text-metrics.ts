import { FONT_FAMILY } from "@excalidraw/common";
import { charWidth, setCustomTextMetricsProvider } from "@excalidraw/element/textMeasurements";

import { browserWidths, bundledFont } from "./typeface-browser";

const FAMILIES = new Map<string, number>(Object.entries(FONT_FAMILY));

/** Added to every known width, to see what hangs on less than the port can measure. */
export const nudge = { by: 0 };

const parse = (font: string) => {
  const [, size, name] = /^([\d.e+-]+)px "?([^,"]+)/.exec(font)!;
  return { size: Number(size), family: FAMILIES.get(name!) ?? FONT_FAMILY.Excalifont };
};

/**
 * Runs `make`, which has to do the same each time, with text as wide as headless Chromium draws it. Upstream asks for
 * widths synchronously and Chromium answers later, so `make` runs again until no width it asks for is new.
 */
export async function withBrowserText<T>(make: () => T | Promise<T>): Promise<T> {
  const known = new Map<string, number>();
  const fonts = new Set<Parameters<typeof charWidth.clearCache>[0]>();
  for (let round = 1; ; round++) {
    // Upstream remembers the widths of characters, which may be guesses of the round before.
    for (const font of fonts) charWidth.clearCache(font);
    const missing = new Map<string, { font: string; text: string }>();
    setCustomTextMetricsProvider({
      getLineWidth(text, font) {
        fonts.add(font);
        const key = `${font}\n${text}`;
        const width = known.get(key);
        if (width !== undefined) return width + nudge.by;
        const { size, family } = parse(font);
        missing.set(key, { font: bundledFont(family, size), text });
        return text.length * size * 0.5;
      },
    });
    const result = await make();
    if (!missing.size) return result;
    console.log(`round ${round}: ${missing.size} new widths`);
    const keys = [...missing.keys()];
    (await browserWidths([...missing.values()])).forEach((width, i) => known.set(keys[i]!, width));
  }
}
