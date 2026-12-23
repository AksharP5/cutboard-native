/** Where scrollbars, the lasso, the label of an ellipse's sweep and the handle of a wrapped text go. */
import { arrayToMap } from "@excalidraw/common";
import { getDefaultAppState } from "@excalidraw/excalidraw/appState";
import { LassoPath } from "@excalidraw/excalidraw/lasso/LassoPath";
import { getEllipseArcSweepLabelPosition } from "@excalidraw/excalidraw/renderer/renderEllipseArc";
import { getScrollBars } from "@excalidraw/excalidraw/scene/scrollbars";
import { getTextAutoResizeHandle, isPointHittingTextAutoResizeHandle } from "@excalidraw/excalidraw/textAutoResizeHandle";

import { rng, writeFixture } from "./fixture";
import { cut, elementMaker } from "./shape-scene";

const r = rng(4711);
const make = elementMaker(r, 400);
const zoom = () => r.pick([0.1, 0.5, 1, 1, 1.37, 3, 12]);

let safeArea: Record<string, string> = {};
Object.assign(globalThis, {
  document: { documentElement: {} }, getComputedStyle: () => ({ getPropertyValue: (name: string) => safeArea[name] ?? "" }),
});

const scrollBars = Array.from({ length: 60 }, () => {
  const element = make("rectangle", { x: cut(r.range(-900, 900)), y: cut(r.range(-900, 900)), width: cut(r.range(1, 3000)), height: cut(r.range(1, 2000)), angle: 0 });
  const safe = r.next() < 0.3 ? { top: 20, right: 0, bottom: 34, left: 7 } : { top: 0, right: 0, bottom: 0, left: 0 };
  safeArea = { "--sat": `${safe.top}px`, "--sab": `${safe.bottom}px`, "--sal": `${safe.left}px`, "--sar": `${safe.right}px` };
  const view = { width: r.int(300, 2000), height: r.int(300, 1500), zoom: zoom(), scrollX: cut(r.range(-900, 900)), scrollY: cut(r.range(-900, 900)) };
  const appState: any = { ...getDefaultAppState(), zoom: { value: view.zoom }, scrollX: view.scrollX, scrollY: view.scrollY };
  const bars = getScrollBars(arrayToMap([element]) as any, view.width, view.height, appState);
  const { x, y, width, height } = element;
  return { content: [x, y, x + width, y + height], safe, view, bars };
});

const lassos = Array.from({ length: 40 }, (_, i) => {
  const attributes: Record<string, string> = {};
  const now = cut(r.range(0, 5000));
  const view = { zoom: r.pick([0.5, 1, 2.2]), scrollX: cut(r.range(-50, 50)), scrollY: cut(r.range(-50, 50)) };
  const app: any = {
    ownerDocument: { createElementNS: () => ({ setAttribute: (name: string, value: string) => (attributes[name] = value) }), timeline: { currentTime: now } },
    state: { zoom: { value: view.zoom }, scrollX: view.scrollX, scrollY: view.scrollY, offsetLeft: 0, offsetTop: 0 },
    ownerWindow: { requestAnimationFrame: () => 0, cancelAnimationFrame: () => {} },
  };
  const lasso: any = new LassoPath(app, () => "#6965db");
  let [x, y] = [r.range(0, 300), r.range(0, 300)];
  const points: number[][] = [];
  for (let n = i < 6 ? i + 1 : r.int(3, 30); n > 0; n--) {
    points.push([cut(x), cut(y)]);
    const step = r.pick([2, 10, 60]);
    x += r.range(-step, step);
    y += r.range(-step, step);
  }
  lasso.start = () => {};
  lasso.startPath(points[0]![0], points[0]![1]);
  for (const [px, py] of points.slice(1)) lasso.addPointToPath(px, py);
  lasso.onFrame();
  return { points, now, view, d: attributes.d ?? "", offset: attributes["stroke-dashoffset"] ?? null };
});

const labels = Array.from({ length: 80 }, () => {
  const element: any = make("ellipse", {
    x: cut(r.range(-200, 200)), y: cut(r.range(-200, 200)), width: cut(r.range(10, 300)), height: cut(r.range(10, 300)), angle: cut(r.range(0, 6)),
    arc: r.next() < 0.1 ? null : { start: cut(r.range(0, 6)), sweep: cut(r.range(0.05, 6.1)) }, roundness: null,
  });
  const size = { width: cut(r.range(20, 60)), height: 18 };
  const scale = zoom();
  return { element, size, zoom: scale, at: getEllipseArcSweepLabelPosition(element, arrayToMap([element]) as any, size, scale) };
});

const handles = Array.from({ length: 40 }, () => {
  const element: any = make("text", { width: cut(r.range(10, 300)), height: cut(r.range(5, 60)), angle: cut(r.range(0, 6)), text: "a" });
  const scale = zoom();
  const handle = getTextAutoResizeHandle(element, scale, "desktop");
  const near = handle ? handle.center.map((c) => c + r.range(-12, 12) / scale) : [0, 0];
  return { element, zoom: scale, handle, near, hit: isPointHittingTextAutoResizeHandle({ x: near[0]!, y: near[1]! }, element, scale, "desktop") };
});

writeFixture("render", "numbers", { scrollBars, lassos, labels, handles });
