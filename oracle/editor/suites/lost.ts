import { handleOf, inView, moves, randomCases, randomScene, somewhere } from "../random";
import type { Move, Rng } from "../random";
import type { Recorder } from "../recorder";

const at = (r: Recorder, rng: Rng): [number, number] => {
  const spot = (rng.chance(0.3) && handleOf(r, rng)) || somewhere(r, rng);
  return inView(spot) ? spot : [rng.int(200, 1200), rng.int(150, 750)];
};

/** A drag that is let go outside of the window, or while another window has the keyboard. */
const unfinished = (press: Parameters<Recorder["down"]>[2] = {}, before?: Move): Move => async (r, rng) => {
  await before?.(r, rng);
  let [x, y] = at(r, rng);
  await r.move(x, y, { wait: 700 });
  await r.down(x, y, press);
  for (let i = 0; i < rng.int(0, 3); i++) await r.move((x += rng.int(-120, 120)), (y += rng.int(-120, 120)), { wait: 16 });
  const end = rng.pick(["blur", "blur", "moves on", "press", "stays"] as const);
  if (end === "blur" || end === "stays") await r.focus(false);
  if (end === "stays") {
    await r.move(x + 20, y + 10, { wait: 16 });
    await r.up(x + 20, y + 10, press);
    await r.focus(true);
    return;
  }
  if (end === "blur") await r.focus(true);
  await r.move(x + 15, y - 25, { buttons: 0, wait: 300 });
  if (end === "press") await r.click(...at(r, rng));
};
const draw = unfinished({}, async (r, rng) => { await r.tool(rng.pick(["rectangle", "ellipse", "frame", "eraser", "lasso", "hand", "laser"])); });
const spaceHeld = unfinished({}, async r => { await r.key(" "); });
const modifierHeld = unfinished({}, async (r, rng) => { await r.key(rng.pick(["Shift", "Control", "Alt"])); });
const { click, undo, escape, drag } = moves;

export const cases = randomCases("lost", 40, 7, rng => ({ elements: randomScene(rng, { groups: rng.chance(0.3), frames: rng.chance(0.3) }) }),
  [unfinished(), unfinished(), unfinished(), unfinished({ button: 1 }), unfinished({ button: 2 }), draw, draw, spaceHeld, modifierHeld, click, drag, undo, escape]);
