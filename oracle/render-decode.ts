/** Icon files and photos held sideways, and what Chromium sees in them. Writes `app/render/fixtures/decoded.json`. */
import { crc32 } from "node:zlib";
import { createCanvas } from "@napi-rs/canvas";

import { writeFixture } from "./fixture";
import { runPage } from "./render-browser";

const W = 19, H = 13;
const canvas = createCanvas(W, H);
const context = canvas.getContext("2d");
[["#e03131", 0, 0, 10, 7], ["#2f9e44", 10, 0, 9, 7], ["#1971c2", 0, 7, 10, 6], ["#ffd43b", 13, 7, 6, 6]].forEach(([color, x, y, w, h]) => {
  context.fillStyle = color as string;
  context.fillRect(x as number, y as number, w as number, h as number);
});
const png = canvas.toBuffer("image/png");
const pixels = context.getImageData(0, 0, W, H).data;
const u16 = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };

/** An icon's bitmap. Pixels that aren't there are masked, or transparent in 32 bits unless `isMasked`. */
function bitmap(bits: number, isMasked = false) {
  const palette = [[0, 0, 0], [224, 49, 49], [47, 158, 68], [25, 113, 194], [255, 212, 59]];
  const colors: Buffer[] = [], mask: Buffer[] = [];
  for (let y = H - 1; y >= 0; y--) {
    const row = Buffer.alloc((((W * bits + 31) / 32) | 0) * 4), hidden = Buffer.alloc((((W + 31) / 32) | 0) * 4);
    for (let x = 0; x < W; x++) {
      const [r, g, b, a] = pixels.slice((y * W + x) * 4) as unknown as number[];
      if (!a) hidden[x >> 3]! |= 128 >> (x & 7);
      if (bits >= 24) row.set(bits === 32 ? [b!, g!, r!, isMasked ? 0 : a!] : [b!, g!, r!], (x * bits) / 8);
      else {
        const index = palette.findIndex((c) => c[0] === r && c[1] === g && c[2] === b);
        row[(x * bits) >> 3]! |= (bits === 1 ? index & 1 : index) << (8 - bits - ((x * bits) & 7));
      }
    }
    colors.push(row);
    mask.push(hidden);
  }
  const used = bits < 24 ? (bits === 1 ? 2 : palette.length) : 0;
  return Buffer.concat([u32(40), u32(W), u32(H * 2), u16(1), u16(bits), u32(0), u32(0), u32(0), u32(0), u32(used), u32(0),
    ...palette.slice(0, used).map(([r, g, b]) => Buffer.from([b!, g!, r!, 0])), ...colors, ...mask]);
}

function icon(...pictures: [number, number, number, Buffer][]) {
  let at = 6 + pictures.length * 16;
  const entries = pictures.map(([w, h, bits, data]) => {
    const entry = Buffer.concat([Buffer.from([w, h, 0, 0]), u16(1), u16(bits), u32(data.length), u32(at)]);
    at += data.length;
    return entry;
  });
  return Buffer.concat([u16(0), u16(1), u16(pictures.length), ...entries, ...pictures.map((p) => p[3])]);
}

const small = (() => { const c = createCanvas(8, 8); c.getContext("2d").fillRect(0, 0, 8, 8); return c.toBuffer("image/png"); })();
const exif = (orientation: number, little: boolean) => little
  ? Buffer.concat([Buffer.from("II*\0"), u32(8), u16(1), u16(0x112), u16(3), u32(1), u16(orientation), u16(0), u32(0)])
  : Buffer.concat([Buffer.from("MM\0*"), u32(8).swap32(), u16(1).swap16(), u16(0x112).swap16(), u16(3).swap16(), u32(1).swap32(), u16(orientation).swap16(), u16(0), u32(0)]);
const jpeg = canvas.toBuffer("image/jpeg", 100);
const photo = (orientation: number) => {
  const tags = Buffer.concat([Buffer.from("Exif\0\0"), exif(orientation, orientation % 2 === 0)]);
  return Buffer.concat([jpeg.subarray(0, 2), Buffer.from([0xff, 0xe1]), u16(tags.length + 2).swap16(), tags, jpeg.subarray(2)]);
};
const turnedPng = (() => {
  const chunk = Buffer.concat([Buffer.from("eXIf"), exif(6, false)]);
  return Buffer.concat([png.subarray(0, 33), u32(chunk.length - 4).swap32(), chunk, u32(crc32(chunk)).swap32(), png.subarray(33)]);
})();

const files: Record<string, [string, Buffer]> = {
  ...Object.fromEntries([1, 4, 8, 24, 32].map((bits) => [`icon ${bits}`, ["image/x-icon", icon([W, H, bits, bitmap(bits)])]])),
  "icon masked": ["image/x-icon", icon([W, H, 32, bitmap(32, true)])],
  "icon of several": ["image/x-icon", icon([8, 8, 32, small], [W, H, 4, bitmap(4)], [W, H, 32, png])],
  ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((o) => [`photo ${o}`, ["image/jpeg", photo(o)]])),
  "turned png": ["image/png", turnedPng],
};
const names = Object.keys(files);
const seen = await runPage<string[], string[]>("render-decode-page.ts", names.map((n) => `data:${files[n]![0]};base64,${files[n]![1].toString("base64")}`));
writeFixture("render", "decoded", names.map((name, i) => ({ name, file: files[name]![1].toString("base64"), picture: seen[i] })));
