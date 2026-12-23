import * as common from "@excalidraw/common";
import * as el from "@excalidraw/element";

import { rng, writeFixture } from "./fixture";

const r = rng(20261223);
process.env.MODE = "test";
(globalThis as any).location ??= { origin: "https://example.org" };

const C = common as any;
/** Each constant under the name the Blood package gives it. */
const constants: Record<string, unknown> = {
  STICKY_NOTE_FOOTER_HEIGHT: C.STICKY_NOTE_FOOTER.height,
  STICKY_NOTE_FOOTER_FONT_SIZE: C.STICKY_NOTE_FOOTER.fontSize,
  STICKY_NOTE_FOOTER_FONT_FAMILY: C.STICKY_NOTE_FOOTER.fontFamily,
  STICKY_NOTE_FOOTER_BASELINE_FROM_BOTTOM: C.STICKY_NOTE_FOOTER.baselineFromBottom,
  STICKY_NOTE_FOOTER_OPACITY: C.STICKY_NOTE_FOOTER.opacity,
  STICKY_NOTE_FOOTER_MIN_BODY_WIDTH_FOR_YEAR: C.STICKY_NOTE_FOOTER.minBodyWidthForYear,
  FRAME_STROKE_COLOR: C.FRAME_STYLE.strokeColor,
  FRAME_STROKE_WIDTH: C.FRAME_STYLE.strokeWidth,
  FRAME_ROUGHNESS: C.FRAME_STYLE.roughness,
  FRAME_BACKGROUND_COLOR: C.FRAME_STYLE.backgroundColor,
  FRAME_RADIUS: C.FRAME_STYLE.radius,
  FRAME_NAME_OFFSET_Y: C.FRAME_STYLE.nameOffsetY,
  FRAME_NAME_COLOR_LIGHT_THEME: C.FRAME_STYLE.nameColorLightTheme,
  FRAME_NAME_COLOR_DARK_THEME: C.FRAME_STYLE.nameColorDarkTheme,
  FRAME_NAME_FONT_SIZE: C.FRAME_STYLE.nameFontSize,
  FRAME_NAME_LINE_HEIGHT: C.FRAME_STYLE.nameLineHeight,
  FONT_SIZE_SM: C.FONT_SIZES.sm,
  FONT_SIZE_MD: C.FONT_SIZES.md,
  FONT_SIZE_LG: C.FONT_SIZES.lg,
  FONT_SIZE_XL: C.FONT_SIZES.xl,
  DEFAULT_SIDEBAR_NAME: C.DEFAULT_SIDEBAR.name,
  EXPORT_DATA_EXCALIDRAW: C.EXPORT_DATA_TYPES.excalidraw,
  EXPORT_DATA_CLIPBOARD: C.EXPORT_DATA_TYPES.excalidrawClipboard,
  EXPORT_DATA_LIBRARY: C.EXPORT_DATA_TYPES.excalidrawLibrary,
  EXPORT_DATA_CLIPBOARD_WITH_API: C.EXPORT_DATA_TYPES.excalidrawClipboardWithAPI,
  MIME_TEXT: C.MIME_TYPES.text,
  MIME_HTML: C.MIME_TYPES.html,
  MIME_JSON: C.MIME_TYPES.json,
  MIME_EXCALIDRAW: C.MIME_TYPES.excalidraw,
  MIME_EXCALIDRAW_CLIPBOARD: C.MIME_TYPES.excalidrawClipboard,
  MIME_EXCALIDRAWLIB: C.MIME_TYPES.excalidrawlib,
  MIME_EXCALIDRAWLIB_IDS: C.MIME_TYPES.excalidrawlibIds,
  MIME_BINARY: C.MIME_TYPES.binary,
  MIME_SVG: C.MIME_TYPES.svg,
  MIME_PNG: C.MIME_TYPES.png,
  MIME_JPG: C.MIME_TYPES.jpg,
  MIME_GIF: C.MIME_TYPES.gif,
  MIME_WEBP: C.MIME_TYPES.webp,
  MIME_BMP: C.MIME_TYPES.bmp,
  MIME_ICO: C.MIME_TYPES.ico,
  MIME_AVIF: C.MIME_TYPES.avif,
  MIME_JFIF: C.MIME_TYPES.jfif,
  STROKE_WIDTH_EXTRA_BOLD: C.STROKE_WIDTH.extraBold,
  FREEDRAW_STROKE_WIDTH_EXTRA_BOLD: C.FREEDRAW_STROKE_WIDTH.extraBold,
};
for (const name of (await Bun.file("app/model/constants.blood").text()).matchAll(/pub const (\w+): (?:f64|str) =/g)) {
  const key = name[1]!;
  if (key in constants) continue;
  if (C[key] === undefined && !/^ROUGHNESS_/.test(key)) throw new Error(`no upstream constant ${key}`);
  constants[key] = key.startsWith("ROUGHNESS_") ? C.ROUGHNESS[key.slice(10).toLowerCase()] : C[key];
}

