import type { SKRSContext2D } from "@napi-rs/canvas";

const configured = new WeakSet<SKRSContext2D>();

/** Match Chromium's default word shaping without changing complex-script runs.
 * Blink FontDescription::UpdateTypesettingFeatures leaves default auto features
 * unset; FontFallbackList::ComputeCanShapeWordByWord then selects word shaping.
 * https://chromium.googlesource.com/chromium/src/+/main/third_party/blink/renderer/platform/fonts/font_fallback_list.cc
 */
export function applyBrowserTextBehavior(context: SKRSContext2D) {
  if (configured.has(context)) return context;
  configured.add(context);
  const measure = context.measureText.bind(context);
  const fill = context.fillText.bind(context);
  const stroke = context.strokeText.bind(context);
  const cache = new Map<string, { words: { text: string; x: number; width: number }[]; width: number }>();

  function layout(text: string) {
    if (!/^[\x09\x0a\x0c\x0d\x20-\x7e]*$/.test(text) || !/[ \t\n\r\f]/.test(text) || context.direction === "rtl" || context.fontKerning && context.fontKerning !== "auto" || context.textRendering && context.textRendering !== "auto" || parseFloat(context.letterSpacing) !== 0 || parseFloat(context.wordSpacing) !== 0) return null;
    const normalized = text.replace(/[\t\n\r\f]/g, " ");
    const font = context.font, key = `${font}\0${normalized}`;
    const previous = cache.get(key); if (previous) return previous;
    const size = font.match(/([\d.]+)px\b/);
    if (!size) return null;
    // napi-canvas rounds reported advances to .01px. Measure larger to keep
    // accumulated word positions accurate, then draw at the original size.
    const precision = 64;
    const words: { text: string; x: number; width: number }[] = []; let width = 0;
    try {
      context.font = font.replace(/([\d.]+)px\b/, `${Number(size[1]) * precision}px`);
      for (const word of normalized.match(/[^ ]+| +/g) ?? []) {
        const advance = measure(word).width / precision;
        words.push({ text: word, x: width, width: advance }); width += advance;
      }
    } finally { context.font = font; }
    const value = { words, width };
    if (cache.size >= 256) cache.delete(cache.keys().next().value!);
    cache.set(key, value);
    return value;
  }

  function alignment(width: number) {
    if (context.textAlign === "center") return width / 2;
    if (context.textAlign === "right" || context.textAlign === "end") return width;
    return 0;
  }

  context.measureText = text => {
    const shaped = layout(text), metrics = measure(text);
    if (!shaped) return metrics;
    const align = context.textAlign; let left = Infinity, right = -Infinity;
    try {
      context.textAlign = "left";
      for (const word of shaped.words) {
        if (!word.text.trim()) continue;
        const bounds = measure(word.text);
        left = Math.min(left, word.x - bounds.actualBoundingBoxLeft);
        right = Math.max(right, word.x + bounds.actualBoundingBoxRight);
      }
    } finally { context.textAlign = align; }
    const offset = alignment(shaped.width);
    return { ...metrics, width: shaped.width, actualBoundingBoxLeft: Number.isFinite(left) ? offset - left : 0, actualBoundingBoxRight: Number.isFinite(right) ? right - offset : 0 };
  };

  function draw(method: typeof fill, text: string, x: number, y: number, maximum?: number) {
    const shaped = layout(text);
    if (!shaped || maximum !== undefined && (!Number.isFinite(maximum) || maximum <= 0)) { method(text, x, y, maximum); return; }
    const offset = alignment(shaped.width);
    context.save();
    try {
      const scale = maximum !== undefined && maximum < shaped.width ? maximum / shaped.width : 1;
      context.translate(x, y); context.scale(scale, 1); context.textAlign = "left";
      for (const word of shaped.words) if (word.text.trim()) method(word.text, word.x - offset, 0);
    } finally { context.restore(); }
  }
  context.fillText = (text, x, y, maximum) => draw(fill, text, x, y, maximum);
  context.strokeText = (text, x, y, maximum) => draw(stroke, text, x, y, maximum);
  return context;
}
