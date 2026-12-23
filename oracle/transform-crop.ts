import { arrayToMap } from "@excalidraw/common";
import { getElementAbsoluteCoords } from "@excalidraw/element/bounds";
import * as crop from "@excalidraw/element/cropElement";
import { createPlaceholderEmbeddableLabel } from "@excalidraw/element/embeddable";
import { clamp, pointFrom, pointRotateRads, vector, vectorDot, vectorFromPoint, vectorNormalize, vectorSubtract } from "@excalidraw/math";

import { rng, writeFixture } from "./fixture";
import { cut, elementMaker, type AnyElement } from "./shape-scene";
import { withBrowserText } from "./text-metrics";
import { brief, round } from "./text-scene";
import { HANDLES } from "./transform-scene";

process.env.MODE = "test";
const r = rng(818181);

/** What the crop editor does on a pointer move, which upstream has in the middle of its app. */
function moved(element: AnyElement, offset: { x: number; y: number }, image: { naturalWidth: number; naturalHeight: number }) {
  const uncroppedSize = crop.getUncroppedWidthAndHeight(element);
  const instantDragOffset = vector(offset.x, offset.y);
  instantDragOffset[0] *= image.naturalWidth / uncroppedSize.width;
  instantDragOffset[1] *= image.naturalHeight / uncroppedSize.height;
  const [x1, y1, x2, y2, cx, cy] = getElementAbsoluteCoords(element, new Map());
  const corner = (x: number, y: number) => vectorFromPoint(pointRotateRads(pointFrom(x, y), pointFrom(cx, cy), element.angle));
  const topEdge = vectorNormalize(vectorSubtract(corner(x2, y1), corner(x1, y1)));
  const leftEdge = vectorNormalize(vectorSubtract(corner(x1, y2), corner(x1, y1)));
  const offsetVector = vector(vectorDot(instantDragOffset, topEdge), vectorDot(instantDragOffset, leftEdge));
  return {
    x: clamp(element.crop.x - offsetVector[0] * Math.sign(element.scale[0]), 0, image.naturalWidth - element.crop.width),
    y: clamp(element.crop.y - offsetVector[1] * Math.sign(element.scale[1]), 0, image.naturalHeight - element.crop.height),
  };
}

const numbers = (e: AnyElement | null) =>
  e && [e.x, e.y, e.width, e.height, ...(e.crop ? [e.crop.x, e.crop.y, e.crop.width, e.crop.height, e.crop.naturalWidth, e.crop.naturalHeight] : [])].map(round);

const crops = Array.from({ length: 400 }, (_, n) => {
  const natural = [r.int(40, 2000), r.int(40, 2000)] as const;
  const cropped = r.next() < 0.7;
  const part = (size: number) => {
    const width = cut(r.next() < 0.2 ? size : r.range(size * 0.1, size));
    return [cut(r.next() < 0.2 ? 0 : r.range(0, size - width)), width] as const;
  };
  const [[x, width], [y, height]] = [part(natural[0]), part(natural[1])];
  const e = elementMaker(r, 200)("image", {
    scale: [r.pick([1, 1, -1]), r.pick([1, 1, -1])],
    crop: cropped ? { x, y, width, height, naturalWidth: natural[0], naturalHeight: natural[1] } : null,
  });
  const map = arrayToMap([e]) as any;
  const handle = HANDLES.filter((h) => h !== "rotation")[n % 8]!;
  const pointer = [cut(e.x + r.range(-0.6, 1.6) * e.width), cut(e.y + r.range(-0.6, 1.6) * e.height)] as const;
  const flags = [r.next() < 0.4, r.next() < 0.35] as const;
  const mirrored = r.next() < 0.3;
  const by = { x: cut(r.range(-60, 60)), y: cut(r.range(-60, 60)) };
  const inside = crop.getFlipAdjustedCropPosition(e, true);
  return {
    e: brief(e), handle, natural, pointer, flags, mirrored, by: [by.x, by.y],
    cropped: numbers(crop.cropElement(e, map, handle, ...natural, ...pointer, { shouldResizeFromCenter: flags[0], shouldMaintainAspectRatio: flags[1] })),
    uncropped: numbers(crop.uncropElementSides(e, map, handle, mirrored)),
    whole: e.crop ? numbers(crop.getUncroppedImageElement(e, map)) : null,
    inside: inside && [round(inside.x), round(inside.y)],
    moved: e.crop ? Object.values(moved(e, by, { naturalWidth: natural[0], naturalHeight: natural[1] })).map(round) : null,
  };
});

const labels = await withBrowserText(() => {
  const r = rng(424);
  return Array.from({ length: 60 }, () => {
    const e = elementMaker(r, 200)(r.pick(["embeddable", "embeddable", "iframe"] as const), {
      strokeColor: r.pick(["#e03131", "transparent"]), link: r.pick([null, "", "https://example.com/a/b?c=d", "https://www.youtube.com/watch?v=gkGMXY0wekg&t=10s", "x"]),
      width: cut(r.range(30, 700)),
    });
    const label = createPlaceholderEmbeddableLabel(e) as AnyElement;
    return { e: brief(e), label: brief({ ...label, id: "" }) };
  });
});
writeFixture("shape", "transform-crop", { crops, labels });
