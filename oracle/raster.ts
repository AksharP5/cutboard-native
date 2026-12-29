/**
 * Draws a broad set of scenes with Skia (`@napi-rs/canvas`) for `app/raster` to reproduce. Each case is a flat list of
 * numbers the Blood test replays as a display list; the pictures go into one deflated file of premultiplied RGBA8.
 */
import { createCanvas, type Canvas, type SKRSContext2D } from "@napi-rs/canvas";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { deflateRawSync } from "node:zlib";
import { rng, writeFixture } from "./fixture";

const SIZE = 96;
const FILL = 0, STROKE = 1, FILL_RECT = 2, STROKE_RECT = 3, FILL_RRECT = 4, STROKE_RRECT = 5, FILL_CIRCLE = 6, STROKE_CIRCLE = 7;
const IMAGE = 8, TRANSFORM = 9, CLIP_PATH = 10, CLIP_RRECT = 11, LAYER = 12, POP = 13, GRADIENT = 14, SHADOW = 15;

type RGBA = [number, number, number, number];
type Style = { width?: number; cap?: number; join?: number; miter?: number; dash?: number[]; offset?: number };
type Box = [number, number, number, number];
const CAPS = ["butt", "round", "square"] as const;
const JOINS = ["miter", "round", "bevel"] as const;
const BLENDS = ["source-over", "destination-out", "multiply"] as const;
const css = (c: RGBA) => `rgba(${c[0]},${c[1]},${c[2]},${c[3] / 255})`;

const BLACK: RGBA = [0, 0, 0, 255], RED: RGBA = [224, 49, 49, 255], BLUE: RGBA = [25, 113, 194, 255], GREEN: RGBA = [47, 158, 68, 128];
const PINK: RGBA = [255, 201, 201, 255], GLASS: RGBA = [100, 40, 200, 90];

