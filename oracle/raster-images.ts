/**
 * Images as Chrome scales them down, for `app/raster`: which of the smaller copies it samples is its own choice, not
 * Skia's. Chrome has to be in the PATH as `chromium`.
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { deflateRawSync } from "node:zlib";
import { writeFixture } from "./fixture";
import { inBrowser } from "./typeface-browser";

/** The part of the 200 by 150 image that is drawn, and the size it is drawn at, on a transparent square of 96. */
const cases: [number, number, number, number, number, number][] = [
  [0, 0, 200, 150, 96, 72], [0, 0, 200, 150, 104, 78], [0, 0, 200, 150, 60, 45], [0, 0, 200, 150, 48, 36], [0, 0, 200, 150, 96, 20],
  [0, 0, 200, 150, 40, 96], [0, 0, 200, 150, 96, 40], [0, 0, 200, 150, 20, 15], [0, 0, 200, 150, 200, 15], [40, 30, 140, 130, 30, 30],
];

const pictures = await inBrowser<typeof cases, string[]>(cases, `
  const source = document.createElement("canvas");
  source.width = 200; source.height = 150;
  const pixels = source.getContext("2d").createImageData(200, 150);
  for (let y = 0; y < 150; y++) for (let x = 0; x < 200; x++)
    pixels.data.set(((x >> 3) + (y >> 3)) & 1 ? [250, 240, 220, 255] : [(x * y) & 255, 40, (x + 3 * y) & 255, 255], (y * 200 + x) * 4);
  source.getContext("2d").putImageData(pixels, 0, 0);
  const image = new Image();
  image.src = source.toDataURL();
  await image.decode();
  return input.map(([x1, y1, x2, y2, w, h]) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 96;
    const context = canvas.getContext("2d");
    context.drawImage(image, x1, y1, x2 - x1, y2 - y1, 0, 0, w, h);
    return btoa(String.fromCharCode(...context.getImageData(0, 0, 96, 96).data));
  });
`, []);

writeFixture("raster", "images", cases);
writeFileSync(resolve(import.meta.dir, "../app/raster/fixtures/images.rgba.deflate"), deflateRawSync(Buffer.concat(pictures.map((p) => Buffer.from(p, "base64"))), { level: 9 }));