const unit = (max: number) =>
  r.pick([
    () => String(r.int(-10, max + 20)),
    () => r.range(0, max).toFixed(r.int(1, 4)),
    () => `${r.int(0, 110)}%`,
    () => `${r.next().toFixed(2)}%`,
    () => r.next().toFixed(3),
    () => ".5",
    () => "1.0",
    () => "1",
    () => "0",
    () => `+${r.int(0, max)}`,
  ])();
const alpha = () => r.pick(["0", "1", "0.5", ".25", "50%", "2", "-1", "0.004", "1.0"]);
const hex = (n: number) => Array.from({ length: n }, () => r.pick([..."0123456789abcdefABCDEF"])).join("");
const colors = [
  "", " ", "transparent", " Transparent ", "none", "currentColor", "#", "#12", "#12345", "#1234567", "#ggg", "red", "RED", " gray\n", "0ff", "rgb(1,2)",
  "rgba(1,2,3)", "rgb 255 0 0", "rgb|1|2|3", "rgb(1.0, 0, 0)", "xrgb(1,2,3)y", "rgb(rgb(9,8,7))", "hsl(120, 100%, 50%)", "hsl 120 1 .5", "hsv(400, 50%, 50%)",
  "rgb(300, -5, 12.5)", "rgb(100%, 50%, 0%)", "rgb(255 0 0 / 50%)", "rgba(0,0,0,0)", "#00000000", "#ffffff00", "rgb(1,\u00a02,\u20033)", "hsla(0,0%,100%,0.1)",
  ...Object.values(common.COLOR_PALETTE).flat(),
];
for (let i = 0; i < 40; i++) {
  for (const n of [3, 4, 6, 8]) colors.push((r.next() < 0.8 ? "#" : "") + hex(n));
  const sep = () => r.pick([",", ", ", " ", "|", " , "]);
  colors.push(`rgb(${unit(255)}${sep()}${unit(255)}${sep()}${unit(255)})`);
  colors.push(`rgba(${unit(255)}${sep()}${unit(255)}${sep()}${unit(255)}${sep()}${alpha()})`);
  for (const space of ["hsl", "hsv"]) {
    colors.push(`${space}(${unit(360)}${sep()}${unit(100)}${sep()}${unit(100)})`);
    colors.push(`${space}a(${unit(360)}${sep()}${unit(100)}${sep()}${unit(100)}${sep()}${alpha()})`);
  }
}
const colorCases = colors.map((color) => [
  color,
  common.applyDarkModeFilter(color),
  common.removeDarkModeFilter(color),
  common.colorToHex(color),
  common.setColorAlpha(color, 0.3),
  common.isTransparent(color),
  common.isOpaqueColor(color),
  common.isColorDark(color),
  common.normalizeInputColor(color),
  common.getMostReadableColor(color, ["#ffffff", "#1e1e1e", "#e03131", "#ffec99"]),
]);

const families: (string | number)[] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 100, 998, 1000, 77, "google:Roboto", "google:Press Start 2P", ":Roboto", "google:",
  "Comic Sans MS", "a:b:c", "x:", "p:--Ünï  çode—Font!!", "p:日本語", "p:\u{1F600} smile", `p:${"Very Long Name ".repeat(5)}`, "p:-A-"];
const fonts = families.map((family: any) => [
  family,
  common.getLineHeight(family),
  common.getVerticalOffset(family, 20, 25),
  common.getVerticalOffset(family, 13.7, 13.7 * 1.15),
  common.getFontString({ fontSize: 17.5, fontFamily: family }),
  typeof family === "string" ? common.isProviderQualifiedFontFamily(family) : false,
]);

const links = ["", "  ", "https://a.b/c?d=\"e\"", " http://x.y ", "javascript:alert(1)", "JaVaScRiPt:alert(1)", "java\nscript:alert(1)", "&#106;avascript:alert(1)",
  "&#0000106avascript:x", "&#x6A;avascript:x", "&#0x6A;avascript:x", "jav&Tab;ascript:x", "jav&NEWLINE;ascript&colon;x", "javascript&colon;x", "data:text/html,x", "vbscript:x",
  "./a", "/a/b", "../x", "example.com", "mailto:a@b.c", "\u0001https://a", "\u200Bhttps://a", "<>javascript:x", "?javascript:x", "a\u2028javascript:x", "x:y\u2028javascript:x",
  "ftp://é.com", "data", "dataset:x", "javascript", "https://[::1]:80/", "https://", "http://a b", "tel:1", "&#58;a", "a&#58;b", "&#1e2;x:", "&#65536;b:c", "file:///tmp/x", "#hash", "&#;x", "&&tab;tab;x:"];
