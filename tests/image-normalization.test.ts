import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadImage } from "@napi-rs/canvas";
import { DEFAULT_IMAGE_OPTIONS } from "@excalidraw/excalidraw/appState";
import { prepareImageFile, prepareImagePath } from "../engine/image-normalization";
import { createNativeCanvas, type BinaryFiles } from "../engine/upstream";

// Actual private App.initializeImage, including its real resizeImageFile call.
// Browser IO is hosted only in this child; process-wide DOM state cannot leak.
const oracle = String.raw`
import { parseHTML, DOMParser } from "linkedom";
import { Image as NativeImage, loadImage } from "@napi-rs/canvas";
import App from "@excalidraw/excalidraw/components/App";
import { DEFAULT_UI_OPTIONS, DEFAULT_IMAGE_OPTIONS } from "@excalidraw/excalidraw/appState";
import { normalizeFile } from "@excalidraw/excalidraw/data/blob";
import { createNativeCanvas, renderEnvironment, newImageElement } from "./engine/upstream";
const cases = JSON.parse(await Bun.stdin.text());
const { document, window } = parseHTML("<html><body></body></html>");
const urls = new Map(); let sequence = 0;
const urlApi = {
  createObjectURL(blob) { const url = 'blob:oracle-' + sequence++; urls.set(url, blob); return url; },
  revokeObjectURL(url) { urls.delete(url); },
};
Object.assign(globalThis.window, { URL: urlApi, crypto: globalThis.crypto });
Object.assign(window, { innerWidth: 1280, innerHeight: 800 });
function image() {
  const value = new NativeImage();
  Object.defineProperty(value, Symbol.toStringTag, { value: 'HTMLImageElement' });
  const source = Object.getOwnPropertyDescriptor(NativeImage.prototype, 'src');
  Object.defineProperty(value, 'src', { get: () => '', set(url) {
    if (!urls.has(url)) { source.set.call(value, url); return; }
    const blob = urls.get(url);
    blob.arrayBuffer().then(bytes => source.set.call(value, Buffer.from(bytes)));
  }});
  return value;
}
const create = document.createElement.bind(document);
document.createElement = (name, ...args) => {
  if (name === 'img') return image();
  if (name !== 'canvas') return create(name, ...args);
  const canvas = createNativeCanvas();
  Object.defineProperty(canvas, Symbol.toStringTag, { value: 'HTMLCanvasElement' });
  const toBlob = canvas.toBlob.bind(canvas);
  canvas.toBlob = (callback, type, quality) => toBlob(callback, ['image/png','image/jpeg','image/webp','image/avif'].includes(type) ? type : 'image/png', quality);
  return canvas;
};
Object.assign(globalThis, { document, DOMParser, Image: image, FileReader: class {
  readAsDataURL(blob) { blob.arrayBuffer().then(bytes => { this.result = 'data:' + blob.type + ';base64,' + Buffer.from(bytes).toString('base64'); this.onload?.(); }); }
}});
const app = new App({ ownerDocument: document, renderEnvironment: renderEnvironment(), UIOptions: DEFAULT_UI_OPTIONS, imageOptions: DEFAULT_IMAGE_OPTIONS, detectScroll: false, handleKeyboardGlobally: false, isCollaborating: false, aiEnabled: false });
app.cursor.set = () => {};
const initialize = Reflect.get(app, 'initializeImage');
if (typeof initialize !== 'function') throw new Error('Upstream image initializer changed');
const output = [];
for (const input of cases) {
  app.files = input.existing ?? {};
  app.imageCache.clear();
  try {
    const file = new File([Buffer.from(input.bytes, 'base64')], input.name, { type: input.type });
    const element = await initialize(newImageElement({type:'image',x:0,y:0,width:100,height:100}), await normalizeFile(file));
    const stored = app.files[element.fileId], decoded = await loadImage(Buffer.from(stored.dataURL.split(',')[1], 'base64'));
    output.push({fileId:element.fileId,mimeType:stored.mimeType,dataURL:stored.dataURL,width:decoded.width,height:decoded.height});
  } catch (error) { output.push({ error: error.message }); }
}
console.log(JSON.stringify(output));
process.exit(0);
`;

