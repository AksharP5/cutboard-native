import { syncInvalidIndices } from "@excalidraw/element";
import type { ExcalidrawElement } from "@excalidraw/element/types";

import { API } from "../../helpers/api";
import { labelled, moves, randomCases } from "../random";
import type { Rng } from "../random";

/** Shapes joined by straight and bent arrows, some of them labelled. */
const diagram = (rng: Rng): ExcalidrawElement[] => {
  const shapes: ExcalidrawElement[] = [];
  for (let i = 0; i < 4; i++) {
    const base = {
      id: `s${i}`, x: 220 + (i % 2) * 420 + rng.int(-40, 40), y: 160 + Math.floor(i / 2) * 330 + rng.int(-40, 40),
      width: rng.int(90, 180), height: rng.int(70, 140), backgroundColor: rng.chance(0.6) ? "#a5d8ff" : "transparent",
      type: rng.pick(["rectangle", "diamond", "ellipse"] as const), angle: rng.chance(0.2) ? rng.range(0, 6) : 0,
    };
    shapes.push(...(rng.chance(0.3) ? labelled(base, "Box") : [API.createElement(base)]));
  }
  const arrows: ExcalidrawElement[] = [];
  for (const [from, to] of [["s0", "s1"], ["s1", "s3"], ["s2", "s0"], ["s2", "s3"]] as const) {
    if (rng.chance(0.25)) continue;
    const [a, b] = [from, to].map(id => shapes.find(shape => shape.id === id)! as any);
    const [x, y] = [a.x + a.width / 2, a.y + a.height / 2];
    const end = [b.x + b.width / 2 - x, b.y + b.height / 2 - y];
    const id = `${from}${to}`;
    const bind = (element: any) => { element.boundElements = [...(element.boundElements ?? []), { id, type: "arrow" }]; };
    bind(a);
    if (rng.chance(0.85)) bind(b);
    const isBound = b.boundElements?.some((one: any) => one.id === id);
    arrows.push(API.createElement({
      type: "arrow", id, x, y, width: Math.abs(end[0]!), height: Math.abs(end[1]!),
      points: (rng.chance(0.3) ? [[0, 0], [end[0]! / 2 + 60, end[1]! / 2 - 40], end] : [[0, 0], end]) as any,
      startBinding: { elementId: from, fixedPoint: [0.5001, 0.5001], mode: "orbit" } as any,
      endBinding: isBound ? ({ elementId: to, fixedPoint: [0.5001, 0.5001], mode: rng.pick(["orbit", "inside"]) } as any) : null,
    }));
  }
  return syncInvalidIndices([...shapes, ...arrows]) as ExcalidrawElement[];
};

const { click, drag, handle, nudge, undo, redo, box } = moves;

export const cases = randomCases("joined shapes", 40, 7, rng => ({ elements: diagram(rng), state: { objectsSnapModeEnabled: rng.chance(0.2) } }),
  [click, click, drag, drag, drag, handle, handle, nudge, undo, redo, box]);
