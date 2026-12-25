import { free, keyedCases, spot } from "../lines";
import { moves, randomScene } from "../random";
import type { Case, Recorder } from "../recorder";
import type { Move, Rng } from "../random";

const { undo, redo, click, drag, escape } = moves;
type Path = [number, number][];

const between = ([x1, y1]: [number, number], [x2, y2]: [number, number], steps: number): Path =>
  Array.from({ length: steps }, (_, i) => [x1 + ((x2 - x1) * (i + 1)) / steps, y1 + ((y2 - y1) * (i + 1)) / steps]);
const through = (points: Path, steps: number): Path => points.slice(1).reduce<Path>((path, point) => [...path, ...between(path.at(-1)!, point, steps)], [points[0]!]);

const around = (rng: Rng, x: number, y: number): Path => {
  const [w, h] = [rng.int(40, 260), rng.int(40, 220)];
  const steps = rng.int(4, 9);
  const kind = rng.pick(["rectangle", "diamond", "ellipse", "triangle"] as const);
  if (kind === "rectangle") return through([[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]], steps);
  if (kind === "diamond") return through([[x + w / 2, y], [x + w, y + h / 2], [x + w / 2, y + h], [x, y + h / 2], [x + w / 2, y]], steps);
  if (kind === "triangle") return through([[x, y], [x + w, y], [x + w / 2, y + h], [x, y]], steps);
  return Array.from({ length: 30 }, (_, i) => [x + w / 2 + (Math.cos(i / 4.7) * w) / 2, y + h / 2 + (Math.sin(i / 4.7) * h) / 2]);
};
const along = (rng: Rng, from: [number, number], to: [number, number]): Path => {
  const shaft = through([from, to], rng.int(8, 20));
  if (rng.chance(0.4)) return shaft;
  const length = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
  const turn = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const arm = (sign: number): [number, number] => [to[0] - length * 0.3 * Math.cos(turn + (sign * Math.PI) / 6), to[1] - length * 0.3 * Math.sin(turn + (sign * Math.PI) / 6)];
  return [...shaft, ...between(to, arm(1), 8), ...between(arm(1), to, 8), ...between(to, arm(-1), 8)];
};
const scribble = (rng: Rng, [x, y]: [number, number]): Path => Array.from({ length: rng.int(1, 14) }, (_, i) => [x + (i % 2 ? 1 : -1) * rng.int(0, 40), y + i * rng.int(0, 8)]);

/** Draws along a path with an unsteady hand. */
const follow = async (r: Recorder, rng: Rng, path: Path) => {
  const shake = rng.pick([0, 0, 1, 3]);
  const at = ([x, y]: [number, number]): [number, number] => [
    Math.min(1360, Math.max(40, Math.round(x + rng.range(-shake, shake)))), Math.min(860, Math.max(40, Math.round(y + rng.range(-shake, shake)))),
  ];
  await r.tool("autoshape", rng.chance(0.1) ? { locked: true } : {});
  const start = at(path[0]!);
  await r.move(...start, { wait: 700 });
  await r.down(...start);
  let last = start;
  for (const point of path.slice(1)) await r.move(...(last = at(point)), { wait: 8 });
  await r.up(...last);
};
const closed: Move = (r, rng) => follow(r, rng, around(rng, rng.int(100, 1000), rng.int(80, 600)));
const line: Move = (r, rng) => follow(r, rng, along(rng, spot(r, rng), spot(r, rng)));
const nothing: Move = (r, rng) => follow(r, rng, scribble(rng, free(rng)));
const again: Move = async (r, rng) => {
  await follow(r, rng, around(rng, rng.int(100, 1000), rng.int(80, 600)));
  await r.press(rng.pick(["Escape", "Enter", "v"]));
};
const hands = [closed, closed, line, line, nothing, again, undo, redo, click, drag, escape];

export const cases: Case[] = [
  ...keyedCases("sketches", 14, 5, () => ({}), hands),
  ...keyedCases("sketches among shapes", 18, 5, rng => ({ elements: randomScene(rng, { count: 4 }) }), hands),
  ...keyedCases("sketches in frames", 8, 5, rng => ({ elements: randomScene(rng, { count: 3, frames: true }) }), hands),
  ...keyedCases("sharp sketches", 6, 5, () => ({ state: { currentItemRoundness: "sharp" as const, currentItemArrowType: "elbow" as const } }), hands),
];
