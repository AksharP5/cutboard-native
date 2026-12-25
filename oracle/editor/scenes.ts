/** Scenes written by hand. */
import { ROUNDNESS } from "@excalidraw/common";
import { syncInvalidIndices } from "@excalidraw/element";
import type { ExcalidrawElement } from "@excalidraw/element/types";

import { API } from "../helpers/api";
import { inView, labelled, onScreen, textAt } from "./random";

import type { Move } from "./random";

/** With indices, which the scene insists on. */
export const inOrder = (elements: ExcalidrawElement[]) => syncInvalidIndices(elements) as ExcalidrawElement[];

export const arrow = (id: string, x: number, y: number, points: [number, number][], more = {}) =>
  API.createElement({ type: "arrow", id, x, y, points: points as any, width: Math.abs(points.at(-1)![0]), height: Math.abs(points.at(-1)![1]), ...more } as any);

/** Every kind of element once, selected. */
export const zoo = () => {
  const target = API.createElement({ type: "rectangle", id: "target", x: 640, y: 210, width: 120, height: 90, angle: 0.4 as any,
    boundElements: [{ id: "bound", type: "arrow" }, { id: "elbow", type: "arrow" }] });
  return inOrder([
    ...labelled({ id: "box", type: "rectangle", x: 200, y: 150, width: 160, height: 90, angle: 0.3 as any }, "Label"),
    target,
    API.createElement({ type: "line", id: "line", x: 260, y: 420, width: 180, height: 70, points: [[0, 0], [90, -40], [180, 30]] as any, roundness: { type: ROUNDNESS.PROPORTIONAL_RADIUS } }),
    API.createElement({ type: "freedraw", id: "pen", x: 520, y: 440, width: 90, height: 60, points: [[0, 0], [20, 30], [60, 10], [90, 60]] as any }),
    arrow("bound", 380, 200, [[0, 0], [120, 40], [250, 50]], { endBinding: { elementId: "target", fixedPoint: [0.2, 0.5001], mode: "orbit" } }),
    arrow("free", 420, 560, [[0, 0], [100, -80]], { startArrowhead: "circle" }),
    arrow("elbow", 900, 250, [[0, 0], [-70, 0], [-70, 60], [-140, 60]], { elbowed: true, roundness: null, endBinding: { elementId: "target", fixedPoint: [1.04, 0.5001], mode: "orbit" } }),
    textAt("text", 820, 480, "some text", { angle: 0.7 } as any),
    API.createElement({ type: "ellipse", id: "pie", x: 940, y: 420, width: 140, height: 110, arc: { start: 0.4, sweep: 1.9 } } as any),
    API.createElement({ type: "image", id: "image", x: 700, y: 620, width: 100, height: 70, fileId: "file", scale: [-1, 1] } as any),
  ]);
};

export const picked = (...ids: string[]) => Object.fromEntries(ids.map(id => [id, true] as const));

/** `moves.into` that leaves texts alone, which it would start to edit. */
export const intoGroup: Move = async (r, rng) => {
  const grouped = r.elements.filter(element => element.groupIds.length && !element.locked && element.type !== "text" && !element.boundElements?.some(({ type }) => type === "text"));
  if (!grouped.length) return;
  const element = rng.pick(grouped);
  const [x, y] = onScreen(r, element.x + element.width / 2, element.y + 1).map(Math.round) as [number, number];
  if (!inView([x, y])) return;
  await r.click(x, y);
  const { zoom, scrollX, scrollY, selectedGroupIds } = r.h.state;
  const hit = (r.h.app as any).getElementAtPosition(x / zoom.value - scrollX, y / zoom.value - scrollY);
  if (!hit?.groupIds.some((id: string) => selectedGroupIds[id]) || hit.type === "text" || hit.boundElements?.some(({ type }: { type: string }) => type === "text")) return;
  await r.down(x, y, { wait: 60, clicks: 2 });
  await r.up(x, y, { wait: 60, clicks: 2 });
};
