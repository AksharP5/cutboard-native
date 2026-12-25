import { expect, test } from "bun:test";
import { copyFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createCanvas, GlobalFonts, loadImage, SvgExportFlag } from "@napi-rs/canvas";
import { z } from "zod";
import { applyBrowserTextBehavior } from "../engine/text.ts";
import { projectRoot } from "../agent/client.ts";
import { chromiumExecutable, chromiumScratchDirectory } from "../oracle/chromium.ts";

const font = "Cutboard text regression";
GlobalFonts.registerFromPath(join(projectRoot, "assets/fonts/font-9.ttf"), font);
const phrase = "Hello WWW iii AV To fi ffi";

test("default canvas kerning matches recorded Chromium word-shaping advances", () => {
  const context = applyBrowserTextBehavior(createCanvas(1, 1).getContext("2d"));
  context.font = `20px "${font}"`;
  // Chromium 154, same generated font bytes, fontKerning:auto; explicit normal
  // instead measures 218.92578125 and reproduces the unadapted backend bug.
  expect(context.measureText(phrase).width).toBeCloseTo(220.390625, 2);
  expect(context.measureText("AV").width).toBeCloseTo(25.1953125, 2);
  expect(context.measureText("To").width).toBeCloseTo(21.123046875, 2);
  expect(context.measureText(" A").width).toBeCloseTo(18.896484375, 2);
  expect(context.measureText(" T").width).toBeCloseTo(17.7734375, 2);
  const plain = createCanvas(1, 1).getContext("2d"); plain.font = context.font;
  const mixed = "Hello עברית العربية world";
  expect(context.measureText(mixed)).toEqual(plain.measureText(mixed));
  context.direction = "rtl"; plain.direction = "rtl";
  expect(context.measureText(phrase)).toEqual(plain.measureText(phrase));
});

test.skipIf(!chromiumExecutable())("actual Chromium advances and vector glyph positions agree", async () => {
  const directory = await chromiumScratchDirectory(chromiumExecutable()!, "cutboard-browser-font-");
  try {
    const html = join(directory, "probe.html");
    const fontPath = join(directory, "probe.ttf");
    await copyFile(join(projectRoot, "assets/fonts/font-9.ttf"), fontPath);
    const texts = ["AV", "To", " A", " T", phrase];
    await writeFile(html, `<!doctype html><pre id="output">pending</pre><script>(async()=>{const font=new FontFace('Probe',${JSON.stringify(`url(${pathToFileURL(fontPath)})`)});await font.load();document.fonts.add(font);const canvas=document.createElement('canvas');canvas.width=1000;canvas.height=160;const context=canvas.getContext('2d');context.font='20px Probe';const probes=${JSON.stringify(texts)}.map(text=>({text,width:context.measureText(text).width,right:context.measureText(text).actualBoundingBoxRight}));context.font='80px Probe';const ink={};for(const method of ['fillText','strokeText']){context.clearRect(0,0,1000,160);context[method](${JSON.stringify(phrase)},20,120);const data=context.getImageData(0,0,1000,160).data;let right=0;for(let i=3;i<data.length;i+=4)if(data[i]>32)right=Math.max(right,((i-3)/4)%1000+1);ink[method]=right;}document.getElementById('output').textContent=JSON.stringify({probes,ink})})().catch(error=>document.getElementById('output').textContent=String(error))</script>`);
    const browser = Bun.spawn([chromiumExecutable()!, "--headless", "--disable-gpu", "--no-sandbox", `--user-data-dir=${join(directory, "profile")}`, "--allow-file-access-from-files", "--virtual-time-budget=5000", "--dump-dom", pathToFileURL(html).toString()], { stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, code] = await Promise.all([new Response(browser.stdout).text(), new Response(browser.stderr).text(), browser.exited]);
    if (code !== 0) throw new Error(stderr);
    const output = stdout.match(/<pre id="output">([^<]+)<\/pre>/)?.[1];
    const reference = z.object({ probes: z.array(z.object({ text: z.string(), width: z.number(), right: z.number() })), ink: z.object({ fillText: z.number(), strokeText: z.number() }) }).parse(JSON.parse(output ?? "null"));
    const context = applyBrowserTextBehavior(createCanvas(1, 1).getContext("2d")); context.font = `20px "${font}"`;
    for (const probe of reference.probes) {
      const metrics = context.measureText(probe.text);
      expect(metrics.width).toBeCloseTo(probe.width, 2);
      expect(metrics.actualBoundingBoxRight).toBeCloseTo(probe.right, 2);
    }

    for (const method of ["fillText", "strokeText"] as const) {
      const vector = createCanvas(1000, 160, SvgExportFlag.ConvertTextToPaths);
      const drawing = applyBrowserTextBehavior(vector.getContext("2d"));
      drawing.font = `80px "${font}"`; drawing.lineWidth = 1;
      drawing[method](phrase, 20, 120);
      const svg = vector.getContent();
      expect(svg.toString()).not.toContain("<text");
      const image = await loadImage(svg); const raster = createCanvas(1000, 160); const pixels = raster.getContext("2d"); pixels.drawImage(image, 0, 0);
      const data = pixels.getImageData(0, 0, 1000, 160).data; let right = 0;
      for (let offset = 3; offset < data.length; offset += 4) if (data[offset]! > 32) right = Math.max(right, ((offset - 3) / 4) % 1000 + 1);
      expect(Math.abs(right - reference.ink[method])).toBeLessThan(2);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 30_000);
