import { moves, randomCases, randomScene, somewhere } from "../random";
import type { Move } from "../random";

const { click, drag, box, escape, nudge } = moves;

const wheel: Move = async (r, rng) => {
  const [x, y] = somewhere(r, rng);
  await r.move(x, y, { wait: 700 });
  const mods = rng.pick(["", "", "shift", "ctrl", "ctrl", "ctrl"]);
  const [dx, dy] = rng.pick([[0, 100], [0, -100], [0, 4], [0, -7.5], [30, 0], [-12, 18], [0, 240], [0, -33]] as const);
  for (let i = 0; i < rng.int(1, 4); i++) await r.wheel(x, y, dx, dy, { mods, wait: rng.pick([8, 16, 40, 400]) });
};
const zoomKey: Move = (r, rng) => {
  const [key, mods, code] = rng.pick([["=", "ctrl", "Equal"], ["-", "ctrl", "Minus"], ["0", "ctrl", "Digit0"], ["!", "shift", "Digit1"], ["@", "shift", "Digit2"], ["#", "shift", "Digit3"]] as const);
  return r.press(key, { mods, code, wait: 50 });
};
const page: Move = (r, rng) => r.press(rng.pick(["PageUp", "PageDown"]), { mods: rng.pick(["", "shift"]) });
const hand: Move = async (r, rng) => {
  await r.press("h");
  await drag(r, rng);
  if (rng.chance(0.6)) await r.press(rng.pick(["h", "v", "Escape"]));
};
const space: Move = async (r, rng) => {
  await r.key(" ");
  await drag(r, rng);
  await r.key(" ", { up: true });
};
const button: Move = async (r, rng) => {
  const [x, y] = somewhere(r, rng);
  const which = rng.pick([1, 2, 2] as const);
  await r.move(x, y, { wait: 700 });
  await r.down(x, y, { button: which });
  for (let i = 0; i < rng.int(0, 3); i++) await r.move(x + rng.int(-9, 9) * i, y + rng.int(-9, 9) * i, { wait: 16 });
  await r.up(x + 2, y + 1, { button: which });
  if (r.h.state.contextMenu) await r.press("Escape");
};
const hands = [wheel, wheel, wheel, zoomKey, zoomKey, page, hand, space, button, button, click, box, escape, nudge];

export const cases = [
  ...randomCases("view", 26, 8, rng => ({ elements: randomScene(rng, { groups: true, frames: rng.chance(0.3) }) }), hands),
  ...randomCases("zoomed", 10, 8, rng => ({
    elements: randomScene(rng), state: { zoom: { value: rng.pick([0.35, 1.7, 3]) as any }, scrollX: rng.int(-300, 200), scrollY: rng.int(-200, 200) },
  }), hands),
  ...randomCases("view mode", 12, 8, rng => ({ elements: randomScene(rng, { groups: true }), state: { viewModeEnabled: true } }), hands),
  ...randomCases("mouse or trackpad", 10, 8, rng => ({ elements: randomScene(rng), state: { inputDevice: rng.pick(["mouse", "trackpad"] as const) } }), [wheel, wheel, zoomKey, space]),
];
