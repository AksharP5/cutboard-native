/**
 * Draws random scenes with upstream's own renderer and with `app/render`, and compares the pictures.
 *
 *   bun oracle/render-pixels.ts <out dir> <case count> [name filter]     BROWSER=1 to draw upstream's in Chromium, not with Skia
 *   bun oracle/render-pixels.ts fixture     writes `app/render/fixtures/pictures.json`
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { loadImage } from "@napi-rs/canvas";
import { arrayToMap } from "@excalidraw/common";
import { getDefaultAppState } from "@excalidraw/excalidraw/appState";
import { renderStaticScene } from "@excalidraw/excalidraw/renderer/staticScene";
import { rough } from "@excalidraw/sloppy";
import { isElementInViewport, updateImageCache } from "@excalidraw/element";

import { createNativeCanvas, renderEnvironment } from "../engine/upstream";
import { rng, writeFixture } from "./fixture";
import { inBrowser, upstreamFaces } from "./typeface-browser";
import { overlayCases } from "./render-overlay";
import { randomScene, sceneMaker } from "./render-scene";

const isFixture = process.argv[2] === "fixture";
const out = isFixture ? "" : resolve(process.argv[2]!);
const count = isFixture ? 10 : Number(process.argv[3] ?? 20);
const filter = process.argv[4] ?? "";
const environment = renderEnvironment();

type View = {
  dpr: number; theme: "light" | "dark"; zoom: number; scrollX: number; scrollY: number; width: number; height: number; grid: boolean;
  background: string; overlay?: Record<string, unknown>;
};
const cases: { name: string; doc: any; view: View }[] = [];
/** Fixtures show less of the scenes to stay small. */
const [W, H] = isFixture ? [320, 240] : [640, 480];
const base: View = { dpr: 1, theme: "light", zoom: 1, scrollX: W / 2, scrollY: H / 2, width: W, height: H, grid: false, background: "#ffffff" };
const push = (name: string, scene: { elements: any[]; files: any }, view: Partial<View> = {}) => {
  if (name.includes(filter)) cases.push({ name, doc: { type: "excalidraw", version: 2, source: "x", appState: {}, ...scene }, view: { ...base, ...view } });
};

{
  const only = (seed: number, n: number, build: (m: ReturnType<typeof sceneMaker>) => void) => {
    const m = sceneMaker(rng(seed), { opacity: false, links: false });
    for (let i = 0; i < n; i++) build(m);
    return { elements: m.elements, files: m.files };
  };
  push("text", only(1, 14, (m) => m.add(m.text({ angle: 0 }))));
  push("text turned", only(2, 10, (m) => m.add(m.text())));
  push("text zoomed", only(3, 14, (m) => m.add(m.text({ angle: 0 }))), { zoom: 2.3 });
  push("labels", only(4, 7, (m) => m.labelled("rectangle", { angle: 0 })));
  push("arrows with labels", only(5, 5, (m) => m.labelled("arrow")));
  push("sticky notes", only(6, 6, (m) => m.labelled("stickynote", { angle: 0, backgroundColor: "#ffdf6b", created: 1700000000000 })));
  push("sticky notes dark", only(6, 6, (m) => m.labelled("stickynote", { angle: 0, backgroundColor: "#ffdf6b" })), { theme: "dark" });
  push("images", only(7, 10, (m) => m.image()));
  push("images dark", only(8, 10, (m) => m.image({ angle: 0 })), { theme: "dark" });
  push("frames", only(9, 4, (m) => m.frame()));
  push("frames zoomed", only(9, 4, (m) => m.frame()), { zoom: 0.55, theme: "dark" });
  push("ink", only(10, 14, (m) => m.shape("freedraw")));
  push("shapes", only(11, 14, (m) => m.shape("rectangle")));
  push("ellipses", only(12, 14, (m) => m.shape("ellipse")));
  push("lines", only(13, 14, (m) => m.shape("line")));
  push("arrows", only(14, 14, (m) => m.shape("arrow")));
  push("embeds", only(15, 6, (m) => m.shape("embeddable", { width: 200, height: 120, link: "https://example.com/some/embed" })));
  push("grid", { elements: [], files: {} }, { grid: true, scrollX: 7, scrollY: 13.4 });
  push("grid zoomed", { elements: [], files: {} }, { grid: true, scrollX: 7, scrollY: 13.4, zoom: 1.37, dpr: 2 });
  push("grid far", { elements: [], files: {} }, { grid: true, scrollX: 7, scrollY: 13.4, zoom: 0.4, theme: "dark" });
}
for (const { name, scene, view } of overlayCases(W, H)) push(name, scene, view);
for (let i = 0; i < count; i++) {
  const r = rng(9000 + i);
  push(`scene ${i}`, randomScene(r, r.int(6, 24)), {
    dpr: isFixture && i > 1 ? 1 : r.pick([1, 1, 2]), theme: r.pick(["light", "dark"]), zoom: r.pick([1, 1, 0.5, 0.83, 1.5, 2.4]), scrollX: W * r.range(0.2, 0.6), scrollY: H * r.range(0.2, 0.6),
    background: r.pick(["#ffffff", "#ffffff", "#fdf8f6"]),
  });
}
async function drawUpstream(doc: any, view: View) {
  const imageCache = new Map();
  await updateImageCache({ fileIds: Object.keys(doc.files) as any, files: doc.files, imageCache, createImage: environment.createImage } as any);
  const canvas = createNativeCanvas(Math.floor(view.width * view.dpr), Math.floor(view.height * view.dpr));
  const target = canvas as unknown as HTMLCanvasElement;
  const appState: any = {
    ...getDefaultAppState(), theme: view.theme, zoom: { value: view.zoom }, scrollX: view.scrollX, scrollY: view.scrollY, width: view.width,
    height: view.height, offsetLeft: 0, offsetTop: 0, viewBackgroundColor: view.background, gridModeEnabled: view.grid,
  };
  const map: any = arrayToMap(doc.elements);
  renderStaticScene({
    canvas: target, rc: rough.canvas(target), elementsMap: map, allElementsMap: map,
    visibleElements: doc.elements.filter((e: any) => isElementInViewport(e, view.width, view.height, appState, map)),
    scale: view.dpr, appState,
    renderConfig: {
      canvasBackgroundColor: view.background, scale: view.dpr, renderEnvironment: environment, imageCache, renderGrid: view.grid,
      isExporting: false, embedsValidationStatus: new Map(), elementsPendingErasure: new Set(), pendingFlowchartNodes: null, theme: view.theme,
    },
  } as any);
  return canvas;
}

