import { expect, test } from "bun:test";
import { copyFile, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { loadImage } from "@napi-rs/canvas";
import { FRAME_STYLE, toBrandedType } from "@excalidraw/common";
import { z } from "zod";
import { projectRoot } from "../agent/client";
import { chromiumExecutable, chromiumScratchDirectory } from "../oracle/chromium";
import { drawFrameLabel, layoutFrameLabel } from "../engine/frame-labels";
import { SceneHitTest } from "../engine/hit";
import { frameLabelLayerId, renderLayers } from "../engine/render";
import { convertToExcalidrawElements, createNativeCanvas, createVectorCanvas, getDefaultAppState, newEmbeddableElement, newFrameElement, type AppState } from "../engine/upstream";

function state(zoom = 1): AppState {
  return { ...getDefaultAppState(), width: 800, height: 600, offsetLeft: 0, offsetTop: 0, zoom: { value: toBrandedType<AppState["zoom"]["value"]>(zoom) } };
}
const editorInterface = { formFactor: "desktop", desktopUIMode: "full", userAgent: { isMobileDevice: false, platform: "unknown" }, isTouchScreen: false, canFitSidebar: true, isLandscape: true } as const;

test("frame title layout and source hit queries share constant screen bounds at every zoom", () => {
  const frame = newFrameElement({ x: 100, y: 200, width: 200, height: 120, name: "Roadmap" });
  for (const zoom of [0.25, 1, 4]) {
    const appState = state(zoom), label = layoutFrameLabel(frame, appState)!;
    expect(label.screenHeight).toBe(17.5); expect(label.bounds.height * zoom).toBe(17.5);
    expect((frame.y - label.bounds.y - label.bounds.height) * zoom).toBe(FRAME_STYLE.nameOffsetY);
    const point = { x: frame.x + 4 / zoom, y: frame.y - (FRAME_STYLE.nameOffsetY + 8.75) / zoom };
    expect(new SceneHitTest([frame], appState, { editorInterface }).getElementAtPosition(point.x, point.y)).toBeNull();
    expect(new SceneHitTest([frame], appState, { editorInterface, frameNameBounds: element => layoutFrameLabel(element, appState)?.bounds ?? null }).getElementAtPosition(point.x, point.y)?.id).toBe(frame.id);
  }
  expect(layoutFrameLabel(frame, { ...state(), frameRendering: { ...state().frameRendering, name: false } })).toBeNull();
  const empty = layoutFrameLabel({ ...frame, name: " \n\t " }, state())!;
  expect(empty.bounds.height).toBe(0); expect(empty.bounds.width).toBe(0);
  expect(layoutFrameLabel({ ...frame, name: "  A   title\nwith\ttabs  " }, state())!.text).toBe("A title with tabs");
  expect(layoutFrameLabel({ ...frame, name: null }, state())!.text).toBe("Frame");
  const focused = layoutFrameLabel({ ...frame, width: 20 }, { ...state(), searchMatches: { focusedId: frame.id, matches: [{ id: frame.id, focus: true, matchedLines: [] }] } })!;
  expect(focused.displayText).toBe("Roadmap"); expect(focused.bounds.width).toBeGreaterThan(20);
  expect(layoutFrameLabel(frame, { ...state(), theme: "dark" })!.color).toBe(FRAME_STYLE.nameColorDarkTheme);
  const combined = layoutFrameLabel({ ...frame, width: 25, name: "e\u0301e\u0301e\u0301e\u0301" }, state())!;
  expect(combined.displayText).not.toMatch(/e\u2026/); expect(combined.displayText).not.toContain("...");
});

test("vector title glyphs stay screen-sized through zoom and remain inside their measured clip", async () => {
  let reference: Uint8ClampedArray | undefined;
  for (const zoom of [0.25, 1, 4]) {
    const frame = newFrameElement({ x: 20 / zoom, y: 60 / zoom, width: 45 / zoom, height: 100 / zoom, name: "Long frame title" });
    const label = layoutFrameLabel(frame, state(zoom))!, canvas = createVectorCanvas(100, 90), context = canvas.getContext("2d");
    context.scale(zoom, zoom); drawFrameLabel(context, label);
    const svg = canvas.getContent().toString(); expect(svg).not.toContain("<text");
    const pixels = createNativeCanvas(100, 90), image = await loadImage(Buffer.from(svg)); pixels.getContext("2d").drawImage(image, 0, 0);
    const data = pixels.getContext("2d").getImageData(0, 0, 100, 90).data;
    if (reference) expect(data).toEqual(reference); else reference = data;
    let escaped = false;
    for (let y = 0; y < 90; y++) for (let x = 0; x < 100; x++) if (data[(y * 100 + x) * 4 + 3] && !(x >= 20 && x < 65 && y >= 39 && y < 57)) escaped = true;
    expect(escaped).toBe(false);
  }
});

test("renderer titles overlay shapes and embeds with collision-free IDs while zoom reuses canvas layers", async () => {
  const occupiedTitleId = frameLabelLayerId("frame", new Set());
  const elements = convertToExcalidrawElements([
    { id: "frame", type: "frame", x: 50, y: 100, width: 200, height: 140, name: "Roadmap", children: [] },
    { id: occupiedTitleId, type: "rectangle", x: 40, y: 65, width: 250, height: 40, backgroundColor: "#ff0000", fillStyle: "solid", strokeColor: "transparent", roughness: 0 },
    { ...newEmbeddableElement({ type: "embeddable", x: 45, y: 65, width: 100, height: 40, link: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" }), id: "embed" },
  ], { regenerateIds: false });
  const titleId = frameLabelLayerId("frame", new Set(elements.map(element => element.id)));
  const layers = await renderLayers(elements, state(), {}), title = layers.at(-1)!;
  expect(title.id).toBe(titleId); expect(titleId).not.toBe(occupiedTitleId);
  expect(layers.map(layer => layer.id)).toEqual(["frame", occupiedTitleId, "embed", titleId]);
  expect(new Set(layers.map(layer => layer.id)).size).toBe(layers.length);
  const painted = createNativeCanvas(400, 300), context = painted.getContext("2d");
  context.fillStyle = "white"; context.fillRect(0, 0, 400, 300);
  for (const layer of layers.slice(0, -1)) context.drawImage(await loadImage(Buffer.from(layer.svg)), layer.x, layer.y);
  const before = context.getImageData(0, 0, 400, 300).data;
  context.drawImage(await loadImage(Buffer.from(title.svg)), title.x, title.y);
  const after = context.getImageData(0, 0, 400, 300).data;
  let visibleTitleInk = false;
  for (let offset = 0; offset < after.length; offset += 4) if (after[offset] === 153 && after[offset + 1] === 153 && after[offset + 2] === 153 && before[offset] !== 153) visibleTitleInk = true;
  expect(visibleTitleInk).toBe(true);
  const zoomed = await renderLayers(elements, state(0.25), {});
  expect(zoomed[0]).not.toBe(layers[0]); expect(zoomed[1]).toBe(layers[1]); expect(zoomed[2]).toBe(layers[2]);
  expect(zoomed.at(-1)!.id).toBe(titleId); expect(zoomed.at(-1)!.version).not.toBe(title.version);
  expect((await renderLayers(elements, { ...state(), frameRendering: { ...state().frameRendering, name: false } }, {})).map(layer => layer.id)).toEqual(["frame", occupiedTitleId, "embed"]);
});

test.skipIf(!chromiumExecutable())("offline Chromium frame-title boxes and glyph placement agree with native vectors", async () => {
  const directory = await chromiumScratchDirectory(chromiumExecutable()!, "cutboard-frame-browser-");
  const cases = [
    { text: "Roadmap", width: 200, zoom: 0.25 },
    { text: "Hello WWW iii AV To fi ffi", width: 500, zoom: 1 },
    { text: "  A   title\nwith\ttabs  ", width: 300, zoom: 1 },
    { text: "Long frame title", width: 30, zoom: 1 },
    { text: "Roadmap", width: 5, zoom: 1 },
    { text: "Roadmap", width: 15, zoom: 1 },
    { text: "", width: 200, zoom: 1 },
  ];
  try {
    const html = join(directory, "probe.html"), screenshot = join(directory, "browser.png");
    const fontPath = join(directory, "probe.ttf");
    await copyFile(join(projectRoot, "assets/fonts/font-10.ttf"), fontPath);
    const fontUrl = pathToFileURL(fontPath).toString();
    await writeFile(html, `<!doctype html><style>body{margin:0;background:white}</style><pre id="output" hidden>pending</pre><script>(async()=>{const font=new FontFace('Assistant',${JSON.stringify(`url(${fontUrl})`)});await font.load();document.fonts.add(font);const result=${JSON.stringify(cases)}.map((item,index)=>{const node=document.createElement('div');node.textContent=item.text;Object.assign(node.style,{position:'absolute',left:'20px',top:30+index*40+'px',fontFamily:'Assistant',fontSize:'14px',lineHeight:'1.25',width:'max-content',maxWidth:item.width*item.zoom+'px',whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis',color:'#999999'});document.body.appendChild(node);const box=node.getBoundingClientRect();const marker=document.createElement('span');Object.assign(marker.style,{display:'inline-block',width:'0px',height:'0px'});node.appendChild(marker);return{width:box.width,height:box.height,baseline:marker.getBoundingClientRect().top-box.top}});document.getElementById('output').textContent=JSON.stringify(result)})().catch(error=>document.getElementById('output').textContent=String(error))</script>`);
    const browser = Bun.spawn([chromiumExecutable()!, "--headless", "--disable-gpu", "--no-sandbox", `--user-data-dir=${join(directory, "profile")}`, "--allow-file-access-from-files", "--force-device-scale-factor=1", "--hide-scrollbars", "--window-size=800,600", `--screenshot=${screenshot}`, "--virtual-time-budget=5000", "--dump-dom", pathToFileURL(html).toString()], { stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, code] = await Promise.all([new Response(browser.stdout).text(), new Response(browser.stderr).text(), browser.exited]);
    if (code !== 0) throw new Error(stderr);
    const reference = z.array(z.object({ width: z.number(), height: z.number(), baseline: z.number() })).parse(JSON.parse(stdout.match(/<pre id="output" hidden="">([^<]+)<\/pre>/)?.[1] ?? "null"));
    const actual = createNativeCanvas(800, 600), context = actual.getContext("2d"); context.fillStyle = "white"; context.fillRect(0, 0, 800, 600);
    for (const [index, item] of cases.entries()) {
      const top = 30 + index * 40, frame = { ...newFrameElement({ x: 20 / item.zoom, y: (top + (item.text ? 17.5 : 0) + 3) / item.zoom, width: item.width, height: 100 }), name: item.text };
      const label = layoutFrameLabel(frame, state(item.zoom))!, expected = reference[index]!;
      expect(Math.abs(label.screenWidth - expected.width)).toBeLessThanOrEqual(1 / 32);
      expect(label.screenHeight).toBe(expected.height); if (label.screenHeight) expect(label.baseline).toBe(expected.baseline);
      context.save(); context.scale(item.zoom, item.zoom); drawFrameLabel(context, label); context.restore();
    }
    const expected = createNativeCanvas(800, 600); expected.getContext("2d").drawImage(await loadImage(await readFile(screenshot)), 0, 0);
    const wanted = expected.getContext("2d").getImageData(0, 0, 800, 600).data, drawn = context.getImageData(0, 0, 800, 600).data;
    const inkBounds = (data: Uint8ClampedArray, top: number) => {
      const bounds = { left: 800, top: 600, right: -1, bottom: -1 };
      for (let y = top; y < top + 20; y++) for (let x = 20; x < 400; x++) if (data[(y * 800 + x) * 4]! < 240) {
        bounds.left = Math.min(bounds.left, x); bounds.top = Math.min(bounds.top, y); bounds.right = Math.max(bounds.right, x); bounds.bottom = Math.max(bounds.bottom, y);
      }
      return bounds;
    };
    for (const [index] of cases.entries()) {
      const source = inkBounds(wanted, 30 + index * 40), native = inkBounds(drawn, 30 + index * 40);
      for (const edge of ["left", "top", "right", "bottom"] as const) expect(Math.abs(native[edge] - source[edge])).toBeLessThanOrEqual(1);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 30_000);
