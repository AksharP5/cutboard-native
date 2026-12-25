import { inView, moves, randomCases, randomScene, somewhere } from "../random";
import type { Move, Rng } from "../random";
import type { Recorder } from "../recorder";

const at = (r: Recorder, rng: Rng) => {
  const spot = somewhere(r, rng);
  return inView(spot) ? spot : ([rng.int(200, 1200), rng.int(150, 750)] as [number, number]);
};
const stroke = (device: "touch" | "pen"): Move => async (r, rng) => {
  let [x, y] = at(r, rng);
  const pressure = device === "pen" ? { pressure: 0.4 } : {};
  await r.down(x, y, { device, wait: 900, ...pressure });
  for (let i = 0; i < rng.int(0, 4); i++) await r.move((x += rng.int(-90, 90)), (y += rng.int(-90, 90)), { device, wait: 16, ...pressure });
  await r.up(x, y, { device });
};
const tap: Move = async (r, rng) => {
  const [x, y] = at(r, rng);
  await r.down(x, y, { device: "touch", wait: 900 });
  await r.up(x, y, { device: "touch", wait: 60 });
};
const longPress: Move = async (r, rng) => {
  const [x, y] = at(r, rng);
  await r.down(x, y, { device: "touch", wait: 900 });
  if (rng.chance(0.3)) await r.move(x + rng.int(-12, 12), y, { device: "touch", wait: 100 });
  await r.up(x, y, { device: "touch", wait: rng.pick([200, 700]) });
  if (r.h.state.contextMenu) await r.press("Escape");
};
const twoFingers: Move = async (r, rng) => {
  let [ax, ay] = [rng.int(300, 600), rng.int(200, 600)];
  let [bx, by] = [ax + rng.int(80, 300), ay + rng.int(-80, 80)];
  await r.down(ax, ay, { device: "touch", id: 1, wait: 900 });
  if (rng.chance(0.4)) await r.move((ax += rng.int(-40, 40)), ay, { device: "touch", id: 1, wait: 16 });
  await r.down(bx, by, { device: "touch", id: 2, wait: 30 });
  for (let i = 0; i < rng.int(1, 5); i++) {
    if (rng.chance(0.5)) await r.move((ax += rng.int(-50, 50)), (ay += rng.int(-50, 50)), { device: "touch", id: 1, wait: 16 });
    else await r.move((bx += rng.int(-50, 50)), (by += rng.int(-50, 50)), { device: "touch", id: 2, wait: 16 });
  }
  const [first, second] = rng.chance(0.5) ? ([1, 2] as const) : ([2, 1] as const);
  for (const id of [first, second]) await r.up(id === 1 ? ax : bx, id === 1 ? ay : by, { device: "touch", id, wait: 20 });
};
const drawWith = (device: "touch" | "pen"): Move => async (r, rng) => {
  await r.tool(rng.pick(["rectangle", "ellipse", "diamond", "frame", "hand", "eraser"]));
  await stroke(device)(r, rng);
};
/** The finger is lost to the system, or the window loses the pointer. */
const cancelled: Move = async (r, rng) => {
  const [x, y] = at(r, rng);
  await r.down(x, y, { device: "touch", wait: 900 });
  await r.move(x + 30, y + 20, { device: "touch", wait: 16 });
  await r.cancel(x + 30, y + 20, { device: "touch" });
};
const { undo, escape } = moves;

export const cases = [
  ...randomCases("fingers", 26, 8, rng => ({ elements: randomScene(rng, { groups: rng.chance(0.3) }) }),
    [stroke("touch"), stroke("touch"), tap, tap, longPress, twoFingers, twoFingers, drawWith("touch"), cancelled, undo, escape]),
  ...randomCases("pen", 14, 8, rng => ({ elements: randomScene(rng) }), [stroke("pen"), stroke("pen"), stroke("touch"), drawWith("pen"), twoFingers, undo]),
];
