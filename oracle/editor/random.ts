/** Random scenes and random hands, always the same for a seed. */
import { seededRandom, getFontString, getLineHeight } from "@excalidraw/common";
import {
  getCommonBounds, getElementBounds, getTransformHandles, getTransformHandlesFromCoords, measureText, OMIT_SIDES_FOR_FRAME,
  OMIT_SIDES_FOR_MULTIPLE_ELEMENTS, isFrameLikeElement, syncInvalidIndices,
} from "@excalidraw/element";
import type { ExcalidrawElement } from "@excalidraw/element/types";

import { API } from "../helpers/api";
import { HEIGHT, WIDTH } from "./recorder";

import type { Case, Recorder, Setup } from "./recorder";

export type Rng = ReturnType<typeof rngOf>;

export const rngOf = (seed: number) => {
  const next = seededRandom(seed);
  return {
    next,
    int: (min: number, max: number) => Math.floor(min + next() * (max - min + 1)),
    range: (min: number, max: number) => min + next() * (max - min),
    chance: (p: number) => next() < p,
    pick: <T>(items: readonly T[]) => items[Math.floor(next() * items.length)]!,
  };
};

export type SceneOptions = {
  count?: number;
  groups?: boolean;
  frames?: boolean;
  labels?: boolean;
  texts?: boolean;
  notes?: boolean;
  locked?: boolean;
  rotated?: boolean;
  /** fractional positions and sizes */
  fractions?: boolean;
};

type Any = Parameters<typeof API.createElement>[0];

const measured = (text: string, fontSize: number) => measureText(text, getFontString({ fontFamily: 5, fontSize }), getLineHeight(5));

export const textAt = (id: string, x: number, y: number, text: string, more: Partial<Any> = {}) => {
  const fontSize = (more as { fontSize?: number }).fontSize ?? 20;
  return API.createElement({ type: "text", id, x, y, text, fontFamily: 5, ...measured(text, fontSize), fontSize, ...more } as Any);
};

/** A shape and the text bound to it, in the middle. */
export const labelled = (shape: Partial<Any> & { id: string; x: number; y: number; width: number; height: number }, text: string) => {
  const id = `${shape.id}-label`;
  const size = measured(text, 20);
  const label = textAt(id, shape.x + (shape.width - size.width) / 2, shape.y + (shape.height - size.height) / 2, text, {
    containerId: shape.id, textAlign: "center", verticalAlign: "middle", frameId: shape.frameId, groupIds: shape.groupIds, angle: shape.angle, locked: shape.locked,
  } as Partial<Any>);
  return [API.createElement({ boundElements: [{ id, type: "text" }], ...shape } as Any), label];
};

export function randomScene(rng: Rng, options: SceneOptions = {}): ExcalidrawElement[] {
  const count = options.count ?? rng.int(3, 9);
  const out: ExcalidrawElement[] = [];
  const round = (value: number) => (options.fractions ? value : Math.round(value));
  const groups = options.groups ? [["g1"], ["g1", "g2"], ["g3", "g2"], ["g4"]] : [];
  const frames: ExcalidrawElement[] = [];
  if (options.frames) {
    for (let i = 0; i < rng.int(1, 2); i++) {
      frames.push(API.createElement({ type: "frame", id: `f${i}`, x: 150 + i * 520, y: 150 + rng.int(0, 80), width: rng.int(300, 420), height: rng.int(250, 400) }));
    }
  }
  for (let i = 0; i < count; i++) {
    const frame = frames.length && rng.chance(0.6) ? rng.pick(frames) : null;
    const width = round(rng.range(30, 180));
    const height = round(rng.range(30, 160));
    const x = round(frame ? rng.range(frame.x + 5, frame.x + Math.max(6, frame.width - width)) : rng.range(150, 1050));
    const y = round(frame ? rng.range(frame.y + 5, frame.y + Math.max(6, frame.height - height)) : rng.range(120, 650));
    const base = {
      id: `n${i}`, x, y, width, height,
      angle: options.rotated && rng.chance(0.4) ? rng.range(0, 6.28) : 0,
      groupIds: groups.length && rng.chance(0.6) ? [...rng.pick(groups)] : [],
      frameId: frame?.id ?? null,
      locked: Boolean(options.locked && rng.chance(0.25)),
      backgroundColor: rng.chance(0.5) ? "#ffc9c9" : "transparent",
      strokeWidth: rng.pick([1, 2, 4]),
      roundness: rng.chance(0.3) ? { type: 3 as const } : null,
    };
    const type = rng.pick(["rectangle", "rectangle", "diamond", "ellipse"] as const);
    if (options.texts && rng.chance(0.25)) out.push(textAt(base.id, x, y, rng.pick(["Hello", "two\nlines", "a longer text"]), { angle: base.angle, groupIds: base.groupIds, frameId: base.frameId, locked: base.locked } as Partial<Any>));
    else if (options.notes && rng.chance(0.25)) out.push(API.createElement({ ...base, type: "stickynote", backgroundColor: "#ffec99", roundness: null, baseHeight: height }));
    else if (options.labels && rng.chance(0.4)) out.push(...labelled({ ...base, type, width: width + 80, height: height + 40 }, rng.pick(["Yes", "Label"])));
    else out.push(API.createElement({ ...base, type }));
  }
  const all = [...out, ...frames];
  if (frames.length) {
    // A frame comes after its children.
    all.length = 0;
    for (const element of out) if (!element.frameId) all.push(element);
    for (const frame of frames) all.push(...out.filter(element => element.frameId === frame.id), frame);
  }
  return syncInvalidIndices(all) as ExcalidrawElement[];
}

