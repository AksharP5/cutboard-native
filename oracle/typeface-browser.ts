import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromiumExecutable } from "../engine/chromium";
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
  Assistant: [{ uri: "Assistant/Assistant-Regular.woff2", descriptors: { weight: "400" } }], Cascadia: CascadiaFontFaces, "Comic Shanns": ComicShannsFontFaces,
  Excalifont: ExcalifontFontFaces, "Liberation Sans": LiberationFontFaces, "Lilita One": LilitaFontFaces,
  Nunito: NunitoFontFaces, Virgil: VirgilFontFaces, Xiaolai: XiaolaiFontFaces,
};

export const upstreamFaces = Object.entries(families).flatMap(([family, faces]) =>
  faces.map(face => ({ family, uri: resolve(fonts, String(face.uri)), descriptors: face.descriptors ?? {} })));

/** Runs `body` (an async function of `input`) in headless Chromium with upstream's own web fonts registered. */
export async function inBrowser<I, O>(input: I, body: string, faces = upstreamFaces): Promise<O> {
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
    const process = Bun.spawn([executable, "--headless=new", "--no-sandbox", "--disable-gpu", "--allow-file-access-from-files",
      "--force-device-scale-factor=2", `--user-data-dir=${join(directory, "profile")}`, "--virtual-time-budget=60000", "--dump-dom",
      `file://${join(directory, "page.html")}`], { stdout: "pipe", stderr: "ignore" });
    const dom = await new Response(process.stdout).text();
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
export const browserWidths = (cases: Measured[], faces = upstreamFaces) => inBrowser<Measured[], number[]>(cases, `
  for (const c of input) await load(c.font, c.text);
  await document.fonts.ready;
  const context = document.createElement("canvas").getContext("2d");
  return input.map(c => { context.font = c.font; context.textRendering = "optimizeLegibility"; return context.measureText(c.text).width; });
`, faces);

export const familyIds: Record<string, number> = FONT_FAMILY;