const urls = links.map((link) => [link, common.normalizeLink(link), common.isLocalLink(link), common.toValidURL(link)]);

common.reseed(12345);
const integers = Array.from({ length: 20 }, () => common.randomInteger());
const seeded = [0, 1, 42, 4294967295].map((seed) => {
  const next = common.seededRandom(seed);
  return [seed, Array.from({ length: 12 }, () => next())];
});

const types = ["selection", "rectangle", "stickynote", "diamond", "ellipse", "embeddable", "iframe", "image", "frame", "magicframe", "text", "line", "arrow", "freedraw"];
const T = el as any;
const checks: unknown[] = [];
for (const type of types) {
  for (let i = 0; i < 6; i++) {
    const e: any = {
      id: "e", type, locked: i % 2 === 1, roundness: i % 3 === 0 ? null : { type: 2 }, elbowed: i > 3, boundElements: [null, [], [{ id: "t", type: "text" }], [{ id: "a", type: "arrow" }]][i % 4],
      ...(type === "text" ? { containerId: i % 3 === 0 ? null : "c" } : {}),
      ...(type === "image" ? { fileId: i % 2 ? "f" : null } : {}),
      ...(type === "ellipse" ? { arc: i % 2 ? { start: 1, sweep: i === 1 ? 7 : 2 } : null } : {}),
      ...(type === "arrow" ? { startBinding: i % 2 ? { elementId: "x", mode: "orbit", fixedPoint: [0, 0] } : null, endBinding: null } : {}),
    };
    const out = [
      T.isInitializedImageElement(e), T.isEllipseArcElement(e), T.isSimpleArrow(e), T.isSharpArrow(e), T.isCurvedArrow(e), T.isElbowArrow(e), T.isLinearElement(e),
      T.isBindingElement(e), T.isBindingElement(e, false), T.isBindableElement(e), T.isBindableElement(e, false), T.isRectanguloidElement(e), T.isRectangularElement(e),
      T.isTextBindableContainer(e), T.isTextBindableContainer(e, false), T.isFlowchartNodeElement(e), T.hasBoundTextElement(e), T.isBoundToContainer(e),
      type === "arrow" ? T.isArrowBoundToElement(e) : false, T.isIframeLikeElement(e), T.isFrameLikeElement(e), T.isEligibleFrameChildType(type),
      T.isUsingAdaptiveRadius(type), T.canApplyRoundnessTypeToElement(1, e), T.canApplyRoundnessTypeToElement(2, e), T.canApplyRoundnessTypeToElement(3, e),
    ].map((x) => (x ? "1" : "0")).join("");
    checks.push([e, out, T.getDefaultRoundnessTypeForElement(e)?.type ?? 0]);
  }
}

const arcs = Array.from({ length: 60 }, () => {
  const arc = { start: r.pick([0, r.range(-20, 20), 4.71238898038469, 4.712389]), sweep: r.pick([0, -1, 7, r.range(0, 6.3), 6.2831853, 6.283185]) };
  const angle = r.range(-10, 10);
  return [arc.start, arc.sweep, angle, el.normalizeEllipseArc(arc), el.flipEllipseArc(arc as any, true, false), el.flipEllipseArc(arc as any, false, true), el.flipEllipseArc(arc as any, true, true),
    el.ellipseArcIncludesAngle(arc as any, angle), el.getEllipseArcPoint({ x: 3, y: -4, width: 50, height: 20, angle: 0.4 } as any, angle)];
});

const numbers: [number, string][] = [];
for (const x of [0, -0, 1, -1, 1e20, 1e21, 123456789012345680000, 1e-6, 1e-7, 5e-324, 1.7976931348623157e308, 0.1 + 0.2, 2 ** 53, 2 ** 53 + 2, 4.35, 1.5e-6, 0.00012345, 1e300, 123e-20]) numbers.push([x, String(x)]);
for (let i = 0; i < 300; i++) {
  const x = (r.next() - 0.5) * 10 ** r.int(-12, 26);
  numbers.push([x, String(x)]);
}

writeFixture("model", "basics", { constants, colors: colorCases, fonts, urls, integers, seeded, checks, arcs, numbers });
