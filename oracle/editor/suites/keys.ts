import { moves, randomCases, randomDrag, randomScene, somewhere } from "../random";
import type { Case } from "../recorder";
import type { Move } from "../random";

const { click, drag, box, escape, nudge, hover } = moves;

/** Chooses a tool with its key and mostly uses it. */
const toolKey: Move = async (r, rng) => {
  await r.press(rng.pick(["1", "v", "2", "r", "3", "d", "4", "o", "f", "h", "0", "e", "k", "q", "V", "R"]));
  if (rng.chance(0.7)) await randomDrag(r, rng, somewhere(r, rng));
};
const setting: Move = (r, rng) => {
  const [key, mods, code] = rng.pick([
    ["s", "alt", "KeyS"], ["z", "alt", "KeyZ"], ["r", "alt", "KeyR"], ["r", "alt", "KeyR"], ["'", "ctrl", "Quote"], ["?", "shift", "Slash"],
    ["s", "", "KeyS"], ["g", "", "KeyG"], ["f", "shift", "KeyF"], ["D", "alt shift", "KeyD"], ["Tab", "", "Tab"], ["e", "ctrl shift", "KeyE"], ["/", "ctrl", "Slash"],
  ] as const);
  return r.press(key, { mods, code });
};
/** A key goes down or up while the button is held. */
const during: Move = async (r, rng) => {
  const [x, y] = somewhere(r, rng);
  await r.move(x, y, { wait: 700 });
  await r.down(x, y);
  await r.move(x + rng.int(-60, 60), y + rng.int(-60, 60), { wait: 16 });
  await r.press(rng.pick(["Escape", "r", "ArrowLeft", " ", "h", "Enter", "q"]));
  await r.move(x + rng.int(-90, 90), y + rng.int(-90, 90), { wait: 16 });
  await r.up(x + 40, y + 30);
};
const repeated: Move = async (r, rng) => {
  const key = rng.pick(["ArrowLeft", "ArrowDown", "ArrowUp"]);
  const mods = rng.pick(["", "shift", "alt"]);
  for (let i = 0; i < 4; i++) await r.key(key, { mods, wait: 30 });
  await r.key(key, { mods, up: true });
};
const hands = [toolKey, toolKey, toolKey, setting, setting, during, repeated, click, drag, box, escape, nudge, hover];

export const cases: Case[] = [
  ...randomCases("keys", 30, 8, rng => ({ elements: randomScene(rng, { groups: rng.chance(0.3), frames: rng.chance(0.3) }) }), hands),
  ...randomCases("keys on the grid", 10, 8, rng => ({ elements: randomScene(rng), state: { gridModeEnabled: true, gridSize: 20 } }), hands),
  {
    name: "locking the eraser leaves the selection tool unlocked on Escape",
    async script(r) {
      await r.press("0");
      await r.press("q");
      await r.press("Escape");
    },
  },
  {
    name: "locking the hand leaves a rectangle active for one drag",
    async script(r) {
      for (const key of ["r", "h", "q", "h"]) await r.press(key);
      await r.down(400, 270);
      await r.move(640, 460, { wait: 16 });
      await r.up(640, 460);
    },
  },
  {
    name: "return to a locked rectangle from an unlocked eraser",
    async script(r) {
      await r.tool("rectangle", { locked: true });
      await r.tool("eraser", { locked: false });
      await r.press("Escape");
    },
  },
  {
    name: "a temporary lasso is still temporary after panning",
    async script(r) {
      await r.setState({ activeTool: { ...r.h.state.activeTool, type: "lasso", customType: null, fromSelection: true } });
      await r.press("h");
      await r.press("h");
    },
  },
];
