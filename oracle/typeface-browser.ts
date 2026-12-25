import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";
import { chromiumExecutable } from "./chromium";
import { FONT_FAMILY } from "@excalidraw/common";
import { CascadiaFontFaces } from "@excalidraw/excalidraw/fonts/Cascadia/index";
import { ComicShannsFontFaces } from "@excalidraw/excalidraw/fonts/ComicShanns/index";
import { ExcalifontFontFaces } from "@excalidraw/excalidraw/fonts/Excalifont/index";
import { LiberationFontFaces } from "@excalidraw/excalidraw/fonts/Liberation/index";
import { LilitaFontFaces } from "@excalidraw/excalidraw/fonts/Lilita/index";
import { NunitoFontFaces } from "@excalidraw/excalidraw/fonts/Nunito/index";
import { VirgilFontFaces } from "@excalidraw/excalidraw/fonts/Virgil/index";
import { XiaolaiFontFaces } from "@excalidraw/excalidraw/fonts/Xiaolai/index";

const fonts = resolve(import.meta.dir, "../upstream/excalidraw/packages/excalidraw/fonts");
const families = {
  Assistant: Object.entries({ Regular: "400", Medium: "500", SemiBold: "600", Bold: "700" })
    .map(([name, weight]) => ({ uri: `Assistant/Assistant-${name}.woff2`, descriptors: { weight } })),
  Cascadia: CascadiaFontFaces, "Comic Shanns": ComicShannsFontFaces,
  Excalifont: ExcalifontFontFaces, "Liberation Sans": LiberationFontFaces, "Lilita One": LilitaFontFaces,
  Nunito: NunitoFontFaces, Virgil: VirgilFontFaces, Xiaolai: XiaolaiFontFaces,
};

type Face = { family: string; uri: string; descriptors: object };
export const upstreamFaces: (Face & { descriptors: { unicodeRange?: string; weight?: string } })[] = Object.entries(families).flatMap(([family, faces]) =>
  faces.map(face => ({ family, uri: resolve(fonts, String(face.uri)), descriptors: face.descriptors ?? {} })));

const assets = resolve(import.meta.dir, "../upstream/excalidraw/scripts/woff2/assets");
/** Upstream's faces and, under names of their own, the bundled fonts standing in for what a system provides. */
const bundledFaces = [
  ...upstreamFaces,
  { family: "Sans Full", uri: join(assets, "LiberationSans-Regular-2048.ttf"), descriptors: {} },
  { family: "Mono Emoji", uri: join(assets, "NotoEmoji-Regular-2048.ttf"), descriptors: {} },
];

/** The CSS font with the fallbacks a family has when only the bundled fonts are there. */
export function bundledFont(id: number, size: number, weight = 400) {
  const name = Object.entries(FONT_FAMILY).find(entry => entry[1] === id)![0];
  const own = name === "Helvetica" ? [] : [name];
  if (name === "Excalifont") own.push("Xiaolai");
  if (name === "Comic Shanns") own.push("Cascadia");
  return `${weight === 400 ? "" : `${weight} `}${size}px ${[...own, "Liberation Sans", "Sans Full", "Mono Emoji"].map(family => `"${family}"`).join(", ")}`;
}

/** Runs `body` (an async function of `input`) in headless Chromium with upstream's own web fonts registered. */
export async function inBrowser<I, O>(input: I, body: string, faces: Face[] = bundledFaces, systemFonts = [bundledFaces.at(-2)!.uri], flags: string[] = []): Promise<O> {
  const executable = chromiumExecutable();
  if (!executable) throw new Error("Chromium is not installed");
  const directory = mkdtempSync(join(tmpdir(), "typeface-"));
  try {
    writeFileSync(join(directory, "page.html"), `<!doctype html><meta charset=utf-8><pre id=out></pre><script>
const input = ${JSON.stringify(input).replaceAll("<", "\\u003c")};
const faces = ${JSON.stringify(faces)};
(async () => {
  for (const f of faces) { const face = new FontFace(f.family, "url(file://" + f.uri + ")", f.descriptors); document.fonts.add(face); }
  const wanted = new Set();
  globalThis.load = async (font, text) => { await document.fonts.load(font, text); };
  const run = async input => { ${body} };
  out.textContent = JSON.stringify(await run(input));
  document.title = "done";
})().catch(e => { out.textContent = JSON.stringify({ error: String(e.stack) }); });
</script>`);
    // Only the system fonts asked for exist, so results don't depend on the machine; without hinting widths aren't whole pixels.
    mkdirSync(join(directory, "fonts"));
    for (const path of systemFonts) symlinkSync(path, join(directory, "fonts", basename(path)));
    writeFileSync(join(directory, "fonts.conf"), `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig><dir>${join(directory, "fonts")}</dir><cachedir>${join(directory, "cache")}</cachedir>
<match target="pattern"><edit name="hinting"><bool>false</bool></edit><edit name="hintstyle"><const>hintnone</const></edit></match></fontconfig>`);
    const { stdout: dom } = await promisify(execFile)(executable, ["--headless=new", "--enable-blink-features=ExtendedTextMetrics", "--no-sandbox", "--disable-gpu", "--allow-file-access-from-files",
      "--force-device-scale-factor=2", `--user-data-dir=${join(directory, "profile")}`, "--virtual-time-budget=60000", "--dump-dom", ...flags,
      `file://${join(directory, "page.html")}`], { maxBuffer: 2 ** 30, env: { ...process.env, FONTCONFIG_FILE: join(directory, "fonts.conf") } });
    const text = dom.match(/<pre id="out">([\s\S]*?)<\/pre>/)?.[1]?.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&nbsp;", "\u00a0").replaceAll("&amp;", "&");
    if (!text) throw new Error(`Chromium returned no result: ${dom.slice(0, 500)}`);
    const result = JSON.parse(text);
    if (result?.error) throw new Error(result.error);
    return result;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

export type Measured = { font: string; text: string };
/** Canvas `measureText().width` as upstream's `CanvasTextMetricsProvider` calls it. */
export const browserWidths = (cases: Measured[], systemFonts?: string[]) => inBrowser<Measured[], number[]>(cases, `
  const texts = new Map();
  for (const c of input) {
    const font = c.font.replace(/[\\d.e-]+px/, "16px");
    texts.set(font, (texts.get(font) ?? "") + c.text);
  }
  for (const [font, text] of texts) await load(font, [...new Set(text)].join(""));
  await document.fonts.ready;
  const context = document.createElement("canvas").getContext("2d");
  return input.map(c => { context.font = c.font; context.textRendering = "optimizeLegibility"; return context.measureText(c.text).width; });
`, bundledFaces, systemFonts);
