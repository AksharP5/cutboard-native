/**
 * Upstream's exports of random scenes with random options.
 *
 *   bun oracle/render-export.ts            writes `app/render/fixtures/exports.json`
 *   bun oracle/render-export.ts <count>    the same with that many SVGs, in hundreds
 */
import { deflateSync } from "node:zlib";

import { runPage } from "./render-browser";
import { rng, writeFixture } from "./fixture";
import { randomScene } from "./render-scene";
import { cut } from "./shape-scene";

const count = Number(process.argv[2] ?? 200);
type Rng = ReturnType<typeof rng>;

const TEXTS = [
  "a < b && c > d", "\"quoted\" 'text'", "no\u00a0break", "tab\there", "\u0633\u0644\u0627\u0645 world", "\u05e9\u05dc\u05d5\u05dd", "  spaces  ", "line\r\nbreak\n\nand more",
  "<b>bold</b>", "&nbsp; &amp;", "\u4f60\u597d", "\ud83d\ude00 smile", "",
];
const LINKS = [
  "https://example.com/?q=\"x\"&y=<z>", "excalidraw.com/?element=e1", "mailto:someone@example.com", "example.com", "javascript:alert(1)", "/local/path", "https://a.b/c d", "#here",
];

const INDEX = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

function document(r: Rng, options: Parameters<typeof randomScene>[2] = {}) {
  const { elements, files } = randomScene(r, r.int(1, 9), options);
  const ids = new Set();
  elements.forEach((e, i) => {
    if (ids.has(e.id)) e.id += "-again";
    ids.add(e.id);
    e.index = `a${INDEX[i]}`;
    if (e.type === "text" && r.next() < 0.3) e.text = e.originalText = r.pick(TEXTS);
    if (r.next() < 0.1) e.link = r.pick(LINKS);
    if (e.type === "image" && r.next() < 0.3) e.fileId = r.pick(Object.keys(files).concat(e.fileId));
    if (r.next() < 0.04) e.isDeleted = true;
    if (r.next() < 0.03) Object.assign(e, { strokeColor: r.pick(["red", "rgb(10, 20, 30)", "rgba(1,2,3,0.5)", "hsl(120 50% 40%)", "currentColor", "#abc", "transparent"]) });
  });
  return { type: "excalidraw", version: 2, source: "x", appState: { viewBackgroundColor: r.pick(["#ffffff", "#ffffff", "#fdf8f6", "transparent", "#1e1e1e"]), gridSize: 20 }, elements, files };
}

function sizing(r: Rng): Record<string, unknown> {
  const kind = r.next();
  if (kind < 0.55) return {};
  if (kind < 0.65) return { maxWidthOrHeight: r.pick([0, 15, 100, 333, 5000]) };
  if (kind < 0.75) return { widthOrHeight: r.pick([0, 15, 100, 333, 1234.5]) };
  const some = <T>(value: () => T) => (r.next() < 0.5 ? value() : undefined);
  return {
    width: some(() => r.pick([12, 100, cut(r.range(30, 900))])), height: some(() => r.pick([12, 100, cut(r.range(30, 900))])),
    x: some(() => cut(r.range(-200, 200))), y: some(() => cut(r.range(-200, 200))), origin: r.pick([undefined, "canvas", "content"]),
    fit: r.pick([undefined, undefined, "none", "contain"]), position: r.pick([undefined, "center", "topLeft"]),
  };
}

function options(r: Rng, doc: ReturnType<typeof document>) {
  const frames = doc.elements.filter((e) => ["frame", "magicframe"].includes(e.type) && !e.isDeleted);
  return {
    theme: r.pick([undefined, "light", "dark"]), canvasBackgroundColor: r.pick([undefined, undefined, false, "#ffec99", "red"]),
    padding: r.pick([undefined, undefined, 0, 25, 7.5]), scale: r.pick([undefined, undefined, 1, 2, 0.7]), ...sizing(r),
    frames: r.next() < 0.3 ? { name: r.next() < 0.5, outline: r.next() < 0.5, clip: r.next() < 0.5 } : undefined,
    frame: frames.length && r.next() < 0.4 ? r.pick(frames).id : undefined,
  };
}

const cases: any[] = [];
for (let i = 0; i < count; i++) {
  const r = rng(31000 + i);
  const doc = document(r, { pictures: [12, 10] });
  cases.push({
    type: "svg", doc,
    config: { ...options(r, doc), embedScene: r.next() < 0.15, reuseImages: r.pick([undefined, true, false]), renderEmbeddables: r.pick([undefined, true]) },
  });
}
for (let i = 0; i < 16; i++) {
  const r = rng(52000 + i);
  const doc = document(r, { area: 180 });
  cases.push({ type: "png", doc, config: { ...options(r, doc), embedScene: i % 4 === 0 } });
}
// Reading blobs uses up the virtual time a page has.
const exported: string[] = [];
for (let at = 0; at < cases.length; ) {
  const size = cases[at].type === "svg" ? 100 : 4;
  exported.push(...(await runPage<unknown, string[]>("render-export-page.ts", cases.slice(at, at + size))));
  at += size;
}
writeFixture("render", "exports", cases.map((c, i) => ({
  ...c, exported: c.type === "svg" ? deflateSync(exported[i]!).toString("base64") : exported[i],
})));
