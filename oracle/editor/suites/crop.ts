import { API } from "../../helpers/api";
import { handleOf, inView, moves, onScreen, randomCases } from "../random";
import type { Move, Rng } from "../random";
import { inOrder } from "../scenes";

const NATURAL = { photo: { width: 1200, height: 800 }, icon: { width: 64, height: 64 } };

const picture = (rng: Rng, id: string, x: number) => {
  const fileId = rng.pick(["photo", "photo", "icon"] as const);
  const { width: naturalWidth, height: naturalHeight } = NATURAL[fileId];
  const isCropped = rng.chance(0.4);
  const crop = { x: naturalWidth / 4, y: naturalHeight / 8, width: naturalWidth / 2, height: naturalHeight / 2, naturalWidth, naturalHeight };
  return {
    ...API.createElement({
      type: "image", id, x, y: rng.int(200, 400), width: rng.int(150, 300), height: rng.int(100, 250), fileId,
      angle: (rng.chance(0.35) ? rng.next() * 6 : 0) as any, scale: [rng.pick([1, 1, -1]), rng.pick([1, 1, -1])],
    }),
    crop: isCropped ? crop : null,
  };
};

const middle: Move = async (r, rng) => {
  const images = r.elements.filter(element => element.type === "image");
  if (!images.length) return;
  const { x, y, width, height } = rng.pick(images);
  const at = onScreen(r, x + width / 2, y + height / 2).map(Math.round) as [number, number];
  if (inView(at)) await r.doubleClick(...at, { mods: rng.pick(["", "", "ctrl"]) });
};
const enter: Move = async r => {
  if (r.elements.some(({ id, type }) => type === "image" && r.h.state.selectedElementIds[id])) await r.press("Enter");
};
/** Opens the sides that were cut off. */
const uncrop: Move = async (r, rng) => {
  const at = r.h.state.croppingElementId ? handleOf(r, rng) : null;
  if (at && inView(at)) await r.doubleClick(...at, { mods: rng.pick(["", "alt"]) });
};
const { click, drag, handle, undo, redo, escape, nudge } = moves;

export const cases = randomCases("crop", 36, 9, rng => ({
  elements: inOrder([picture(rng, "one", 250), picture(rng, "two", 800)]),
  images: NATURAL,
  state: {
    selectedElementIds: { one: true }, ...(rng.chance(0.7) && { croppingElementId: "one" }),
    objectsSnapModeEnabled: rng.chance(0.2), gridModeEnabled: rng.chance(0.15),
  },
}), [handle, handle, handle, handle, drag, drag, middle, enter, uncrop, uncrop, click, undo, redo, escape, nudge]);
