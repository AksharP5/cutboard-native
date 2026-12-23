import { arrayToMap } from "@excalidraw/common";
import { deepCopyElement } from "@excalidraw/element/duplicate";
import { getCommonBounds, getElementBounds } from "@excalidraw/element/bounds";
import { getResizeArrowDirection, getResizeOffsetXY, transformElements } from "@excalidraw/element/resizeElements";

import { rng, writeFixture } from "./fixture";
import { cut, elementMaker, TYPES, type AnyElement } from "./shape-scene";
import { withBrowserText } from "./text-metrics";
import { round } from "./text-scene";
import { choose, HANDLES, isFrame, selecting, textScene, transformed } from "./transform-scene";

process.env.MODE = "test";

/** Drags the handle of the selection through a few places, some of them past the opposite side or on it. */
function resize(r: ReturnType<typeof rng>, all: AnyElement[], ids: string[], handle: string) {
  const chosen = all.filter((e) => ids.includes(e.id));
  // Drawing them has cached bounds that take labels into account.
  for (const e of all) getElementBounds(e, arrayToMap(all) as any);
  const [x1, y1, x2, y2] = getCommonBounds(chosen);
  const reach = (from: number, to: number) => {
    const t = r.next() < 0.03 ? 0 : r.pick([r.range(0.6, 1.8), r.range(0.02, 1), r.range(-1.4, 0)]);
    return cut(from + (to - from) * t);
  };
  const flags = [r.next() < 0.4, r.next() < 0.35, r.next() < 0.4] as const;
  const moves = Array.from({ length: r.int(1, 3) }, () =>
    handle === "rotation"
      ? [cut(r.range(x1 - 100, x2 + 100)), cut(r.range(y1 - 100, y2 + 100))]
      : [handle.includes("w") ? reach(x2, x1) : reach(x1, x2), handle.includes("n") ? reach(y2, y1) : reach(y1, y2)]);
  const center = [cut((x1 + x2) / 2), cut((y1 + y2) / 2)];
  const p = [cut(r.range(-200, 200)), cut(r.range(-200, 200))] as const;
  const grab = getResizeOffsetXY(handle as any, chosen, arrayToMap(all) as any, ...p).map(round);
  const toEnd = chosen.length === 1 && chosen[0].points && chosen[0].type !== "freedraw" ? getResizeArrowDirection(handle as any, chosen[0]) === "end" : null;
  return {
    ids, handle, flags, moves, center, at: p, grab, toEnd,
    ...transformed(all, (scene) => {
      const originals = new Map([...scene.getNonDeletedElementsMap().values()].map((e) => [e.id, deepCopyElement(e)])) as any;
      for (const [x, y] of moves) {
        const selected = scene.getSelectedElements({ selectedElementIds: selecting(ids) });
        transformElements(originals, handle as any, selected, scene, flags[0], flags[1], flags[2], x!, y!, center[0]!, center[1]!);
      }
    }),
  };
}

const single = await withBrowserText(() => {
  const r = rng(4242);
  const cases = [];
  for (const [t, type] of TYPES.entries()) {
    for (const handle of HANDLES) {
      if (handle === "rotation" && (type === "frame" || type === "magicframe")) continue;
      for (let k = 0; k < 3; k++) {
        const all = textScene(r, { count: [2, 4], frames: [0, 0], types: [type, type, "arrow", "rectangle"], elbows: k > 0 });
        const own = all.filter((e) => e.type === type && !e.elbowed && !e.containerId);
        if (type === "frame" || type === "magicframe") {
          const frame = elementMaker(r, 100)(type, { id: "f" });
          own.push(frame);
          all.push(frame);
        }
        if (type === "image" && own.length) own[0].scale = r.pick([[1, 1], [-1, 1], [1, -1]]);
        if (own.length) cases.push(resize(r, all, [r.pick(own).id], handle));
      }
    }
    void t;
  }
  return cases;
});
writeFixture("shape", "transform-resize", single);

const multiple = await withBrowserText(() => {
  const r = rng(5151);
  const cases = [];
  for (let n = 0; n < 270; n++) {
    const upright = r.next() < 0.5;
    const all = textScene(r, { count: [3, 8], frames: [0, 1], upright: upright ? 1 : 0.4, ...(n % 3 ? {} : { types: TYPES.filter((t) => t !== "text") }) });
    // Without groups, so that the sides are free.
    if (n % 3 === 0) for (const e of all) e.groupIds = [];
    let { ids } = choose(r, all, 0.6);
    if (ids.length < 2) ids = all.filter((e) => !e.containerId).map((e) => e.id);
    const handle = HANDLES[n % 9]!;
    if (ids.length < 2 || (handle === "rotation" && all.some(isFrame))) continue;
    cases.push(resize(r, all, ids, handle));
  }
  return cases;
});
writeFixture("shape", "transform-resize-multiple", multiple);
