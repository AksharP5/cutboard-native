/** The program moves the viewport, and holds it to a part of the scene. */
import { getElementBounds } from "@excalidraw/element";

import { moves, randomCases, randomScene, somewhere } from "../random";
import type { Move } from "../random";

const { click, drag, box } = moves;

const show: Move = async (r, rng) => {
  const { elements } = r;
  if (!elements.length) return;
  const some = elements.filter(() => rng.chance(0.4));
  const one = rng.pick(elements);
  await r.viewport({
    target: rng.pick([
      () => one.id,
      () => (some.length ? some : [one]).map(element => element),
      () => [...getElementBounds(one, r.h.app.scene.getNonDeletedElementsMap())] as [number, number, number, number],
    ])(),
    fit: rng.pick(["scale-down", "contain", "none"] as const),
    lock: rng.chance(0.5) ? { scroll: rng.chance(0.8), zoom: rng.chance(0.4), overscroll: rng.pick([undefined, false, 40]) as any } : undefined,
    animation: rng.pick([false, true, { duration: 300 }]),
    offsets: rng.chance(0.4) ? { top: rng.int(0, 90), left: rng.int(0, 200), right: rng.int(0, 60), bottom: rng.int(0, 60) } : undefined,
  });
  for (let i = 0; i < rng.int(0, 5); i++) await r.wait(rng.pick([16, 16, 120, 400]));
};
const release: Move = r => r.viewport(null);
const wheel: Move = async (r, rng) => {
  const [x, y] = somewhere(r, rng);
  const mods = rng.pick(["", "", "shift", "ctrl"]);
  const [dx, dy] = rng.pick([[0, 100], [0, -100], [40, -7.5], [0, -480], [300, 0]] as const);
  for (let i = 0; i < rng.int(1, 5); i++) await r.wheel(x, y, dx, dy, { mods, wait: rng.pick([8, 16, 40]) });
  for (let i = 0; i < rng.int(0, 4); i++) await r.wait(rng.pick([16, 100, 250]));
};
const hand: Move = async (r, rng) => {
  await r.press("h");
  await drag(r, rng);
  await r.wait(rng.pick([16, 210, 600]));
  await r.press("v");
};

export const cases = randomCases("fit", 40, 8, rng => ({ elements: randomScene(rng, { groups: true, frames: rng.chance(0.3) }) }),
  [show, show, show, release, wheel, wheel, hand, click, box]);
