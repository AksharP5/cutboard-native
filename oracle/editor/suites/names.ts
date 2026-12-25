/** The names above frames: grabbing a frame by its name, and typing another one. */
import { moves, onScreen, randomCases, randomDrag, randomScene } from "../random";
import type { Rng, Move } from "../random";
import type { Recorder } from "../recorder";

const { click, drag, hover, undo, escape } = moves;

const onName = (r: Recorder, rng: Rng) => {
  const frames = r.elements.filter(element => element.type === "frame");
  if (!frames.length) return null;
  const frame = rng.pick(frames);
  const [x, y] = onScreen(r, frame.x, frame.y);
  return [Math.round(x + rng.int(-6, 60)), Math.round(y - rng.int(-2, 24))] as [number, number];
};
const press: Move = async (r, rng) => { const at = onName(r, rng); if (at) await r.click(...at); };
const hoverName: Move = async (r, rng) => { const at = onName(r, rng); if (at) await r.move(...at, { wait: 100 }); };
const pull: Move = async (r, rng) => { const at = onName(r, rng); if (at) await randomDrag(r, rng, at); };
const rename: Move = async (r, rng) => {
  const frames = r.elements.filter(element => element.type === "frame");
  if (!frames.length) return;
  const frame = rng.pick(frames);
  const [x, y] = onScreen(r, frame.x, frame.y);
  const at = [Math.round(x + 5), Math.round(y - 10)] as const;
  await r.doubleClick(...at);
  if (!r.h.state.editingFrame) return;
  if (rng.chance(0.8)) await r.frameName(rng.pick(["Plan", "  spaced  ", "   ", "", "A much longer name for this frame than fits above it"]));
  if (rng.chance(0.6)) await r.frameName(null);
  else await click(r, rng);
};

export const cases = randomCases("names", 30, 8, rng => ({
  elements: randomScene(rng, { frames: true, count: rng.int(2, 7) }),
  state: rng.chance(0.2) ? { zoom: { value: rng.pick([0.5, 1.5]) as any } } : {},
}), [press, press, hoverName, pull, rename, rename, click, drag, hover, undo, escape]);
