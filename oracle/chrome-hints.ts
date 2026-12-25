// Writes app/chrome/fixtures/hints.json: what upstream's app says under the toolbar after every press, key and move.
// Run: bun oracle/chrome-hints.ts <address of upstream's built app>, with Chromium in the PATH.
import { chromiumPage } from "./chromium";
import { writeFixture } from "./fixture";

type Step = ["key", string, ...string[]] | ["hold" | "release", "Alt" | "Shift" | "Control"] | ["move" | "down" | "up", number, number] | ["type", string];
const drag = (x1: number, y1: number, x2: number, y2: number): Step[] => [["move", x1, y1], ["down", x1, y1], ["move", x1 + 30, y1 + 20], ["move", x2, y2], ["up", x2, y2]];
const click = (x: number, y: number): Step[] => [["move", x, y], ["down", x, y], ["up", x, y]];

const plays: Record<string, Step[]> = {
  tools: ["r", "d", "o", "a", "l", "p", "t", "n", "e", "f", "k", "h", "v"].map((key): Step => ["key", key]),
  shape: [["key", "r"], ...drag(600, 350, 800, 470), ...drag(700, 350, 720, 380), ["key", "'", "Control"], ...drag(720, 380, 760, 420), ["key", "Escape"], ...drag(500, 250, 560, 300)],
  "resize and rotate": [["key", "o"], ...drag(600, 350, 800, 470), ...drag(804, 474, 840, 500), ...drag(720, 324, 760, 330)],
  "alt held": [["key", "r"], ...drag(600, 350, 800, 470), ["key", "o"], ...drag(620, 360, 780, 460), ["move", 700, 361], ["hold", "Alt"], ["move", 702, 361], ["release", "Alt"]],
  arrow: [["key", "a"], ...drag(600, 350, 800, 470), ["move", 800, 470], ["move", 700, 600], ["key", "Enter", "Control"], ...click(800, 470), ...click(600, 350), ...drag(600, 350, 560, 380), ["key", "Escape"], ["key", "Escape"]],
  line: [["key", "l"], ...click(600, 350), ["move", 700, 400], ...click(700, 420), ["move", 760, 380], ...click(800, 360), ["key", "Escape"], ["key", "Enter"], ...click(700, 420), ["key", "Escape"], ["key", "Escape"]],
  text: [["key", "t"], ...click(600, 400), ["type", "Hello there"], ["key", "Escape"], ...drag(690, 412, 760, 440), ["key", "Enter"], ["key", "Escape"], ["key", "Escape"]],
  "text in a shape": [["key", "r"], ...drag(600, 350, 800, 470), ["key", "Enter"], ["type", "Hi"], ["key", "Escape"], ["key", "Escape"]],
  note: [["key", "n"], ...click(600, 400), ["type", "Hi"], ["key", "Escape"]],
  "several and frames": [["key", "r"], ...drag(600, 350, 700, 420), ["key", "d"], ...drag(750, 350, 850, 420), ["key", "a", "Control"], ["key", "Escape"], ["key", "f"], ...drag(550, 300, 900, 500)],
  eraser: [["key", "r"], ...drag(600, 350, 700, 420), ["key", "e"], ["move", 500, 380], ["down", 500, 380], ["move", 610, 380], ["up", 610, 380]],
  drawing: [["key", "p"], ...drag(600, 350, 700, 420), ["key", "v"], ["key", "a", "Control"]],
};

const codes: Record<string, [string, number]> = { Enter: ["Enter", 13], Escape: ["Escape", 27], Alt: ["AltLeft", 18], Shift: ["ShiftLeft", 16], Control: ["ControlLeft", 17], "'": ["Quote", 222] };
const bits: Record<string, number> = { Alt: 1, Control: 2, Shift: 8 };
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Plays one of them on a page of its own. */
async function play(name: string, steps: Step[]) {
  const { send, evaluate, close } = await chromiumPage(["--window-size=1440,900", "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1"]);
  try {
    await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await send("Page.navigate", { url: process.argv[2]! });
    for (let i = 0; !(await evaluate(`!!document.querySelector(".HintViewer")`)); i++) {
      if (i === 300) throw new Error("the app did not start");
      await pause(100);
    }
    let held = 0, isDown = false, last = 0;
    const press = async (type: "rawKeyDown" | "keyDown" | "keyUp", key: string, modifiers: number, text?: string) => {
      const [code, number] = codes[key] ?? [`Key${key.toUpperCase()}`, key.toUpperCase().charCodeAt(0)];
      await send("Input.dispatchKeyEvent", { type, key, code, modifiers, text, windowsVirtualKeyCode: number });
    };
    const said = [];
    for (const step of steps) {
      if (step[0] === "key") {
        const [, key, ...mods] = step;
        let on = held;
        for (const mod of mods) await press("rawKeyDown", mod, (on |= bits[mod]!));
        const text = key === "Enter" ? "\r" : key.length === 1 && !on ? key : undefined;
        await press(text ? "keyDown" : "rawKeyDown", key, on, text);
        await press("keyUp", key, on);
        for (const mod of mods) await press("keyUp", mod, (on &= ~bits[mod]!));
      } else if (step[0] === "hold" || step[0] === "release") {
        held ^= bits[step[1]]!;
        await press(step[0] === "hold" ? "rawKeyDown" : "keyUp", step[1], held);
      } else if (step[0] === "type") {
        await send("Input.insertText", { text: step[1] });
      } else {
        // Presses at one place in quick succession are a double click.
        if (step[0] === "down") { await pause(Math.max(0, last + 550 - performance.now())); last = performance.now(); }
        if (step[0] !== "move") isDown = step[0] === "down";
        const type = { move: "mouseMoved", down: "mousePressed", up: "mouseReleased" }[step[0]];
        await send("Input.dispatchMouseEvent", { type, x: step[1], y: step[2], button: step[0] === "move" && !isDown ? "none" : "left", buttons: isDown ? 1 : 0, clickCount: step[0] === "move" ? 0 : 1, modifiers: held });
      }
      await pause(250);
      said.push([step, await evaluate(`document.querySelector(".HintViewer")?.textContent ?? ""`)]);
    }
    return [name, said] as const;
  } finally {
    await close();
  }
}

const result: Awaited<ReturnType<typeof play>>[] = [];
const waiting = Object.entries(plays);
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let next = waiting.shift(); next; next = waiting.shift()) result.push(await play(...next));
}));
const names = Object.keys(plays);
writeFixture("chrome", "hints", result.sort((a, b) => names.indexOf(a[0]) - names.indexOf(b[0])));
console.log(result.reduce((n, [, steps]) => n + steps.length, 0), "steps");
