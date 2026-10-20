import { expect, test } from "bun:test";
import { loadImage } from "@napi-rs/canvas";
import type { SKRSContext2D } from "@napi-rs/canvas";
import { exportDocument, parseDocument } from "../engine/files";
import { renderLayers } from "../engine/render";
import { convertToExcalidrawElements, createNativeCanvas, createVectorCanvas, type FileId } from "../engine/upstream";
import { rasterizeSvg } from "./fixtures/render-svg";

function bitmap() {
  const canvas = createNativeCanvas(12, 8), context = canvas.getContext("2d");
  context.fillStyle = "#ff0000"; context.fillRect(0, 0, 4, 8);
  context.fillStyle = "rgba(0, 0, 255, 0.5)"; context.fillRect(4, 0, 4, 8);
  return canvas;
}

async function decode(bytes: Buffer) {
  const image = await loadImage(bytes);
  const canvas = createNativeCanvas(image.width, image.height);
  canvas.getContext("2d").drawImage(image, 0, 0);
  return canvas;
}

function pixel(canvas: ReturnType<typeof createNativeCanvas>, x: number, y: number) {
  return [...canvas.getContext("2d").getImageData(x, y, 1, 1).data];
}

function samePixel(actual: number[], expected: number[]) {
  // Compare visible contributions; unpremultiplication magnifies one-byte rounding at low alpha.
  const message = `SVG ${actual.join(",")} versus Canvas ${expected.join(",")}`;
  expect(Math.abs(actual[3]! - expected[3]!), message).toBeLessThanOrEqual(1);
  for (let channel = 0; channel < 3; channel++) {
    expect(Math.abs(actual[channel]! * actual[3]! / 255 - expected[channel]! * expected[3]! / 255), message).toBeLessThanOrEqual(1);
  }
}

test("generated vector images preserve Canvas alpha at zero, forty and one hundred percent without changing vector paint alpha", async () => {
  const image = await loadImage(bitmap().toBuffer("image/png"));
  for (const opacity of [0, 0.4, 1]) {
    const vector = createVectorCanvas(40, 24), raster = createNativeCanvas(40, 24);
    for (const canvas of [vector, raster]) {
      const context = canvas.getContext("2d");
      context.globalAlpha = opacity;
      context.drawImage(image, 2, 2);
      context.fillStyle = "#00ff00"; context.fillRect(20, 2, 8, 8);
    }
    const svg = vector.getContent(), decoded = await decode(await rasterizeSvg(svg));
    for (const [x, y] of [[3, 4], [7, 4], [11, 4], [23, 4]]) samePixel(pixel(decoded, x!, y!), pixel(raster, x!, y!));
    expect(pixel(decoded, 3, 4)[3]).toBe(Math.round(255 * opacity));
    expect(pixel(decoded, 11, 4)[3]).toBe(0);
  }
});

test("image-use correction preserves source crop, transform, clip and enclosing SVG group opacity", async () => {
  const image = await loadImage(bitmap().toBuffer("image/png"));
  const draw = (context: SKRSContext2D) => {
    context.save(); context.globalAlpha = 0.8;
    context.translate(48, 48); context.rotate(Math.PI / 2);
    context.beginPath(); context.rect(-12, -10, 24, 20); context.clip();
    context.save(); context.globalAlpha *= 0.5;
    context.drawImage(image, 2, 0, 10, 8, -15, -12, 30, 24);
    context.restore(); context.restore();
  };
  const raster = createNativeCanvas(96, 96), vector = createVectorCanvas(96, 96);
  draw(raster.getContext("2d")); draw(vector.getContext("2d"));
  const serialized = vector.getContent().toString(), decoded = await decode(await rasterizeSvg(serialized));
  for (const [x, y] of [[48, 36], [48, 45], [48, 57], [48, 34], [36, 45]]) samePixel(pixel(decoded, x!, y!), pixel(raster, x!, y!));
  expect(serialized).toContain("clip-path=");
  expect(serialized).toContain("transform=");

  const grouped = serialized.replace(/(<svg\b[^>]*>)/, "$1<g opacity=\"0.5\">").replace("</svg>", "</g></svg>");
  const composite = createNativeCanvas(96, 96);
  composite.getContext("2d").globalAlpha = 0.5;
  composite.getContext("2d").drawImage(raster, 0, 0);
  const groupedPixels = await decode(await rasterizeSvg(grouped));
  for (const [x, y] of [[48, 36], [48, 45], [48, 57]]) samePixel(pixel(groupedPixels, x!, y!), pixel(composite, x!, y!));
});

test("canonical native image layers and vector exports match source PNG alpha while preserving document image bytes", async () => {
  const fileId = "vector-opacity-image";
  for (const opacity of [0, 40, 100]) {
    const document = parseDocument({ type: "excalidraw", appState: { exportBackground: false },
      elements: convertToExcalidrawElements([{ type: "image", id: "image-opacity", x: 80, y: 100, width: 48, height: 32,
        fileId: fileId as FileId, status: "saved", opacity }], { regenerateIds: false }),
      files: { [fileId]: { id: fileId, created: 1, mimeType: "image/png", dataURL: bitmap().toDataURL("image/png") } },
    });
    const before = structuredClone(document);
    const png = await exportDocument({ ...document, format: "png" });
    const svg = await exportDocument({ ...document, format: "svg" });
    const expected = await decode(Buffer.from(png.data, "base64")), exported = await decode(await rasterizeSvg(svg.data));
    expect([exported.width, exported.height]).toEqual([expected.width, expected.height]);
    const layer = (await renderLayers(document.elements, document.appState, document.files))[0]!;
    const native = await decode(await rasterizeSvg(layer.svg));
    const paddingX = (expected.width - 48) / 2, paddingY = (expected.height - 32) / 2;
    for (const offset of [8, 24, 40]) {
      const source = pixel(expected, paddingX + offset, paddingY + 16);
      samePixel(pixel(exported, paddingX + offset, paddingY + 16), source);
      samePixel(pixel(native, 80 - layer.x + offset, 100 - layer.y + 16), source);
    }
    expect(pixel(native, 80 - layer.x + 8, 100 - layer.y + 16)[3]).toBe(Math.round(255 * opacity / 100));
    expect(document).toEqual(before);
  }
});
