/** Writes `app/render/fixtures/pictures.json`: scenes, and the pictures upstream's own renderer makes of them in headless Chromium. */
import { rng, writeFixture } from "./fixture";
import { runPage } from "./render-browser";
import { overlayCases } from "./render-overlay";
import { randomScene, sceneMaker } from "./render-scene";
import { svgPictures } from "./render-svg-images";

type View = {
  dpr: number; theme: "light" | "dark"; zoom: number; scrollX: number; scrollY: number; width: number; height: number; grid: boolean;
  background: string; overlay?: Record<string, unknown>;
};
const cases: { name: string; doc: any; view: View }[] = [];
/** Only a part of each scene shows, to keep the file small. */
const [W, H] = [320, 240];
const base: View = { dpr: 1, theme: "light", zoom: 1, scrollX: W / 2, scrollY: H / 2, width: W, height: H, grid: false, background: "#ffffff" };
const push = (name: string, scene: { elements: any[]; files: any }, view: Partial<View> = {}) => {
  cases.push({ name, doc: { type: "excalidraw", version: 2, source: "x", appState: {}, ...scene }, view: { ...base, ...view } });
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
  for (const [name, svg] of Object.entries(svgPictures)) {
    const m = sceneMaker(rng(16), { opacity: false, links: false });
    const element = m.image({ x: -100, y: -75, width: 200, height: 150, angle: 0, crop: null, roundness: null, scale: [1, 1], strokeColor: "transparent", backgroundColor: "transparent" });
    const files = { [element.fileId]: { id: element.fileId, mimeType: "image/svg+xml", dataURL: `data:image/svg+xml;base64,${btoa(svg)}`, created: 1 } };
    const small = { width: 200, height: 150, scrollX: 100, scrollY: 75 };
    push(`svg ${name}`, { elements: [element], files }, small);
    push(`svg ${name} dark`, { elements: [element], files }, { ...small, theme: "dark" });
  }
  push("grid", { elements: [], files: {} }, { grid: true, scrollX: 7, scrollY: 13.4 });
  push("grid zoomed", { elements: [], files: {} }, { grid: true, scrollX: 7, scrollY: 13.4, zoom: 1.37, dpr: 2 });
  push("grid far", { elements: [], files: {} }, { grid: true, scrollX: 7, scrollY: 13.4, zoom: 0.4, theme: "dark" });
}
for (const { name, scene, view } of overlayCases(W, H)) push(name, scene, view);
for (let i = 0; i < 10; i++) {
  const r = rng(9000 + i);
  push(`scene ${i}`, randomScene(r, r.int(6, 24)), {
    dpr: i > 1 ? 1 : r.pick([1, 1, 2]), theme: r.pick(["light", "dark"]), zoom: r.pick([1, 1, 0.5, 0.83, 1.5, 2.4]), scrollX: W * r.range(0.2, 0.6), scrollY: H * r.range(0.2, 0.6),
    background: r.pick(["#ffffff", "#ffffff", "#fdf8f6"]),
  });
}
const pictures = await runPage<unknown, string[]>("render-browser-page.ts", cases);
writeFixture("render", "pictures", cases.map((c, i) => ({ ...c, picture: pictures[i] })));
