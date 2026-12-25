/** What a random hand does with lines and arrows. */
import { LinearElementEditor, isElbowArrow, isLinearElement } from "@excalidraw/element";
import type { ExcalidrawLinearElement } from "@excalidraw/element/types";

import { API } from "../helpers/api";
import { inView, moves, onScreen, randomCases, randomDrag, somewhere } from "./random";
import { HEIGHT, WIDTH } from "./recorder";

import type { Move, Rng } from "./random";
import type { Setup } from "./recorder";
import type { Recorder } from "./recorder";

type Spot = [number, number];

const MOD_KEYS = [["shift", "Shift"], ["ctrl", "Control"], ["alt", "Alt"]] as const;
const held = new WeakMap<Recorder, string>();

/** A recorder that presses and lets go of the modifier keys as a hand does, before events that have them. */
const withKeys = (r: Recorder): Recorder => {
  const hold = async (next = "") => {
    let mods = held.get(r) ?? "";
    for (const [name, key] of MOD_KEYS) {
      if (mods.includes(name) === next.includes(name)) continue;
      const up = mods.includes(name);
      mods = MOD_KEYS.map(([other]) => other).filter(other => (other === name ? !up : mods.includes(other))).join(" ");
      await r.key(key, { mods, up });
    }
    held.set(r, mods);
  };
  const point = (phase: "down" | "move" | "up"): Recorder["move"] => async (x, y, options) => {
    await hold(options?.mods);
    await r[phase](x, y, options);
  };
  const keyed: Pick<Recorder, "down" | "move" | "up" | "key"> = {
    down: point("down"),
    move: point("move"),
    up: point("up"),
    async key(key, options = {}) {
      if (MOD_KEYS.some(([, name]) => name === key)) held.set(r, options.mods ?? "");
      else await hold(options.mods);
      await r.key(key, options);
    },
  };
  return new Proxy(r, { get: (_, name) => (name in keyed ? keyed[name as keyof typeof keyed] : Reflect.get(r, name)) });
};

/** Random cases of hands that hold modifier keys down. */
export const keyedCases = (name: string, seeds: number, length: number, setup: (rng: Rng) => Setup, hands: Move[]) =>
  randomCases(name, seeds, length, setup, hands.map(hand => async (r: Recorder, rng: Rng) => {
    // Shift under a still pointer makes upstream forget that the last point of an unfinished line was placed.
    if (hand !== moves.redo || !r.h.state.multiElement) await hand(withKeys(r), rng);
  }));

export const KEY_MODS = ["", "", "", "", "", "shift", "ctrl", "alt"] as const;

export const free = (rng: Rng): Spot => [rng.int(120, WIDTH - 80), rng.int(90, HEIGHT - 80)];

const near = (rng: Rng, [x, y]: Spot, reach: number): Spot => [
  Math.min(WIDTH - 50, Math.max(50, x + rng.int(-reach, reach))),
  Math.min(HEIGHT - 50, Math.max(50, y + rng.int(-reach, reach))),
];

export const spot = (r: Recorder, rng: Rng): Spot => (rng.chance(0.5) ? somewhere(r, rng) : free(rng));

/** Draws with a tool in one drag. */
export const drawLine = (tools: readonly ("arrow" | "line")[]): Move => async (r, rng) => {
  await r.tool(rng.pick(tools), rng.chance(0.1) ? { locked: true } : {});
  await randomDrag(r, rng, spot(r, rng), { reach: 260 });
};

/** Places points one click at a time, and stops in one of the ways there are. */
export const placePoints = (tools: readonly ("arrow" | "line")[], device: "mouse" | "touch" = "mouse"): Move => async (r, rng) => {
  await r.tool(rng.pick(tools), rng.chance(0.1) ? { locked: true } : {});
  let at = spot(r, rng);
  const first = at;
  const count = rng.int(1, 5);
  for (let i = 0; i < count; i++) {
    const mods = rng.pick(KEY_MODS);
    if (device === "mouse") await r.move(...at, { mods, wait: 16 });
    await r.down(...at, { mods, device, wait: 600 });
    if (rng.chance(0.15)) at = near(rng, at, 60);
    if (rng.chance(0.2)) await r.move(...at, { mods, device, wait: 16 });
    await r.up(...at, { mods, device });
    if (r.h.state.multiElement === null) return;
    const next = rng.chance(0.6) ? near(rng, at, 200) : spot(r, rng);
    if (device === "mouse" && rng.chance(0.8)) await r.move(...near(rng, next, 40), { mods, wait: 16 });
    at = next;
  }
  const end = rng.pick(["enter", "escape", "again", "close", "tool", "tool", "key", "undo"] as const);
  if (end === "enter" && r.h.state.multiElement) await r.press("Enter");
  if (end === "escape") await r.press("Escape");
  if (end === "again") {
    if (device === "mouse") await r.move(...at, { wait: 16 });
    await r.down(...at, { device, wait: 600 });
    await r.up(...at, { device });
    if (r.h.state.multiElement === null) return;
    await r.down(...at, { device, wait: 600 });
    await r.up(...at, { device });
  }
  if (end === "close") {
    if (device === "mouse") await r.move(first[0] + 2, first[1] - 1, { wait: 16 });
    await r.down(first[0] + 2, first[1] - 1, { device, wait: 600 });
    await r.up(first[0] + 2, first[1] - 1, { device });
  }
  if (end === "tool") await r.tool(rng.pick(["selection", "rectangle", "arrow"] as const));
  if (end === "key") await r.press(rng.pick(["v", "a", "l", "1", "5"]));
  if (end === "undo") await r.press("z", { mods: "ctrl" });
};

