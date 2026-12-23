import { arrayToMap } from "@excalidraw/common";
import { deepCopyElement } from "@excalidraw/element/duplicate";
import { dragNewElement, dragSelectedElements, getDragOffsetXY } from "@excalidraw/element/dragElements";

import { rng, writeFixture } from "./fixture";
import { cut, elementMaker } from "./shape-scene";
import { withBrowserText } from "./text-metrics";
import { brief, changed, FAMILIES, round } from "./text-scene";
import { choose, isFrame, selecting, textScene, transformed } from "./transform-scene";

process.env.MODE = "test";

const fixture = await withBrowserText(() => {
  const r = rng(60606);
  const drags = Array.from({ length: 280 }, (_, n) => {
    // Then frames with arrows in them that are bound outside.
    const framed = n >= 220;
    const all = textScene(r, { count: [2, 9], area: 220, ...(framed ? { frames: [1, 1], types: ["arrow", "arrow", "rectangle", "ellipse"] } : {}) });
    let { ids } = choose(r, all, 0.35);
    if (framed) {
      const frame = all.find(isFrame)!;
      for (const e of all) if (e.type === "arrow" && r.next() < 0.7) e.frameId = frame.id;
      ids = [frame.id];
    }
    const wide = r.next() < 0.7;
    const moves = Array.from({ length: r.int(1, 3) }, () => {
      const reach = r.pick([6, 60, 200]);
      const near = () => cut(r.range(-reach, reach));
      return { by: [near(), near()], snap: r.next() < 0.6 ? [0, 0] : [r.pick([0, 3.5, -2]), r.pick([0, 1.25])], grid: r.pick([null, null, 20, 7.5]) };
    });
    return {
      ids, wide, moves,
      ...transformed(all, (scene) => {
        const map = scene.getNonDeletedElementsMap();
        const originalElements = new Map([...map.values()].map((e) => [e.id, deepCopyElement(e)])) as any;
        const selected = () => scene.getSelectedElements({ selectedElementIds: selecting(ids), includeBoundTextElement: wide, includeElementsInFrames: wide });
        for (const { by, snap, grid } of moves) {
          dragSelectedElements({ originalElements }, selected(), { x: by[0]!, y: by[1]! }, scene, { x: snap[0]!, y: snap[1]! }, grid as any);
        }
      }),
    };
  });

  const news = Array.from({ length: 220 }, () => {
    const type = r.pick(["rectangle", "text", "text", "image", "stickynote", "ellipse", "line", "frame", "selection"] as const);
    const e = elementMaker(r, 100)(type === "selection" ? "rectangle" : type, { angle: 0, width: 0, height: 0, fontSize: r.pick([16, 20, 36]), fontFamily: r.pick(FAMILIES) });
    if (type === "selection") e.type = type;
    if (type !== "text") { delete e.fontSize; delete e.fontFamily; }
    const at = () => (r.next() < 0.1 ? 0 : cut(r.range(-150, 150)));
    const [originX, originY, x, y] = [at(), at(), at(), at()];
    const flags = [r.next() < 0.5, r.next() < 0.4] as const;
    const ratio = r.pick([null, null, 1.5, 0.25]);
    const offset = r.pick([null, null, { x: 3, y: -4.5 }]);
    const zoom = r.pick([1, 1, 0.3, 4]);
    const size = [Math.abs(x - originX), Math.abs(y - originY)] as const;
    const out = changed([e], (scene, by) => {
      dragNewElement({
        newElement: by.get(e.id), elementType: type as any, originX, originY, x, y, width: size[0], height: size[1], shouldMaintainAspectRatio: flags[0],
        shouldResizeFromCenter: flags[1], zoom: zoom as any, scene, widthAspectRatio: ratio, originOffset: offset,
      });
      delete by.get(e.id).initialWidth;
      delete by.get(e.id).initialHeight;
    });
    return { type, at: [originX, originY, x, y], flags, ratio, offset: offset && [offset.x, offset.y], zoom, before: out.before, after: out.after.map(({ version: _, ...e }) => e) };
  });

  const grabs = Array.from({ length: 30 }, () => {
    const all = textScene(r, { count: [2, 5] }).filter((e) => !e.containerId && !e.boundElements?.some((b: any) => b.type === "text"));
    const p = [cut(r.range(-200, 200)), cut(r.range(-200, 200))] as const;
    return { before: all.map(brief), at: p, out: getDragOffsetXY([...arrayToMap(all).values()] as any, ...p).map(round) };
  });
  return { drags, news, grabs };
});
writeFixture("shape", "transform-drag", fixture);