/** The two images both sides build: soft gradients with some transparency, and a hard one-pixel checkerboard. */
export const IMAGES: [number, number, (x: number, y: number) => RGBA][] = [
  [64, 48, (x, y) => [(x * 4) & 255, (y * 5) & 255, ((x + y) * 2) & 255, x < 40 ? 255 : 255 - (x - 40) * 8]],
  [200, 150, (x, y) => ((x >> 3) + (y >> 3)) & 1 ? [250, 240, 220, 255] : [(x * y) & 255, 40, (x + 3 * y) & 255, 255]],
];
const pictures = IMAGES.map(([w, h, at]) => {
  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext("2d");
  const data = ctx.createImageData(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.data.set(at(x, y), (y * w + x) * 4);
  ctx.putImageData(data, 0, 0);
  return canvas;
});

/** The blur CSS and Canvas2D ask for. Skia's own is three box blurs whose size is off by up to a tenth. */
function gaussian(src: Float64Array, side: number, sigma: number) {
  if (sigma === 0) return src;
  const reach = Math.ceil(sigma * 4);
  const kernel = Array.from({ length: 2 * reach + 1 }, (_, i) => Math.exp(-((i - reach) ** 2) / (2 * sigma * sigma)));
  const sum = kernel.reduce((a, b) => a + b);
  const pass = (from: Float64Array, step: number, along: (i: number) => number) => from.map((_, i) => {
    let out = 0;
    for (let k = -reach; k <= reach; k++) if (along(i) + k >= 0 && along(i) + k < side) out += (from[i + k * step]! * kernel[k + reach]!) / sum;
    return out;
  });
  return pass(pass(src, 1, (i) => i % side), side, (i) => Math.floor(i / side));
}

/** `M x y L x y Q .. C .. Z` as numbers. */
class Outline {
  segs: number[][] = [];
  M(x: number, y: number) { this.segs.push([0, x, y]); return this; }
  L(x: number, y: number) { this.segs.push([1, x, y]); return this; }
  Q(...n: [number, number, number, number]) { this.segs.push([2, ...n]); return this; }
  C(...n: [number, number, number, number, number, number]) { this.segs.push([3, ...n]); return this; }
  Z() { this.segs.push([4]); return this; }
  poly(points: number[][], close = true) {
    points.forEach(([x, y], i) => (i ? this.L(x!, y!) : this.M(x!, y!)));
    return close ? this.Z() : this;
  }
  /** The same outline with every curve as 200 lines. Skia measures curves in half-pixel steps, which moves its dashes. */
  flat() {
    const out = new Outline();
    let x = 0, y = 0;
    for (const seg of this.segs) {
      const [verb, ...n] = seg;
      if (verb! < 2 || verb === 4) out.segs.push(seg);
      else {
        const c = verb === 3 ? n : [x + ((n[0]! - x) * 2) / 3, y + ((n[1]! - y) * 2) / 3, n[2]! + ((n[0]! - n[2]!) * 2) / 3, n[3]! + ((n[1]! - n[3]!) * 2) / 3, n[2]!, n[3]!];
        const at = (t: number, i: number, from: number) => (1 - t) ** 3 * from + 3 * (1 - t) ** 2 * t * c[i]! + 3 * (1 - t) * t * t * c[i + 2]! + t ** 3 * c[i + 4]!;
        for (let i = 1; i <= 200; i++) out.L(at(i / 200, 0, x), at(i / 200, 1, y));
      }
      if (verb !== 4) [x, y] = n.slice(-2) as [number, number];
    }
    return out;
  }
  trace(ctx: SKRSContext2D) {
    ctx.beginPath();
    for (const [verb, ...n] of this.segs) {
      if (verb === 0) ctx.moveTo(n[0]!, n[1]!);
      else if (verb === 1) ctx.lineTo(n[0]!, n[1]!);
      else if (verb === 2) ctx.quadraticCurveTo(n[0]!, n[1]!, n[2]!, n[3]!);
      else if (verb === 3) ctx.bezierCurveTo(n[0]!, n[1]!, n[2]!, n[3]!, n[4]!, n[5]!);
      else ctx.closePath();
    }
  }
  get nums() { return [this.segs.length, ...this.segs.flat()]; }
}
const path = () => new Outline();

/** Records what it draws. */
class Scene {
  nums: number[] = [];
  canvas = createCanvas(SIZE, SIZE);
  ctx = this.canvas.getContext("2d");
  scopes: ({ saved: true } | { layer: Canvas; below: SKRSContext2D; opacity: number; blend: number })[] = [];
  /** `zoom` draws everything that many times larger, to be averaged down. */
  constructor(background: RGBA | null, zoom = 1) {
    if (zoom > 1) { this.canvas = createCanvas(SIZE * zoom, SIZE * zoom); this.ctx = this.canvas.getContext("2d"); this.ctx.scale(zoom, zoom); }
    if (background) { this.ctx.fillStyle = css(background); this.ctx.fillRect(0, 0, SIZE, SIZE); }
  }
  style(s: Style, c: RGBA) {
    const { width = 1, cap = 0, join = 0, miter = 10, dash = [], offset = 0 } = s;
    this.ctx.lineWidth = width; this.ctx.lineCap = CAPS[cap]!; this.ctx.lineJoin = JOINS[join]!; this.ctx.miterLimit = miter;
    this.ctx.setLineDash(dash); this.ctx.lineDashOffset = offset; this.ctx.strokeStyle = css(c);
    return [width, cap, join, miter, offset, dash.length, ...dash, ...c];
  }
  fill(p: Outline, c: RGBA, rule = 0) {
    this.nums.push(FILL, rule, ...c, ...p.nums);
    this.ctx.fillStyle = css(c); p.trace(this.ctx); this.ctx.fill(rule ? "evenodd" : "nonzero");
    return this;
  }
  stroke(p: Outline, s: Style, c: RGBA) {
    this.nums.push(STROKE, ...this.style(s, c), ...p.nums);
    (s.dash?.length ? p.flat() : p).trace(this.ctx); this.ctx.stroke();
    return this;
  }
  rect([x1, y1, x2, y2]: Box, c: RGBA) {
    this.nums.push(FILL_RECT, x1, y1, x2, y2, ...c);
    this.ctx.fillStyle = css(c); this.ctx.fillRect(x1, y1, x2 - x1, y2 - y1);
    return this;
  }
  strokeRect([x1, y1, x2, y2]: Box, s: Style, c: RGBA) {
    this.nums.push(STROKE_RECT, x1, y1, x2, y2, ...this.style(s, c));
    this.ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
    return this;
  }
  round([x1, y1, x2, y2]: Box, r: Box) { this.ctx.beginPath(); this.ctx.roundRect(x1, y1, x2 - x1, y2 - y1, r); }
  rrect(b: Box, r: Box, c: RGBA) {
    this.nums.push(FILL_RRECT, ...b, ...r, ...c);
    this.ctx.fillStyle = css(c); this.round(b, r); this.ctx.fill();
    return this;
  }
  strokeRrect(b: Box, r: Box, s: Style, c: RGBA) {
    this.nums.push(STROKE_RRECT, ...b, ...r, ...this.style(s, c));
    // Skia starts at another corner than the specification of `roundRect()` says, which shows in dashes.
    const [x1, y1, x2, y2] = b, [tl, tr, br, bl] = r, k = Math.PI / 2;
    this.ctx.beginPath(); this.ctx.moveTo(x1 + tl, y1);
    this.ctx.arc(x2 - tr, y1 + tr, tr, -k, 0); this.ctx.arc(x2 - br, y2 - br, br, 0, k);
    this.ctx.arc(x1 + bl, y2 - bl, bl, k, 2 * k); this.ctx.arc(x1 + tl, y1 + tl, tl, 2 * k, 3 * k);
    this.ctx.closePath(); this.ctx.stroke();
    return this;
  }
  circle(x: number, y: number, r: number, c: RGBA) {
    this.nums.push(FILL_CIRCLE, x, y, r, ...c);
    this.ctx.fillStyle = css(c); this.ctx.beginPath(); this.ctx.arc(x, y, r, 0, Math.PI * 2); this.ctx.fill();
    return this;
  }
  strokeCircle(x: number, y: number, r: number, s: Style, c: RGBA) {
    this.nums.push(STROKE_CIRCLE, x, y, r, ...this.style(s, c));
    this.ctx.beginPath(); this.ctx.arc(x, y, r, 0, Math.PI * 2); this.ctx.closePath(); this.ctx.stroke();
    return this;
  }
  image(id: number, [sx1, sy1, sx2, sy2]: Box, [x1, y1, x2, y2]: Box, alpha = 1, smooth = true) {
    this.nums.push(IMAGE, id, sx1, sy1, sx2, sy2, x1, y1, x2, y2, alpha, smooth ? 1 : 0);
    this.ctx.save();
    this.ctx.globalAlpha = alpha; this.ctx.imageSmoothingEnabled = smooth; this.ctx.imageSmoothingQuality = "medium";
    this.ctx.drawImage(pictures[id]!, sx1, sy1, sx2 - sx1, sy2 - sy1, x1, y1, x2 - x1, y2 - y1);
    this.ctx.restore();
    return this;
  }
  gradient(b: Box, r: Box, p: Box, stops: [number, ...RGBA][]) {
    this.nums.push(GRADIENT, ...b, ...r, ...p, stops.length, ...stops.flat());
    const g = this.ctx.createLinearGradient(...p);
    for (const [at, ...c] of stops) g.addColorStop(at, css(c));
    this.ctx.fillStyle = g; this.round(b, r); this.ctx.fill();
    return this;
  }
  shadow(b: Box, r: Box, sigma: number, dx: number, dy: number, spread: number, c: RGBA) {
    this.nums.push(SHADOW, ...b, ...r, sigma, dx, dy, spread, ...c);
    const pad = 64, side = SIZE + 2 * pad;
    const shape = createCanvas(side, side), g = shape.getContext("2d");
    g.translate(pad, pad); g.beginPath();
    g.roundRect(b[0] - spread + dx, b[1] - spread + dy, b[2] - b[0] + 2 * spread, b[3] - b[1] + 2 * spread, r.map((v) => (v > 0 ? v + spread : 0)));
    g.fill();
    const data = g.getImageData(0, 0, side, side);
    const blurred = gaussian(Float64Array.from({ length: side * side }, (_, i) => data.data[i * 4 + 3]!), side, sigma);
    for (let i = 0; i < side * side; i++) data.data.set([c[0], c[1], c[2], (blurred[i]! * c[3]) / 255], i * 4);
    g.putImageData(data, 0, 0);
    const ctx = this.ctx;
    ctx.save();
    ctx.beginPath(); ctx.rect(-SIZE, -SIZE, SIZE * 3, SIZE * 3); ctx.roundRect(b[0], b[1], b[2] - b[0], b[3] - b[1], r); ctx.clip("evenodd");
    ctx.drawImage(shape, -pad, -pad);
    ctx.restore();
    return this;
  }
  transform(m: [number, number, number, number, number, number]) {
    this.nums.push(TRANSFORM, ...m); this.ctx.save(); this.ctx.transform(...m); this.scopes.push({ saved: true });
    return this;
  }
  translate(x: number, y: number) { return this.transform([1, 0, 0, 1, x, y]); }
  rotate(a: number, x = SIZE / 2, y = SIZE / 2) {
    const c = Math.cos(a), s = Math.sin(a);
    return this.transform([c, s, -s, c, x - c * x + s * y, y - s * x - c * y]);
  }
  clip(p: Outline, rule = 0) {
    this.nums.push(CLIP_PATH, rule, ...p.nums); this.ctx.save(); p.trace(this.ctx); this.ctx.clip(rule ? "evenodd" : "nonzero");
    this.scopes.push({ saved: true });
    return this;
  }
  clipRound(b: Box, r: Box) {
    this.nums.push(CLIP_RRECT, ...b, ...r); this.ctx.save(); this.round(b, r); this.ctx.clip(); this.scopes.push({ saved: true });
    return this;
  }
  layer(opacity: number, blend = 0) {
    this.nums.push(LAYER, opacity, blend);
    const layer = createCanvas(SIZE, SIZE);
    const ctx = layer.getContext("2d");
    ctx.setTransform(this.ctx.getTransform());
    this.scopes.push({ layer, below: this.ctx, opacity, blend }); this.ctx = ctx;
    return this;
  }
  pop() {
    this.nums.push(POP);
    const top = this.scopes.pop()!;
    if ("saved" in top) { this.ctx.restore(); return this; }
    this.ctx = top.below;
    this.ctx.save(); this.ctx.resetTransform(); this.ctx.globalAlpha = top.opacity; this.ctx.globalCompositeOperation = BLENDS[top.blend]!;
    if (BLENDS[top.blend] === "destination-out") {
      // This binding applies the opacity twice here, so it is multiplied into the layer instead.
      this.ctx.globalAlpha = 1;
      const faded = createCanvas(SIZE, SIZE), over = faded.getContext("2d");
      over.globalAlpha = top.opacity; over.drawImage(top.layer, 0, 0);
      top.layer = faded;
    }
    this.ctx.drawImage(top.layer, 0, 0); this.ctx.restore();
    return this;
  }
}

const cases: { name: string; background: RGBA | null; nums: number[] }[] = [];
const sheet: Buffer[] = [];
const WHITE: RGBA = [255, 255, 255, 255];
function scene(name: string, draw: (s: Scene) => unknown, background: RGBA | null = WHITE, zoom = 1) {
  const s = new Scene(background, zoom);
  draw(s);
  if (s.scopes.length) throw new Error(`${name}: ${s.scopes.length} scopes left open`);
  cases.push({ name, background, nums: s.nums });
  const large = s.canvas.getContext("2d").getImageData(0, 0, SIZE * zoom, SIZE * zoom).data;
  // Zoomed scenes are opaque, so averaging without premultiplying is exact.
  const straight = zoom === 1 ? large : Float64Array.from({ length: SIZE * SIZE * 4 }, (_, i) => {
    const c = i % 4, x = ((i >> 2) % SIZE) * zoom, y = Math.floor((i >> 2) / SIZE) * zoom;
    let sum = 0;
    for (let v = 0; v < zoom; v++) for (let u = 0; u < zoom; u++) sum += large[((y + v) * SIZE * zoom + x + u) * 4 + c]!;
    return sum / zoom ** 2;
  });
  const out = Buffer.alloc(straight.length);
  for (let i = 0; i < straight.length; i += 4) {
    const a = straight[i + 3]!;
    for (let c = 0; c < 3; c++) out[i + c] = Math.round((straight[i + c]! * a) / 255);
    out[i + 3] = a;
  }
  sheet.push(out);
}

const r = rng(77);
const star = (cx: number, cy: number, radius: number, step = 2, n = 5) =>
  path().poly(Array.from({ length: n }, (_, i) => [cx + radius * Math.sin((i * step * 2 * Math.PI) / n), cy - radius * Math.cos((i * step * 2 * Math.PI) / n)]));

// Fills
scene("star nonzero", (s) => s.fill(star(48, 48, 42), RED));
scene("star evenodd", (s) => s.fill(star(48, 48, 42), RED, 1));
scene("star translucent", (s) => s.fill(star(48, 48, 42), GREEN).fill(star(40, 52, 30), GLASS), null);
scene("two windings", (s) => s.fill(path().poly([[10, 10], [80, 10], [80, 80], [10, 80]]).poly([[30, 30], [30, 60], [60, 60], [60, 30]]), BLUE));
scene("same winding", (s) => s.fill(path().poly([[10, 10], [80, 10], [80, 80], [10, 80]]).poly([[30, 30], [60, 30], [60, 60], [30, 60]]), BLUE));
scene("curves", (s) => s.fill(path().M(10, 80).C(10, 5, 90, 5, 86, 80).Q(48, 40, 10, 80).Z(), BLUE));
scene("unclosed subpaths", (s) => s.fill(path().M(10, 10).L(40, 14).L(20, 60).M(50, 30).Q(90, 40, 60, 90).L(50, 60), RED));
scene("line after close", (s) => s.fill(path().M(10, 10).L(50, 10).L(50, 40).Z().L(10, 80).L(60, 80).Z(), RED));
scene("no first move", (s) => s.fill(path().L(20, 20).L(80, 30).L(40, 80), RED));
scene("subpixel rects", (s) => { for (let i = 0; i < 8; i++) s.rect([4 + i * 11 + i / 8, 5 + i / 8, 12 + i * 11 + i / 4, 90 - i / 3], [30 * i, 80, 200, 255]); });
scene("thin rects", (s) => { for (let i = 0; i < 10; i++) s.rect([5 + i * 9, 5, 5 + i * 9 + 0.1 + i * 0.2, 90], BLACK); });
scene("slivers", (s) => { for (let i = 0; i < 12; i++) s.fill(path().poly([[2, 4 + i * 8], [94, 4 + i * 8 + i * 0.4], [2, 4.6 + i * 8]]), BLACK); });
scene("circles", (s) => { for (let i = 0; i < 9; i++) s.circle(16 + (i % 3) * 32, 16 + Math.floor(i / 3) * 32, 0.4 + i * 1.7, i % 2 ? RED : BLUE); });
scene("rounded rects", (s) => s.rrect([6, 6, 90, 40], [4, 10, 16, 0], PINK).rrect([10.3, 46.6, 60.2, 91.1], [80, 80, 80, 80], BLUE).rrect([66, 50, 92, 90], [30, 4, 4, 4], GLASS));
scene("flat ellipse", (s) => s.transform([1, 0, 0, 0.1, 0, 40]).circle(48, 48, 44, BLUE).pop());
scene("covers everything", (s) => s.fill(path().poly([[-500, -400], [700, -300], [600, 800], [-300, 500]]), PINK).fill(path().poly([[-1000, 40], [2000, 50.5], [2000, 60], [-1000, 52]]), BLACK));
scene("huge coordinates", (s) => s.fill(path().poly([[-3e6, -1e6], [4e6, 2e6], [4e6, 2.2e6], [-3e6, -9.4e5]]), BLUE).fill(path().poly([[48, -1e7], [70, 1e7], [48, 1e7]]), RED));
scene("huge circle", (s) => s.circle(48, 100040, 1e5, BLUE).strokeCircle(-20000 + 30, 48, 20000, { width: 6 }, RED));

// Strokes
const zigzag = path().M(14, 80).L(30, 18).L(46, 80).L(82, 22).L(66, 84);
for (const cap of [0, 1, 2]) for (const join of [0, 1, 2]) scene(`zigzag ${CAPS[cap]} ${JOINS[join]}`, (s) => s.stroke(zigzag, { width: 10, cap, join }, [40, 40, 40, 140]));
scene("miter limits", (s) => { for (const [i, miter] of [1, 2, 4, 10].entries()) s.stroke(path().M(10 + i * 22, 85).L(18 + i * 22, 25).L(26 + i * 22, 85), { width: 5, miter }, BLACK); });
scene("closed joins", (s) => s.stroke(path().poly([[14, 14], [80, 20], [46, 80]]), { width: 9 }, BLUE).stroke(path().poly([[34, 32], [58, 34], [46, 56]]), { width: 5, join: 1 }, RED));
scene("widths", (s) => { for (let i = 0; i < 12; i++) s.stroke(path().M(4, 5 + i * 7.6).L(92, 8 + i * 7.6), { width: 0.1 + i * 0.4 }, BLACK); }, WHITE, 8);
scene("hairline fan", (s) => { for (let i = 0; i <= 16; i++) s.stroke(path().M(3, 3).L(3 + 90 * Math.cos((i * Math.PI) / 32), 3 + 90 * Math.sin((i * Math.PI) / 32)), { width: 0.5 }, BLACK); }, WHITE, 8);
scene("pixel lines", (s) => { for (let i = 0; i < 6; i++) s.stroke(path().M(8 + i * 14, 6).L(8 + i * 14, 88), { width: 1 }, BLACK).stroke(path().M(6, 8.5 + i * 14).L(88, 8.5 + i * 14), { width: 1 }, RED); });
scene("curve strokes", (s) => s.stroke(path().M(8, 60).C(20, -30, 60, 140, 88, 20), { width: 7, cap: 1 }, BLUE).stroke(path().M(8, 88).Q(48, 40, 88, 88), { width: 1.5 }, BLACK));
scene("thick tight curve", (s) => s.stroke(path().M(20, 70).C(44, 10, 52, 10, 76, 70), { width: 26 }, GREEN).stroke(path().M(40, 60).C(47, 20, 49, 20, 56, 60), { width: 14, cap: 1 }, GLASS));
scene("cusp", (s) => s.stroke(path().M(20, 80).C(90, 10, 6, 10, 76, 80), { width: 8 }, RED));
scene("flat loop", (s) => s.stroke(path().M(20, 48).C(110, 48, -20, 48, 70, 48), { width: 10, join: 1 }, BLUE));
scene("loop", (s) => s.stroke(path().M(14, 80).C(120, -20, -30, -20, 80, 80), { width: 6, cap: 2 }, [0, 0, 0, 120]));
scene("coincident controls", (s) => s.stroke(path().M(10, 80).C(10, 80, 80, 80, 80, 20), { width: 6 }, BLUE).stroke(path().M(10, 20).C(50, 60, 50, 60, 50, 60), { width: 6, cap: 2 }, RED).stroke(path().M(10, 50).C(10, 50, 40, 90, 40, 90), { width: 3 }, BLACK));
scene("turn back", (s) => s.stroke(path().M(20, 20).L(70, 20).L(40, 20), { width: 8, join: 1 }, RED).stroke(path().M(20, 45).L(70, 45).L(40, 45), { width: 8 }, BLUE).stroke(path().M(20, 70).L(70, 70).L(40, 70.01), { width: 8, join: 2, cap: 1 }, BLACK));
scene("zero length", (s) => { for (const cap of [0, 1, 2]) s.stroke(path().M(20 + cap * 26, 20).L(20 + cap * 26, 20), { width: 14, cap }, RED).stroke(path().M(20 + cap * 26, 50).Z(), { width: 14, cap }, BLUE).stroke(path().M(20 + cap * 26, 76), { width: 14, cap }, BLACK); });
scene("stroke rects", (s) => s.strokeRect([10.5, 10.5, 50.5, 40.5], { width: 1 }, BLACK).strokeRect([20, 50, 80, 84], { width: 7, join: 1 }, BLUE).strokeRect([60, 8, 90, 34], { width: 5, join: 2 }, RED));
scene("stroke rounded", (s) => s.strokeRrect([8, 8, 88, 44], [12, 4, 20, 0], { width: 3 }, BLACK).strokeRrect([12, 54, 60, 88], [9, 9, 9, 9], { width: 6, dash: [9, 5] }, RED).strokeCircle(76, 70, 14, { width: 2 }, BLUE));
scene("skewed stroke", (s) => s.transform([2, 0.3, 0.8, 0.5, -20, 20]).stroke(path().M(20, 10).L(40, 40).L(30, 80), { width: 8, cap: 1, join: 1 }, BLUE).strokeCircle(26, 60, 10, { width: 3, dash: [6, 4] }, RED).pop());
scene("flipped stroke", (s) => s.transform([-1, 0, 0, 1, 96, 0]).stroke(zigzag, { width: 7, cap: 1 }, GREEN).stroke(path().M(10, 90).C(40, 40, 60, 90, 90, 60), { width: 5 }, BLACK).pop());
const sketch = rng(5);
// The two passes of a sketched line, one after the other in the same path.
const doubled = (out: Outline, x1: number, y1: number, x2: number, y2: number, rough: number) => {
  const off = () => sketch.range(-rough, rough);
  for (let k = 0; k < 2; k++) {
    const mx = x1 + (x2 - x1) * 0.6 + off(), my = y1 + (y2 - y1) * 0.6 + off();
    out.M(x1 + off(), y1 + off()).C(mx, my, mx + off(), my + off(), x2 + off(), y2 + off());
  }
  return out;
};
for (const rough of [0, 0.4, 1.2, 2]) for (const width of [1, 2.5]) scene(`sketched box ${rough} ${width}`, (s) => {
  const out = path(), at = [[12, 16], [84, 10], [78, 82], [15, 70]] as const;
  for (const [i, [x, y]] of at.entries()) {
    const [toX, toY] = at[(i + 1) % at.length]!;
    doubled(out, x, y, toX, toY, rough);
  }
  for (let i = 0; i < 9; i++) doubled(out, 20 + i * 6, 65 - i * 1.3, 32 + i * 6, 20 + i * 0.7, rough);
  s.stroke(out, { width }, BLACK);
}, WHITE, 8);
scene("huge stroke", (s) => s.stroke(path().M(-1e6, -1e6 + 20).L(1e6, 1e6 + 20), { width: 9 }, BLUE).stroke(path().M(-5e4, 60).C(-1e4, 200, 1e4, -100, 5e4, 60), { width: 5 }, RED));
scene("wide stroke", (s) => s.stroke(path().M(-100, 48).L(200, 60), { width: 60 }, PINK).stroke(path().M(48, 200).L(48, 80).L(300, 80), { width: 40, join: 1 }, GLASS));

// Dashes
const wave = path().M(6, 30).C(30, -10, 60, 80, 90, 30);
scene("dash butt", (s) => s.stroke(wave, { width: 4, dash: [10, 6] }, BLACK).stroke(path().M(6, 70).L(90, 76), { width: 4, dash: [3, 3] }, RED));
scene("dash round", (s) => s.stroke(wave, { width: 5, cap: 1, dash: [8, 9] }, BLUE).stroke(path().M(6, 70).L(90, 76), { width: 5, cap: 1, dash: [1.5, 8] }, RED));
scene("dash dots", (s) => s.stroke(path().M(8, 20).L(90, 20), { width: 6, cap: 1, dash: [0, 10] }, RED).stroke(path().M(8, 48).L(90, 60), { width: 6, cap: 2, dash: [0.01, 12] }, BLUE));
scene("dash zero length", (s) => { for (const cap of [0, 1, 2]) s.stroke(path().M(20 + cap * 26, 20).L(20 + cap * 26, 20), { width: 14, cap, dash: [6, 4] }, RED).stroke(path().M(20 + cap * 26, 50).Z(), { width: 14, cap, dash: [6, 4] }, BLUE); s.rotate(0.5).stroke(path().M(48, 70).L(48, 70), { width: 14, cap: 2 }, BLACK).pop(); });
scene("dash odd", (s) => s.stroke(path().M(6, 20).L(90, 20), { width: 5, dash: [10, 4, 2] }, BLACK).stroke(path().M(6, 40).L(90, 40), { width: 5, dash: [7] }, BLUE));
scene("dash offset", (s) => { for (let i = 0; i < 8; i++) s.stroke(path().M(6, 8 + i * 11).L(90, 8 + i * 11), { width: 4, dash: [12, 7, 3, 7], offset: i * 5 - 12 }, BLACK); });
scene("dash corners", (s) => s.stroke(path().poly([[12, 12], [84, 12], [84, 84], [12, 84]]), { width: 8, dash: [30, 11] }, BLUE));
scene("dash closed seam", (s) => s.stroke(path().poly([[14, 14], [82, 20], [70, 80], [20, 70]]), { width: 9, join: 1, dash: [33, 14], offset: 12 }, RED));
scene("dash subpaths", (s) => s.stroke(path().M(8, 10).L(60, 10).M(8, 30).L(88, 30).M(8, 50).L(30, 50), { width: 5, dash: [14, 8] }, BLACK));
scene("dash long", (s) => s.stroke(path().M(6, 40).L(90, 40), { width: 5, dash: [500, 10] }, BLACK).strokeRect([10, 50, 80, 88], { width: 4, dash: [1000, 10] }, RED));
scene("dash far away", (s) => s.stroke(path().M(-40000, 20).L(40000, 60), { width: 4, dash: [9, 6] }, BLUE).stroke(path().M(48.5, -20000).L(48.5, 20000), { width: 3, dash: [4, 4] }, BLACK));

// Transforms
scene("rotated rects", (s) => { for (let i = 0; i < 5; i++) s.rotate(0.2 + i * 0.31).rect([20 + i * 3, 30, 76 - i * 3, 66], [50 * i, 90, 160, 120]).pop(); });
scene("rotated rounded", (s) => s.rotate(0.5).rrect([16, 26, 80, 70], [10, 10, 10, 10], PINK).strokeRrect([16, 26, 80, 70], [10, 10, 10, 10], { width: 2 }, BLACK).pop());
scene("zoomed", (s) => s.transform([12, 0, 0, 12, -40, -30]).stroke(path().M(4, 4).C(6, 2, 8, 10, 11, 6), { width: 0.5, cap: 1 }, BLUE).circle(8, 8, 1.2, RED).pop());
scene("nested transforms", (s) => s.translate(48, 48).transform([0.6, 0, 0, 0.6, 0, 0]).rotate(0.7, 0, 0).rect([-40, -40, 40, 40], BLUE).translate(10, 0).circle(0, 0, 20, WHITE).pop().pop().pop().pop());

// Clips
scene("clip rect", (s) => s.clip(path().poly([[20, 20], [70, 20], [70, 70], [20, 70]])).fill(star(48, 48, 46), RED).pop().stroke(path().M(0, 0).L(96, 96), { width: 3 }, BLACK));
scene("clip fractional", (s) => s.clipRound([20.4, 20.7, 70.2, 71.5], [0, 0, 0, 0]).rect([0, 0, 96, 96], BLUE).pop());
scene("clip rounded", (s) => s.clipRound([12, 12, 84, 84], [20, 20, 20, 20]).rect([0, 0, 96, 50], PINK).stroke(zigzag, { width: 12 }, BLUE).pop());
scene("clip circle path", (s) => s.clip(path().M(48, 8).C(100, 8, 100, 88, 48, 88).C(-4, 88, -4, 8, 48, 8).Z()).rect([10, 10, 86, 40], RED).circle(48, 70, 30, GREEN).pop());
scene("clip evenodd", (s) => s.clip(path().poly([[0, 0], [96, 0], [96, 96], [0, 96]]).poly([[30, 30], [66, 34], [60, 66], [26, 60]]), 1).stroke(path().M(4, 48).L(92, 48), { width: 20 }, BLUE).pop());
scene("clip star evenodd", (s) => s.clip(star(48, 48, 44), 1).rect([0, 0, 96, 96], GREEN).pop());
scene("nested clips", (s) => s.clipRound([10, 10, 70, 86], [16, 16, 16, 16]).clip(star(52, 48, 44)).rect([0, 0, 96, 96], BLUE).pop().rect([10, 80, 90, 90], RED).pop());
scene("rotated clip", (s) => s.rotate(0.4).clipRound([20, 24, 76, 72], [0, 0, 0, 0]).rect([0, 0, 96, 96], PINK).circle(48, 48, 26, BLUE).pop().pop());
scene("clip outside", (s) => s.clipRound([200, 200, 300, 300], [0, 0, 0, 0]).rect([0, 0, 96, 96], RED).pop().rect([40, 40, 50, 50], BLACK));

// Layers
scene("group opacity", (s) => s.layer(0.5).rect([10, 10, 60, 60], RED).rect([36, 36, 86, 86], BLUE).pop());
scene("single opacity", (s) => s.layer(0.3).stroke(zigzag, { width: 9 }, BLACK).pop());
scene("layer on nothing", (s) => s.layer(0.6).circle(40, 40, 30, RED).circle(60, 60, 30, GREEN).pop(), null);
scene("erase", (s) => s.rect([10, 10, 86, 86], BLUE).layer(1, 1).stroke(zigzag, { width: 12, cap: 1 }, BLACK).pop(), null);
scene("erase half", (s) => s.rect([10, 10, 86, 86], BLUE).layer(0.4, 1).circle(48, 48, 30, BLACK).pop(), null);
scene("erase inside a layer", (s) => s.rect([0, 40, 96, 60], RED).layer(0.8).rect([10, 10, 86, 86], BLUE).layer(1, 1).rect([30.5, 30.5, 60, 60], BLACK).pop().pop());
scene("multiply", (s) => s.rect([10, 10, 60, 60], [250, 200, 60, 255]).layer(1, 2).circle(56, 56, 32, [80, 180, 240, 255]).pop());
scene("multiply translucent", (s) => s.rect([10, 10, 60, 60], [250, 200, 60, 160]).layer(0.7, 2).circle(56, 56, 32, [80, 180, 240, 200]).pop(), null);
scene("clipped layer", (s) => s.clipRound([14, 14, 82, 82], [30, 30, 30, 30]).layer(0.5).rect([0, 0, 60, 60], RED).rect([30, 30, 96, 96], BLUE).pop().pop());
scene("clip in a layer", (s) => s.layer(0.5).clip(star(48, 48, 44)).rect([0, 0, 96, 60], RED).circle(48, 60, 30, BLUE).pop().rect([0, 80, 96, 90], BLACK).pop());

// Images
scene("image exact", (s) => s.image(0, [0, 0, 64, 48], [10, 20, 74, 68]));
scene("image crop", (s) => s.image(0, [10, 8, 40, 38], [10, 10, 40, 40]).image(1, [50, 20, 90, 60], [48, 48, 88, 88]));
scene("image up", (s) => s.image(0, [8, 8, 24, 20], [4, 4, 92, 70]));
scene("image up nearest", (s) => s.image(0, [8, 8, 24, 20], [4, 4, 92, 70], 1, false));
scene("image down half", (s) => s.image(1, [0, 0, 200, 150], [0, 10, 96, 82]));
scene("image down far", (s) => s.image(1, [0, 0, 200, 150], [10, 10, 50, 40]).image(1, [0, 0, 200, 150], [60, 10, 80, 25]));
scene("image fractional", (s) => s.image(0, [0, 0, 64, 48], [10.4, 20.3, 74.4, 68.3]));
scene("image rotated", (s) => s.rotate(0.45).image(0, [0, 0, 64, 48], [16, 24, 80, 72]).pop());
scene("image rotated small", (s) => s.rotate(-0.8).image(1, [0, 0, 200, 150], [20, 28, 73, 68]).pop(), WHITE, 8);
scene("image flipped", (s) => s.transform([-1, 0, 0, 1, 96, 0]).image(0, [0, 0, 64, 48], [10, 20, 74, 68]).pop().transform([1, 0, 0, -1, 0, 96]).image(1, [0, 0, 100, 100], [0, 0, 30, 30]).pop(), WHITE, 8);
scene("image faded", (s) => s.rect([0, 0, 96, 48], BLUE).image(1, [0, 0, 200, 150], [8, 8, 88, 68], 0.4));
scene("image clipped", (s) => s.clipRound([12, 12, 80, 70], [18, 18, 18, 18]).image(0, [0, 0, 64, 48], [8, 8, 88, 74]).pop());

// Gradients and shadows
scene("gradient", (s) => s.gradient([8, 8, 88, 40], [6, 6, 6, 6], [8, 0, 88, 0], [[0, 255, 0, 0, 255], [0.5, 0, 255, 0, 255], [1, 0, 0, 255, 255]]).gradient([8, 50, 88, 88], [0, 0, 0, 0], [20, 50, 60, 90], [[0, 0, 0, 0, 255], [1, 255, 220, 0, 60]]));
scene("gradient rotated", (s) => s.rotate(0.6).gradient([20, 20, 76, 76], [10, 10, 10, 10], [20, 20, 76, 76], [[0.2, 20, 40, 200, 255], [0.8, 250, 250, 250, 255]]).pop());
const SHADE: RGBA = [0, 0, 0, 110];
scene("shadow", (s) => s.shadow([20, 20, 76, 66], [8, 8, 8, 8], 5, 0, 4, 0, SHADE).rrect([20, 20, 76, 66], [8, 8, 8, 8], [255, 255, 255, 255]));
scene("shadow open", (s) => s.shadow([24, 24, 70, 64], [6, 6, 6, 6], 3, 6, 8, 0, SHADE));
scene("shadow spread", (s) => s.shadow([30, 30, 66, 60], [10, 10, 10, 10], 4, 0, 0, 5, [30, 60, 220, 200]));
scene("shadow sharp", (s) => s.shadow([20, 20, 60, 60], [0, 0, 0, 0], 0, 10, 10, 0, BLACK).shadow([66, 10, 90, 34], [0, 0, 0, 0], 1.5, 0, 3, 0, SHADE));
scene("shadow small", (s) => s.shadow([44, 44, 52, 50], [3, 3, 3, 3], 7, 0, 0, 2, [0, 0, 0, 255]));

// Random scenes
const color = (): RGBA => [r.int(0, 255), r.int(0, 255), r.int(0, 255), r.pick([255, 255, 180, 90])];
const point = () => [r.range(-10, 106), r.range(-10, 106)] as const;
const blob = () => {
  const p = path();
  for (let k = r.int(1, 2); k > 0; k--) {
    p.M(...point());
    for (let i = r.int(1, 6); i > 0; i--) r.pick([() => p.L(...point()), () => p.Q(...point(), ...point()), () => p.C(...point(), ...point(), ...point())])();
    if (r.next() < 0.5) p.Z();
  }
  return p;
};
for (let i = 0; i < 24; i++) scene(`random fill ${i}`, (s) => s.fill(blob(), color(), r.int(0, 1)).fill(blob(), color(), r.int(0, 1)), WHITE, i % 2 ? 8 : 1);
for (let i = 0; i < 36; i++) {
  scene(`random stroke ${i}`, (s) => {
    const dash = r.next() < 0.4 ? Array.from({ length: r.int(1, 4) }, () => r.range(1, 20)) : [];
    s.rotate(r.range(0, 6)).stroke(blob(), { width: r.pick([0.5, 1, 2, 4, 9, 20]), cap: r.int(0, 2), join: r.int(0, 2), miter: r.pick([2, 10]), dash, offset: r.range(-20, 20) }, color()).pop();
  }, WHITE, i % 2 ? 8 : 1);
}

writeFixture("raster", "scenes", cases);
writeFileSync(resolve(import.meta.dir, "../app/raster/fixtures/scenes.rgba.deflate"), deflateRawSync(Buffer.concat(sheet), { level: 9 }));
console.log(`${cases.length} scenes`);