type Fixture = { bytes: string; name: string; type: string; existing?: BinaryFiles };
// Tiny 2×2 red/blue images; the ICO fixtures cover both DIB and PNG payloads.
const formats = {
  bmp: { name: "fixture.bmp", type: "image/bmp", bytes: "Qk1GAAAAAAAAADYAAAAoAAAAAgAAAAIAAAABABgAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAD//wAAAAAAAP//AAAAAA==" },
  ico: { name: "fixture.ico", type: "image/x-icon", bytes: "AAABAAEAAgIAAAEAIABAAAAAFgAAACgAAAACAAAABAAAAAEAIAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAP///wAA/wAA////AAD/AAAAAAAAAAA=" },
  pngIco: { name: "png-payload.ico", type: "image/x-icon", bytes: "AAABAAEAAgIAAAEAIABrAAAAFgAAAIlQTkcNChoKAAAADUlIRFIAAAACAAAAAggGAAAAcrYNJAAAAAFzUkdCAK7OHOkAAAAEc0JJVAgICAh8CGSIAAAAFUlEQVQImWP4z8Dwn4Hh/38mBigAADPwA/9auxwaAAAAAElFTkSuQmCC" },
  gif: { name: "fixture.gif", type: "image/gif", bytes: "R0lGODlhAgACAPAAAP8AAAAA/yH5BAAAAAAALAAAAAACAAIAAAICRFwAOw==" },
  jfif: { name: "fixture.jfif", type: "image/jfif", bytes: "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAACAAIDAREAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACP/EABsQAAAHAQAAAAAAAAAAAAAAAAABAwUGNXSy/8QAFQEBAQAAAAAAAAAAAAAAAAAAAwn/xAAcEQAABwEBAAAAAAAAAAAAAAAAAgUHNnSzAwT/2gAMAwEAAhEDEQA/AAPIb9y2LdmKNNhB0ap58SAHEmCtZ76nH//Z" },
  avif: { name: "fixture.avif", type: "image/avif", bytes: "AAAAHGZ0eXBhdmlmAAAAAG1pZjFhdmlmbWlhZgAAAXBtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAADRpbG9jAAAAAERAAAIAAQAAAAABlAABAAAAAAAAACsAAgAAAAABvwABAAAAAAAAABQAAAA4aWluZgAAAAAAAgAAABVpbmZlAgAAAAABAABhdjAxAAAAABVpbmZlAgAAAAACAABhdjAxAAAAAA5waXRtAAAAAAABAAAAr2lwcnAAAACKaXBjbwAAAAxhdjFDgQAMAAAAABRpc3BlAAAAAAAAAAIAAAACAAAAEHBpeGkAAAAAAwgICAAAAAxhdjFDgQAcAAAAAA5waXhpAAAAAAEIAAAAOGF1eEMAAAAAdXJuOm1wZWc6bXBlZ0I6Y2ljcDpzeXN0ZW1zOmF1eGlsaWFyeTphbHBoYQAAAAAdaXBtYQAAAAAAAAACAAEDgQIDAAIEhAIFhgAAABppcmVmAAAAAAAAAA5hdXhsAAIAAQABAAAAR21kYXQSAAoIGAA2iAhoNCAyHRlHh4Yhh5555oVAAP9cLs57DNXeRVM0c3F+4ftgEgAKBBgANhUyChgAKKEAAiEbo2A=" },
} satisfies Record<string, Fixture>;