const MODS = ["", "", "", "", "shift", "ctrl", "alt", "ctrl shift", "alt shift"] as const;

/** Where the scene is on the screen. */
export const onScreen = (r: Recorder, x: number, y: number): [number, number] => {
  const { scrollX, scrollY, zoom } = r.h.state;
  return [(x + scrollX) * zoom.value, (y + scrollY) * zoom.value];
};

/** Somewhere interesting: on an element, at its edge, or nowhere. */
export function somewhere(r: Recorder, rng: Rng): [number, number] {
  const elements = r.elements;
  if (!elements.length || rng.chance(0.15)) return [rng.int(130, WIDTH - 60), rng.int(100, HEIGHT - 60)];
  const element = rng.pick(elements);
  const [x1, y1, x2, y2] = getElementBounds(element, r.h.app.scene.getNonDeletedElementsMap());
  const [u, v] = rng.pick([[0.5, 0.5], [0.5, 0], [0, 0.5], [1, 0.5], [0.5, 1], [rng.next(), rng.next()], [0.3, 0.02]] as const);
  const [x, y] = onScreen(r, x1 + (x2 - x1) * u, y1 + (y2 - y1) * v);
  return [Math.round(x + rng.pick([0, 0, 0, 3, -3, 12, -12])), Math.round(y + rng.pick([0, 0, 0, 3, -3, 12, -12]))];
}

export const inView = ([x, y]: readonly [number, number]) => x > 40 && y > 40 && x < WIDTH - 40 && y < HEIGHT - 40;

/** The middle of a handle of the selection, on the screen. */
export function handleOf(r: Recorder, rng: Rng): [number, number] | null {
  const selected = API.getSelectedElements().filter(element => !element.isDeleted);
  if (!selected.length) return null;
  const { state } = r.h;
  const handles = selected.length === 1
    ? getTransformHandles(selected[0]!, state.zoom, r.h.app.scene.getNonDeletedElementsMap(), "mouse", {})
    : (() => {
        const [x1, y1, x2, y2] = getCommonBounds(selected);
        return getTransformHandlesFromCoords([x1, y1, x2, y2, (x1 + x2) / 2, (y1 + y2) / 2], 0 as any, state.zoom, "mouse",
          selected.some(isFrameLikeElement) ? OMIT_SIDES_FOR_FRAME : OMIT_SIDES_FOR_MULTIPLE_ELEMENTS);
      })();
  const all = Object.values(handles).filter(Boolean) as [number, number, number, number][];
  if (!all.length) return null;
  const [x, y, w, h] = rng.pick(all);
  const [px, py] = onScreen(r, x + w / 2, y + h / 2);
  return [Math.round(px), Math.round(py)];
}