const lines = (r: Recorder) => r.elements.filter(isLinearElement) as ExcalidrawLinearElement[];

export const selectedLine = (r: Recorder) => {
  const id = r.h.state.selectedLinearElement?.elementId;
  return lines(r).find(element => element.id === id) ?? null;
};

export const pointsOf = (r: Recorder, line: ExcalidrawLinearElement): Spot[] =>
  LinearElementEditor.getPointsGlobalCoordinates(line, r.h.app.scene.getNonDeletedElementsMap()).map(([x, y]) => onScreen(r, x, y));

const middlesOf = (r: Recorder, line: ExcalidrawLinearElement): Spot[] =>
  LinearElementEditor.getEditorMidPoints(line, r.h.app.scene.getNonDeletedElementsMap(), r.h.state)
    .flatMap(point => (point ? [onScreen(r, point[0], point[1])] : []));

const round = (rng: Rng, [x, y]: Spot): Spot => [Math.round(x) + rng.pick([0, 0, 0, 2, -3]), Math.round(y) + rng.pick([0, 0, 0, -2, 3])];

/** Clicks a line on one of its points or halfway between two. */
export const pickLine: Move = async (r, rng) => {
  const all = lines(r);
  if (!all.length) return;
  const points = pointsOf(r, rng.pick(all));
  const i = rng.int(0, points.length - 1);
  const [a, b] = [points[i]!, points[Math.min(points.length - 1, i + 1)]!];
  const at = round(rng, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
  if (inView(at)) await r.click(...at, { mods: rng.pick(["", "", "", "shift", "ctrl"]), wait: 700 });
};

/** Drags a point of the selected line, or the middle of a segment. */
export const dragPoint: Move = async (r, rng) => {
  const line = selectedLine(r);
  if (!line) return pickLine(r, rng);
  const middles = middlesOf(r, line);
  const at = round(rng, rng.pick(middles.length && rng.chance(0.4) ? middles : pointsOf(r, line)));
  if (inView(at)) await randomDrag(r, rng, at, { reach: rng.pick([10, 120, 240]) });
};

/** Drags a point of the selected line onto something. */
export const dragPointOnto: Move = async (r, rng) => {
  const line = selectedLine(r);
  if (!line) return pickLine(r, rng);
  const points = pointsOf(r, line);
  const at = round(rng, points[rng.pick([0, points.length - 1, points.length - 1])]!);
  if (!inView(at)) return;
  const mods = rng.pick(KEY_MODS);
  const to = somewhere(r, rng);
  if (!inView(to)) return;
  await r.drag([at, near(rng, at, 60), near(rng, to, 30), to], { mods, wait: 700 });
};

export const hoverLine: Move = async (r, rng) => {
  const line = selectedLine(r);
  if (!line) return;
  const at = round(rng, rng.pick([...pointsOf(r, line), ...middlesOf(r, line)]));
  await r.move(...at, { mods: rng.pick(KEY_MODS), wait: 100 });
};

export const clickPoint: Move = async (r, rng) => {
  const line = selectedLine(r);
  if (!line) return pickLine(r, rng);
  const at = round(rng, rng.pick(pointsOf(r, line)));
  if (inView(at)) await r.click(...at, { mods: rng.pick(KEY_MODS), wait: 700 });
};

/** Opens the editor of the selected line, or leaves it. */
export const editLine: Move = async (r, rng) => {
  const line = selectedLine(r);
  if (!line) return pickLine(r, rng);
  if (r.h.state.selectedLinearElement!.isEditing) {
    // Enter would start the label of an arrow.
    await rng.pick([() => r.press("Escape"), () => r.press(line.type === "line" ? "Enter" : "Escape"), () => r.click(...free(rng), { wait: 700 })])();
    return;
  }
  if (rng.chance(0.4)) return r.action("toggleLinearEditor");
  if (rng.chance(0.4)) return r.press("Enter", { mods: "ctrl" });
  const [a, b] = pointsOf(r, line);
  const at: Spot = [Math.round((a![0] + b![0]) / 2), Math.round((a![1] + b![1]) / 2)];
  if (inView(at) && !isElbowArrow(line)) await r.doubleClick(...at, { mods: "ctrl", wait: 700 });
};

/** Only makes sense in the editor, where it adds and takes away points. */
export const editPoints: Move = async (r, rng) => {
  if (!r.h.state.selectedLinearElement?.isEditing) return editLine(r, rng);
  await rng.pick<() => Promise<unknown>>([
    () => r.press("a", { mods: "ctrl" }),
    () => r.press("d", { mods: "ctrl" }),
    () => r.press(rng.pick(["Delete", "Backspace"])),
    () => r.press(rng.pick(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]), { mods: rng.pick(["", "shift"]) }),
    () => r.click(...spot(r, rng), { mods: "alt", wait: 700 }),
    () => r.move(...spot(r, rng), { mods: "alt", wait: 50 }),
    () => randomDrag(r, rng, free(rng), { reach: 500 }),
  ])();
};

export const removeLine: Move = async (r, rng) => {
  if (rng.chance(0.3) && API.getSelectedElements().length) await r.press("Delete");
};

export const lineHands = [pickLine, dragPoint, dragPoint, dragPointOnto, hoverLine, clickPoint, editLine, editPoints, editPoints,
  moves.drag, moves.click, moves.undo, moves.redo, moves.escape, moves.nudge, moves.hover];
