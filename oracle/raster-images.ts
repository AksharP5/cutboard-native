/**
 * Images as Chrome scales them down, for `app/raster`: which of the smaller copies it samples is its own choice, not
 * Skia's. Chrome has to be in the PATH as `chromium`.
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { deflateRawSync } from "node:zlib";
import { writeFixture } from "./fixture";
import { inBrowser } from "./typeface-browser";

/**
 * The part of the 192 by 160 image that is drawn, and the size it is drawn at, on a transparent square of 96. The size
 * can be halved evenly: how Chrome averages three rows into two is not told apart here.
 */
const cases: [number, number, number, number, number, number][] = [
  [0, 0, 192, 160, 96, 80], [0, 0, 192, 160, 104, 87], [0, 0, 192, 160, 60, 50], [0, 0, 192, 160, 48, 40], [0, 0, 192, 160, 96, 20],
  [0, 0, 192, 160, 40, 96], [0, 0, 192, 160, 90, 40], [0, 0, 192, 160, 20, 16], [0, 0, 192, 160, 200, 16], [32, 32, 160, 128, 30, 30],
];

const pictures = await inBrowser<typeof cases, string[]>(cases, `
  const source = document.createElement("canvas");
  source.width = 192; source.height = 160;
  const pixels = source.getContext("2d").createImageData(192, 160);
  for (let y = 0; y < 160; y++) for (let x = 0; x < 192; x++)
    pixels.data.set(((x >> 3) + (y >> 3)) & 1 ? [250, 240, 220, 255] : [(x * y) & 255, 40, (x + 3 * y) & 255, 255], (y * 192 + x) * 4);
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