export async function randomDrag(r: Recorder, rng: Rng, from: [number, number], { switches = true, reach = 140 } = {}) {
  let mods: string = rng.pick(MODS);
  await r.move(...from, { mods, wait: 700 });
  await r.down(...from, { mods });
  let [x, y] = from;
  for (let i = 0; i < rng.int(1, 4); i++) {
    x += rng.int(-reach, reach);
    y += rng.int(-reach, reach);
    x = Math.min(WIDTH - 50, Math.max(50, x));
    y = Math.min(HEIGHT - 50, Math.max(50, y));
    await r.move(x, y, { mods, wait: 16 });
    if (switches && rng.chance(0.15)) {
      const next = rng.pick(MODS);
      const key = ["shift", "ctrl", "alt"].find(name => mods.includes(name) !== next.includes(name));
      if (key) {
        const up = mods.includes(key);
        mods = ["shift", "ctrl", "alt"].filter(name => (name === key ? !up : mods.includes(name))).join(" ");
        await r.key({ shift: "Shift", ctrl: "Control", alt: "Alt" }[key]!, { mods, up });
      }
    }
  }
  await r.up(x, y, { mods });
  for (const [name, key] of [["shift", "Shift"], ["ctrl", "Control"], ["alt", "Alt"]] as const) {
    if (mods.includes(name)) {
      mods = mods.replace(name, "").trim();
      await r.key(key, { mods, up: true });
    }
  }
}

export type Move = (r: Recorder, rng: Rng) => Promise<unknown>;

/** What a random hand may do. */
export const moves = {
  click: (r, rng) => clickSomewhere(r, rng),
  drag: async (r, rng) => randomDrag(r, rng, somewhere(r, rng)),
  box: async (r, rng) => randomDrag(r, rng, [rng.int(100, 1300), rng.int(60, 840)], { reach: 500 }),
  handle: async (r, rng) => {
    const at = handleOf(r, rng);
    if (at && inView(at)) await randomDrag(r, rng, at);
  },
  hover: async (r, rng) => r.move(...somewhere(r, rng), { mods: rng.pick(MODS), wait: 100 }),
  nudge: async (r, rng) => r.press(rng.pick(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"]), { mods: rng.pick(["", "", "shift"]) }),
  /** Goes into groups; anywhere else it would start a text. */
  into: async (r, rng) => {
    const grouped = r.elements.filter(element => element.groupIds.length && !element.locked);
    if (!grouped.length) return;
    const element = rng.pick(grouped);
    const [x, y] = onScreen(r, element.x + element.width / 2, element.y + (element.strokeWidth ? 1 : 0)).map(Math.round);
    if (!inView([x, y])) return;
    await r.click(x, y);
    const { zoom, scrollX, scrollY, selectedGroupIds } = r.h.state;
    const hit = (r.h.app as any).getElementAtPosition(x / zoom.value - scrollX, y / zoom.value - scrollY);
    if (!hit?.groupIds.some((id: string) => selectedGroupIds[id])) return;
    await r.down(x, y, { wait: 60, clicks: 2 });
    await r.up(x, y, { wait: 60, clicks: 2 });
  },
  escape: async r => r.press("Escape"),
  undo: async r => r.press("z", { mods: "ctrl" }),
  redo: async r => r.press("z", { mods: "ctrl shift" }),
} satisfies Record<string, Move>;

async function clickSomewhere(r: Recorder, rng: Rng) {
  const [x, y] = somewhere(r, rng);
  if (inView([x, y])) await r.click(x, y, { mods: rng.pick(MODS), wait: 700 });
}

/** `REPLAY_FROM` and `REPLAY_TIMES` look at other seeds than the ones the fixtures have. */
const FROM = Number(process.env.REPLAY_FROM ?? 0);
const TIMES = Number(process.env.REPLAY_TIMES ?? 1);

/** Cases of random moves; those named more often come up more often. */
export function randomCases(name: string, seeds: number, length: number, setup: (rng: Rng) => Setup, hands: Move[]): Case[] {
  return Array.from({ length: seeds * TIMES }, (_, i) => {
    const seed = FROM + i;
    const rng = rngOf(seed * 7919 + name.length * 31 + 1);
    return {
      name: `${name} ${seed}`,
      setup: () => setup(rng),
      script: async r => { for (let i = 0; i < length; i++) await rng.pick(hands)(r, rng); },
    };
  });
}