function png(width: number, height: number) {
  const canvas = createNativeCanvas(width, height), context = canvas.getContext("2d");
  context.fillStyle = "#bf2457"; context.fillRect(0, 0, width / 2, height);
  context.fillStyle = "#1573bc80"; context.fillRect(width / 2, 0, width / 2, height);
  return canvas.toBuffer("image/png");
}
function noise(width: number, height: number) {
  const canvas = createNativeCanvas(width, height), context = canvas.getContext("2d"), pixels = context.createImageData(width, height);
  let state = 1;
  for (let i = 0; i < pixels.data.length; i++) { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; pixels.data[i] = state >>> 24; }
  context.putImageData(pixels, 0, 0);
  return canvas.toBuffer("image/png");
}
function orientedJpeg() {
  const canvas = createNativeCanvas(2000, 1000);
  canvas.getContext("2d").fillStyle = "#1573bc"; canvas.getContext("2d").fillRect(0, 0, 2000, 1000);
  const bytes = canvas.toBuffer("image/jpeg");
  const exif = Buffer.from("ffe100224578696600004d4d002a00000008000101120003000000010006000000000000", "hex");
  return Buffer.concat([bytes.subarray(0, 2), exif, bytes.subarray(2)]);
}
function fixture(bytes: Buffer | string, name: string, type: string): Fixture {
  return { bytes: Buffer.from(bytes).toString("base64"), name, type };
}
async function sourceResults(cases: Fixture[]) {
  const child = Bun.spawn([process.execPath, "-e", oracle], { cwd: fileURLToPath(new URL("../", import.meta.url)), env: process.env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  child.stdin.write(JSON.stringify(cases)); child.stdin.end();
  const [status, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
  return JSON.parse(stdout) as ({ fileId: string; mimeType: string; dataURL: string; width: number; height: number } | { error: string })[];
}
function file(input: Fixture) { return new File([Buffer.from(input.bytes, "base64")], input.name, { type: input.type }); }
function stable(result: Awaited<ReturnType<typeof prepareImageFile>>) {
  return { fileId: result.fileId, mimeType: result.file.mimeType, dataURL: result.file.dataURL, width: result.width, height: result.height };
}

test("normalization matches actual App MIME detection, SHA-1 identity, raster resize and SVG policy", async () => {
  const cases = [
    fixture(png(16, 8), "misleading.jpg", "image/jpeg"),
    fixture(png(2000, 1000), "large.png", "image/png"),
    fixture(png(3, 1440), "boundary.png", "image/png"),
    fixture('<svg viewBox="0 0 120 60" width="100%" height="auto"><rect width="120" height="60" fill="red"/></svg>', "responsive.svg", "image/svg+xml"),
    fixture('<svg><rect width="50" height="50" fill="blue"/></svg>', "default.svg", "image/svg+xml"),
    fixture(orientedJpeg(), "rotated.jpg", "image/jpeg"),
    fixture(noise(2200, 600), "compressible-by-resize.png", "image/png"),
  ];
  const expected = await sourceResults(cases);
  const actual = await Promise.all(cases.map(input => prepareImageFile(file(input))));
  expect<unknown>(actual.map(stable)).toEqual(expected);
  expect(actual[0]!.file.mimeType).toBe("image/png");
  expect(actual[0]!.bytes).toEqual(Buffer.from(cases[0]!.bytes, "base64"));
  expect([actual[1]!.width, actual[1]!.height]).toEqual([1440, 720]);
  expect(String(actual[1]!.fileId)).toBe(createHash("sha1").update(Buffer.from(cases[1]!.bytes, "base64")).digest("hex"));
  expect(actual[1]!.bytes).not.toEqual(Buffer.from(cases[1]!.bytes, "base64"));
  const normalized = await loadImage(actual[1]!.bytes), canvas = createNativeCanvas(1440, 720);
  canvas.getContext("2d").drawImage(normalized, 0, 0);
  expect([...canvas.getContext("2d").getImageData(100, 100, 1, 1).data]).toEqual([191, 36, 87, 255]);
  expect([...canvas.getContext("2d").getImageData(1300, 100, 1, 1).data]).toEqual([22, 116, 187, 128]);
  expect([actual[5]!.width, actual[5]!.height]).toEqual([720, 1440]);
  expect(Buffer.from(cases[6]!.bytes, "base64").length).toBeGreaterThan(DEFAULT_IMAGE_OPTIONS.maxFileSizeBytes);
  expect(actual[6]!.bytes.length).toBeLessThanOrEqual(DEFAULT_IMAGE_OPTIONS.maxFileSizeBytes);
  expect(typeof document).toBe("undefined");
});

test("existing binary refs remain untouched and are reused exactly as source does", async () => {
  const input = fixture(png(2000, 1000), "large.png", "image/png");
  const first = await prepareImageFile(file(input));
  const existing: BinaryFiles = { [first.fileId]: { ...first.file, dataURL: `data:image/png;base64,${png(7, 5).toString("base64")}` as BinaryFiles[string]["dataURL"], created: 123, version: 9 } };
  const before = structuredClone(existing);
  input.existing = existing;
  const [expected] = await sourceResults([input]);
  const actual = await prepareImageFile(file(input), existing);
  expect<unknown>(stable(actual)).toEqual(expected!);
  expect(actual.file).toBe(existing[first.fileId]!);
  expect(existing).toEqual(before);
  expect([actual.width, actual.height]).toEqual([7, 5]);
});

test("source post-resize size limit rejects oversized SVG and uncompressible raster; corrupt files never prepare", async () => {
  const svg = `<svg width="1" height="1"><!--${"x".repeat(DEFAULT_IMAGE_OPTIONS.maxFileSizeBytes)}--></svg>`;
  await expect(prepareImageFile(new File([svg], "large.svg", { type: "image/svg+xml" }))).rejects.toMatchObject({ code: "FILE_TOO_BIG" });
  const bytes = noise(1441, 1441);
  expect(bytes.length).toBeGreaterThan(DEFAULT_IMAGE_OPTIONS.maxFileSizeBytes);
  await expect(prepareImageFile(new File([new Uint8Array(bytes)], "noise.png", { type: "image/png" }))).rejects.toMatchObject({ code: "FILE_TOO_BIG" });
  const rejected = await sourceResults([fixture(svg, "large.svg", "image/svg+xml"), fixture(bytes, "noise.png", "image/png")]);
  expect(rejected).toEqual([{ error: "File is too big. Maximum allowed size is 4MB." }, { error: "File is too big. Maximum allowed size is 4MB." }]);
  await expect(prepareImageFile(new File(["broken"], "bad.png", { type: "image/png" }))).rejects.toMatchObject({ code: "INVALID_IMAGE" });
  await expect(prepareImageFile(new File(["not image"], "bad.txt", { type: "text/plain" }))).rejects.toMatchObject({ code: "INVALID_IMAGE" });
});


test("remaining source image formats match actual App without format conversion", async () => {
  const cases = Object.values(formats), expected = await sourceResults(cases);
  const prepared = await Promise.all(cases.map(input => prepareImageFile(file(input))));
  expect<unknown>(prepared.map(stable)).toEqual(expected);
  expect(prepared.every(image => image.width === 2 && image.height === 2)).toBe(true);
  expect(prepared.map(image => image.bytes.toString("base64"))).toEqual(cases.map(input => input.bytes));
});

test("image paths use source MIME names for BMP, JFIF and JPEG aliases", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cutboard-image-path-"));
  try {
    for (const [name, input, mimeType] of [["test.BMP", formats.bmp, "image/bmp"], ["test.JFIF", formats.jfif, "image/jpeg"], ["test.JPEG", formats.jfif, "image/jpeg"]] as const) {
      const path = join(directory, name), bytes = Buffer.from(input.bytes, "base64");
      await writeFile(path, bytes);
      const prepared = await prepareImagePath(path);
      expect([prepared.width, prepared.height, prepared.file.mimeType]).toEqual([2, 2, mimeType]);
      expect(prepared.bytes).toEqual(bytes);
      expect(String(prepared.fileId)).toBe(createHash("sha1").update(bytes).digest("hex"));
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("AVIF data URLs load, insert, snapshot and export without crashing the document engine", async () => {
  const script = String.raw`
import { DocumentStore } from "./engine/document";
import { createNativeCanvas, renderEnvironment } from "./engine/upstream";
import { loadImage } from "@napi-rs/canvas";
const data = await Bun.stdin.text(), dataURL = 'data:image/avif;base64,' + data;
const nativeImage = renderEnvironment().createImage(); let loads = 0;
await new Promise((resolve, reject) => { nativeImage.onload = () => { loads++; resolve(); }; nativeImage.onerror = reject; nativeImage.src = dataURL; });
const store = new DocumentStore();
const inserted = await store.execute('paste_image', { data, mimeType: 'image/avif', x: 0, y: 0, width: 2 });
const snapshot = await store.snapshot(), stored = store.document.files[inserted.fileId];
const svg = await store.execute('export_file', { format: 'svg' }), png = await store.execute('export_file', { format: 'png' });
const exported = await loadImage(Buffer.from(png.data, 'base64')), canvas = createNativeCanvas(exported.width, exported.height);
canvas.getContext('2d').drawImage(exported, 0, 0);
const pixels = [...canvas.getContext('2d').getImageData((exported.width - 2) / 2, (exported.height - 2) / 2, 2, 2).data];
await store.execute('undo'); const undone = store.document.elements.filter(element => !element.isDeleted).length;
await store.execute('redo'); const redone = (await store.snapshot()).layers.length;
console.log(JSON.stringify({ loads, getter: nativeImage.src === dataURL, size: [nativeImage.naturalWidth, nativeImage.naturalHeight], layers: snapshot.layers.length, pngLayer: snapshot.layers[0].svg.includes('data:image/png;base64,'), originalBytes: stored.dataURL === dataURL, svg: svg.data.includes('<image'), pixels, undone, redone }));
process.exit(0);
`;
  const child = Bun.spawn([process.execPath, "-e", script], { cwd: fileURLToPath(new URL("../", import.meta.url)), env: process.env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  child.stdin.write(formats.avif.bytes); child.stdin.end();
  const [status, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
  expect(JSON.parse(stdout)).toEqual({ loads: 1, getter: true, size: [2, 2], layers: 1, pngLayer: true, originalBytes: true, svg: true, pixels: [149, 22, 151, 255, 104, 0, 106, 255, 149, 22, 151, 255, 104, 0, 106, 255], undone: 0, redone: 1 });
});
