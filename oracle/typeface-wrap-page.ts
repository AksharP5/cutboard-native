import { getWrappedTextLines, parseTokens } from "@excalidraw/element/textWrapping";
import { charWidth, getApproxMinLineWidth, getMaxCharWidth, getMinTextElementWidth, measureText } from "@excalidraw/element/textMeasurements";

/** Upstream's own wrapping, run in the browser by typeface-wrap.ts. */
Object.assign(globalThis, {
  async runWrap(input: any, load: (font: string, text: string) => Promise<void>) {
    const texts = new Map<string, string>();
    for (const c of [...input.wraps, ...input.measured]) texts.set(c.font.replace(/^[^ ]+/, "16px"), (texts.get(c.font.replace(/^[^ ]+/, "16px")) ?? "") + c.text + "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 ");
    for (const [font, text] of texts) await load(font, [...new Set(text.normalize("NFC") + text)].join(""));
    const wraps = input.wraps.map((c: any) => getWrappedTextLines(c.text, c.font, Number(c.max)));
    const tokens = input.tokens.map((text: string) => parseTokens(text));
    const measured = input.measured.map((c: any) => measureText(c.text, c.font, c.lineHeight));
    const min = input.measured.map((c: any) => getMinTextElementWidth(c.font, c.lineHeight));
    for (const c of input.measured) charWidth.clearCache(c.font);
    const approx = input.measured.map((c: any) => getApproxMinLineWidth(c.font, c.lineHeight));
    const max = input.measured.map((c: any) => { charWidth.calculate("W", c.font); charWidth.calculate("i", c.font); return getMaxCharWidth(c.font); });
    return { wraps, tokens, measured, min, approx, max };
  },
});