const systemFonts = [resolve(import.meta.dir, "../upstream/excalidraw/scripts/woff2/assets/LiberationSans-Regular-2048.ttf")];
/** Upstream leaves Helvetica to the system. Here as in the app that is Liberation Sans. */
const faces = [...upstreamFaces, ...upstreamFaces.filter((face) => face.family === "Liberation Sans").map((face) => ({ ...face, family: "Helvetica" }))];

/** The pictures of all cases by upstream's renderer in headless Chromium. */
async function drawInBrowser(): Promise<Uint8Array[]> {
  const built = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "render-browser-page.ts")], target: "browser", format: "iife", tsconfig: resolve(import.meta.dir, "tsconfig.json"),
    define: { "import.meta.env": "{}", "process.env.NODE_ENV": '"production"' },
  });
  const directory = mkdtempSync(`${tmpdir()}/render-page-`);
  try {
    writeFileSync(`${directory}/page.js`, await built.outputs[0]!.text());
    const pictures = await inBrowser<unknown, string[]>(cases, `
      await new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "file://${directory}/page.js"; script.onload = resolve; script.onerror = reject;
        document.head.append(script);
      });
      return await globalThis.drawCases(input);`, faces, systemFonts);
    return pictures.map((picture) => Buffer.from(picture, "base64"));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

if (isFixture) {
  const pictures = await drawInBrowser();
  writeFixture("render", "pictures", cases.map((c, i) => ({ ...c, picture: Buffer.from(pictures[i]!).toString("base64") })));
  process.exit(0);
}

mkdirSync(out, { recursive: true });
writeFileSync(`${out}/cases.json`, JSON.stringify(cases));

const tool = resolve(import.meta.dir, "../../../render/bl");
const run = Bun.spawnSync([tool, "run", "--release", "app/render_dev", "--", `${out}/cases.json`, out], { stdout: "inherit", stderr: "inherit" });
if (run.exitCode) process.exit(run.exitCode);

const browser = process.env.BROWSER ? await drawInBrowser() : null;
const summary: [string, number, number, number][] = [];
for (const [index, { name, doc, view }] of cases.entries()) {
  const canvas = browser
    ? await (async () => {
        const image = await loadImage(browser[index]!);
        const canvas = createNativeCanvas(image.width, image.height);
        canvas.getContext("2d").drawImage(image, 0, 0);
        return canvas;
      })()
    : await drawUpstream(doc, view);
  const { width, height } = canvas;
  const context = canvas.getContext("2d");
  const theirs = context.getImageData(0, 0, width, height);
  const ours = readFileSync(`${out}/${index}.rgba`);
  if (ours.length !== theirs.data.length) throw new Error(`${name}: ${ours.length} bytes for ${width} x ${height}`);
  const sheet = createNativeCanvas(width * 3, height);
  const paper = sheet.getContext("2d");
  const diff = context.createImageData(width, height);
  const mine = context.createImageData(width, height);
  mine.data.set(ours);
  let sum = 0, over = 0, worst = 0;
  for (let i = 0; i < ours.length; i += 4) {
    let d = 0;
    for (let k = 0; k < 3; k++) d = Math.max(d, Math.abs(ours[i + k]! - theirs.data[i + k]!));
    sum += d;
    if (d > 48) over++;
    worst = Math.max(worst, d);
    diff.data.set([255 - d, 255 - d, 255 - d, 255], i);
  }
  paper.putImageData(theirs, 0, 0);
  paper.putImageData(mine, width, 0);
  paper.putImageData(diff, width * 2, 0);
  writeFileSync(`${out}/${index}.png`, sheet.toBuffer("image/png"));
  summary.push([`${index} ${name}`, sum / (ours.length / 4), over, worst]);
}
summary.sort((a, b) => b[2] - a[2]);
for (const [name, mean, over, worst] of summary) console.log(`${name.padEnd(28)} mean ${mean.toFixed(3)}  over48 ${over}  worst ${worst}`);
