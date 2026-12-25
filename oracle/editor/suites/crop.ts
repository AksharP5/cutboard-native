import { API } from "../../helpers/api";
import { labelled, moves, randomCases, randomDrag, handleOf, inView, onScreen } from "../random";
import { inOrder } from "../scenes";

import type { Move, Rng } from "../random";
import type { Case, Recorder, Setup } from "../recorder";

const NATURAL: Record<string, [number, number]> = { "wide-file": [640, 320], "tall-file": [150, 500] };

/** Two images that have loaded, one that has not and a shape. */
const scene = (rng: Rng, isPlain = false): Setup => {
  const image = (id: string, x: number, y: number, width: number, height: number) => {
    const fileId = `${id}-file`;
    const natural = NATURAL[fileId];
    const crop = natural && rng.chance(0.4)
      ? { x: natural[0] / 4, y: natural[1] / 8, width: natural[0] / 2, height: natural[1] / 2, naturalWidth: natural[0], naturalHeight: natural[1] }
      : null;
    return API.createElement({
      type: "image", id, fileId, x, y, width, height, crop, angle: !isPlain && rng.chance(0.4) ? rng.range(0, 6.28) : 0,
      scale: [rng.pick([1, 1, -1]), rng.pick([1, 1, -1])], groupIds: !isPlain && rng.chance(0.3) ? ["g"] : [],
    } as any);
  };
  return {
    images: NATURAL,
    elements: inOrder([
      image("wide", 200, 150, 320, 160),
      image("tall", 700, 200, 120, 400),
      image("missing", 300, 500, 100, 100),
      ...labelled({ id: "box", type: "rectangle", x: 950, y: 450, width: 160, height: 100 }, "Box"),
    ]),
  };
};

const images = (r: Recorder) => r.elements.filter(({ type }) => type === "image");
const middle = (r: Recorder, element: { x: number; y: number; width: number; height: number }) =>
  onScreen(r, element.x + element.width / 2, element.y + element.height / 2).map(Math.round) as [number, number];

/** Opens the crop editor in each of the ways there are. */
const enter: Move = async (r, rng) => {
  if (r.h.state.croppingElementId) return;
  const image = rng.pick(images(r));
  if (!image) return;
  const at = middle(r, image);
  if (!inView(at)) return;
  if (rng.chance(0.4)) return r.doubleClick(...at, { wait: 700 });
  await r.click(...at, { wait: 700 });
  const selected = API.getSelectedElements();
  if (selected.length !== 1 || selected[0]!.type !== "image") return;
  await (rng.chance(0.5) ? r.press("Enter") : r.action("cropEditor"));
};

const handle: Move = async (r, rng) => {
  const at = handleOf(r, rng);
  if (at && inView(at)) await randomDrag(r, rng, at);
};

/** Moves the image within its crop. */
const slide: Move = async (r, rng) => {
  const image = images(r).find(({ id }) => id === r.h.state.croppingElementId);
  if (!image) return enter(r, rng);
  const at = middle(r, image);
  if (inView(at)) await randomDrag(r, rng, at, { reach: rng.pick([20, 200]) });
};

/** Opens a side again. */
const uncrop: Move = async (r, rng) => {
  if (!r.h.state.croppingElementId) return enter(r, rng);
  const at = handleOf(r, rng);
  if (at && inView(at)) await r.doubleClick(...at, { mods: rng.pick(["", "", "alt"]), wait: 700 });
};

const leave: Move = async (r, rng) => {
  if (r.h.state.croppingElementId) await rng.pick([() => r.press("Escape"), () => r.press("Enter"), () => r.click(1200, 120, { wait: 700 })])();
};

const hands = [enter, enter, handle, handle, handle, slide, slide, uncrop, leave, moves.nudge, moves.hover, moves.undo, moves.redo];

export const cases: Case[] = [
  ...randomCases("crop", 20, 12, rng => scene(rng, true), hands),
  ...randomCases("crop turned images", 20, 12, rng => scene(rng), hands),
  ...randomCases("crop on a grid", 8, 10, rng => ({ ...scene(rng, true), state: { gridModeEnabled: true } }), hands),
];
