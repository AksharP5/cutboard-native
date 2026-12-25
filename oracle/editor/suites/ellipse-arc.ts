import { syncInvalidIndices } from "@excalidraw/element";
import type { ExcalidrawEllipseElement } from "@excalidraw/element/types";
import type { Radians } from "@excalidraw/math";

import { API } from "../../helpers/api";
import { drawLine, KEY_MODS, keyedCases } from "../lines";
import { inView, moves, onScreen, randomDrag } from "../random";
import type { Case, Recorder } from "../recorder";
import type { Move, Rng } from "../random";

const { undo, redo, click, drag, handle, nudge, escape, hover } = moves;

const pies = (rng: Rng) => syncInvalidIndices(Array.from({ length: rng.int(1, 4) }, (_, i) => {
  const size = rng.int(80, 260);
  return API.createElement({
    type: "ellipse", id: `n${i}`, x: 150 + i * 280, y: rng.int(120, 500), width: size, height: rng.chance(0.5) ? size : rng.int(60, 240),
    angle: rng.chance(0.3) ? rng.range(0, 6.28) : 0, backgroundColor: rng.pick(["transparent", "#ffc9c9"]),
    arc: rng.chance(0.75) ? { start: rng.range(0, 6.28) as Radians, sweep: rng.range(0.1, 6.2) as Radians } : null,
  });
}));

const selected = (r: Recorder) => {
  const [element, other] = API.getSelectedElements();
  return !other && element?.type === "ellipse" ? (element as ExcalidrawEllipseElement) : null;
};

/** Somewhere along one of the two sides of the selected wedge. */
const onSide = (r: Recorder, rng: Rng): [number, number] | null => {
  const pie = selected(r);
  if (!pie) return null;
  const { start, sweep } = pie.arc ?? { start: 4.71, sweep: 0 };
  const [cx, cy] = [pie.x + pie.width / 2, pie.y + pie.height / 2];
  const at = rng.pick([start, start + sweep]);
  const reach = rng.pick([0.2, 0.5, 0.8, 1]);
  const [dx, dy] = [(Math.cos(at) * pie.width * reach) / 2, (Math.sin(at) * pie.height * reach) / 2];
  const [x, y] = onScreen(r, cx + dx * Math.cos(pie.angle) - dy * Math.sin(pie.angle), cy + dx * Math.sin(pie.angle) + dy * Math.cos(pie.angle));
  return [Math.round(x), Math.round(y)];
};

const pick: Move = async (r, rng) => {
  const pie = rng.pick(r.elements.filter(element => element.type === "ellipse"));
  if (!pie) return;
  const side = [pie.x + pie.width / 2, pie.y + pie.height / 2] as const;
  await r.click(...(onScreen(r, ...side).map(Math.round) as [number, number]), { wait: 700 });
};
const sweep: Move = async (r, rng) => {
  const at = onSide(r, rng);
  if (!at) return pick(r, rng);
  if (inView(at)) await randomDrag(r, rng, at, { reach: 160 });
};
const hoverSide: Move = async (r, rng) => {
  const at = onSide(r, rng);
  if (at) await r.move(...at, { mods: rng.pick(KEY_MODS), wait: 100 });
};
const slice: Move = async (r, rng) => {
  if (selected(r)) await r.action("convertToPieSlice");
  else await pick(r, rng);
};
const hands = [pick, sweep, sweep, sweep, hoverSide, slice, drawLine(["arrow"]), click, drag, handle, nudge, escape, hover, undo, redo];

export const cases: Case[] = [
  ...keyedCases("pies", 30, 9, rng => ({ elements: pies(rng) }), hands),
  ...keyedCases("pies on a grid", 8, 9, rng => ({ elements: pies(rng), state: { gridModeEnabled: true } }), hands),
];
