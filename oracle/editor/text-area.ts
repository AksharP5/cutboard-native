/**
 * Writes `app/editor/fixtures/text_area.json`: what the real `App` does in a real Chrome while a text is edited. The text
 * area is the browser's, so jsdom can't tell. Needs `EXCALIDRAW_APP` for its Sass, and a Chrome that is no snap.
 *
 * Run: bun --tsconfig-override=oracle/tsconfig.json oracle/editor/text-area.ts
 * With a pattern as argument it only shows the cases whose names match.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { withPage, type Page } from "../chromium";
import { rng, writeFixture } from "../fixture";

export type TextCase = { name: string; text: string; size?: number; family?: number; align?: "left" | "center" | "right"; angle?: number; width?: number; box?: number; zoom?: number };

/** Runs `use` with the pages of so many browsers, each with the app open. */
export async function withApp<T>(count: number, use: (page: Page, n: number) => Promise<T>) {
  const app = process.env.EXCALIDRAW_APP;
  if (!app) throw new Error("set EXCALIDRAW_APP to a copy of upstream with its dependencies");
  const sass = await import(`${app}/node_modules/.pnpm/sass@1.85.1/node_modules/sass/sass.node.js`);
  const directory = mkdtempSync(`${tmpdir()}/text-area-`);
  try {
    const built = await Bun.build({
      entrypoints: [resolve(import.meta.dir, "text-area-page.tsx")], target: "browser", format: "iife", outdir: directory, tsconfig: resolve(import.meta.dir, "../tsconfig.json"),
      naming: { entry: "page.[ext]", asset: "[name]-[hash].[ext]" }, loader: { ".woff2": "file" },
      define: { "import.meta.env": '{"MODE":"development","DEV":true}', "import.meta.url": "location.href", "process.env.NODE_ENV": '"development"' },
      plugins: [{
        name: "sass", setup: build => {
          build.onLoad({ filter: /\.scss$/ }, ({ path }) => ({ loader: "js", contents: `document.head.appendChild(document.createElement("style")).textContent = ${JSON.stringify(sass.compile(path, { logger: sass.Logger.silent }).css)}` }));
        },
      }],
    });
    if (!built.success) throw new Error(built.logs.join("\n"));
    await Bun.write(`${directory}/index.html`, `<!doctype html><meta charset=utf-8><script>window.EXCALIDRAW_ASSET_PATH = location.href.replace("index.html", "")</script><body><script src="page.js"></script>`);
    const assets = resolve(import.meta.dir, "../../upstream/excalidraw/scripts/woff2/assets");
    return await Promise.all(Array.from({ length: count }, (_, n) => withPage(async page => {
      await page.send("Browser.grantPermissions", { permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] });
      await page.send("Emulation.setDeviceMetricsOverride", { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });
      const loaded = new Promise(done => page.on("Page.loadEventFired", done));
      await page.send("Page.navigate", { url: `file://${directory}/index.html` });
      await loaded;
      return use(page, n);
    }, ["--allow-file-access-from-files", "--host-resolver-rules=MAP * ~NOTFOUND"], [`${assets}/LiberationSans-Regular-2048.ttf`, `${assets}/NotoEmoji-Regular-2048.ttf`])));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const texts: Record<string, Omit<TextCase, "name">> = {
  lines: { text: "The quick, brown fox-jumps\nover it's 3.14 foo_bar\n\n  (end). Bye" },
  wrapped: { text: "The quick brown fox jumps over the lazy dog and sleeps.\nThen it wakes", width: 150 },
  long: { text: "a Supercalifragilisticexpialidocious word  with   spaces to wrap", width: 130, align: "right" },
  label: { text: "A label that wraps within its shape\n\nand goes on", box: 170 },
  hebrew: { text: "שלום abc עולם 123 טוב\nאבג דהו (זח)", family: 2 },
  mixed: { text: "price: שלום עולם now\nabc אבג def", family: 2, align: "center" },
  hebrewWrapped: { text: "שלום עולם זה טקסט ארוך abc שנשבר בכמה שורות", family: 2, width: 140 },
  emoji: { text: "héllo 👍 cafe\u0301 👩‍👩‍👧 ok 🇺🇸!\n👍🏽👍 end" },
  turned: { text: "one two three\nfour five", angle: 0.7, zoom: 1.5, align: "center" },
  short: { text: "ab" },
};
const alt = 1, ctrl = 2, shift = 8;
const codes: Record<string, number> = { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Home: 36, End: 35, PageUp: 33, PageDown: 34, Backspace: 8, Delete: 46, Enter: 13, Tab: 9, Insert: 45, " ": 32 };
type Step = ["key", string] | ["type", string] | ["down" | "move" | "up", number, number, number, string] | ["compose", string, number] | ["paste", string] | ["select", number, number];

export async function play({ send, evaluate }: Page, step: Step) {
  const [kind, ...rest] = step as [string, ...any[]];
  const press = async (combination: string) => {
    const key = combination.replace(/^((ctrl|alt|shift)\+)*/, ""), held = combination.slice(0, combination.length - key.length);
    const modifiers = (held.includes("ctrl") ? ctrl : 0) | (held.includes("alt") ? alt : 0) | (held.includes("shift") ? shift : 0);
    const letter = key.length === 1 && key !== " ", code = letter ? `Key${key.toUpperCase()}` : key === " " ? "Space" : key;
    const text = key === "Enter" ? "\r" : key.length === 1 && !(modifiers & ctrl) ? key : undefined;
    const event = { key, code, modifiers, windowsVirtualKeyCode: letter ? key.toUpperCase().charCodeAt(0) : codes[key] };
    await send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...event, text });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...event });
  };
  if (kind === "key" || kind === "type") await press(rest[0]);
  if (kind === "select") await evaluate(`area().setSelectionRange(...[${rest}].map(units))`);
  if (kind === "paste") { await evaluate(`navigator.clipboard.writeText(${JSON.stringify(rest[0])})`); await press("ctrl+v"); }
  if (kind === "paste" || /ctrl\+[vx]$/.test(rest[0])) await Bun.sleep(30);
  if (kind === "compose") {
    if (rest[1] < 0) await send("Input.insertText", { text: rest[0] }); else await send("Input.imeSetComposition", { text: rest[0], selectionStart: rest[1], selectionEnd: rest[1] });
  }
  if (kind === "down" || kind === "move" || kind === "up") {
    const [x, y, clickCount, held] = rest, button = held.includes("right") ? "right" : "left";
    await send("Input.dispatchMouseEvent", {
      type: { down: "mousePressed", move: "mouseMoved", up: "mouseReleased" }[kind], x, y, button, clickCount, buttons: kind === "up" ? 0 : button === "right" ? 2 : 1, modifiers: held.includes("shift") ? shift : 0,
    });
  }
}

const composed = [["に", "日本"], ["ㅎ", "한국"], ["´", "é"], ["ni", "你好"]] as const;
const pasted = ["pasted", "two\nlines", "CR\r\nLF", " ", "שלום", "👍"];
async function record(page: Page, seed: number, { name, ...c }: TextCase, kind: string, count: number) {
  const r = rng(seed), { send, evaluate } = page, steps: unknown[] = [];
  await evaluate(`open(${JSON.stringify({ name, ...c })}, ${JSON.stringify("abcx" + pasted.join("") + composed.flat().join(""))})`);
  // The app takes a moment to listen to the keys.
  for (let tries = 0; tries === 0 || !(await evaluate("isEditing()")); tries++) {
    if (tries === 5) throw new Error(`${name} ${kind} ${seed} did not open`);
    await evaluate(`document.querySelector(".excalidraw").focus()`);
    await play(page, ["key", "Enter"]);
  }
  await evaluate(`navigator.clipboard.writeText("clip")`);
  const take = async (step: Step, onlyText = false) => {
    // In a text area of any direction Chromium doesn't get back over a line break by words, and the words of Chinese and
    // Japanese it knows from a dictionary.
    if (step[0] === "key" && /ctrl.*(Left|Right|Backspace|Delete)/.test(step[1]) && await evaluate(`(f => /[\\p{Script=Han}\\p{Script=Hiragana}]/u.test(f.value) || f.value[(f.selectionDirection === "backward" ? f.selectionStart : f.selectionEnd) - 1] === "\\n")(area())`)) step = ["key", step[1].replace("ctrl+", "")];
    await play(page, step);
    const { isOver, text, shown, scene, anchor, head, width, scroll } = await evaluate("frame().then(read)");
    if (isOver) throw new Error(`${name} ${kind} ${seed} ended at ${JSON.stringify(step)} after ${JSON.stringify(steps)}`);
    if (scene !== text) throw new Error(`${name}: the scene has another text after ${JSON.stringify(step)}`);
    steps.push([step, text, onlyText ? -1 : anchor, head, shown === text ? 0 : shown, Math.round(width * 1000) / 1000, ...(scroll[0] || scroll[1] ? [scroll] : [])]);
  };
  const point = async (): Promise<[number, number]> => ((await evaluate(`at(${r.range(0.01, 0.99)}, ${r.range(0.02, 0.98)})`)) as number[]).map(Math.round) as [number, number];
  const move = () => {
    const held = (r.next() < 0.35 ? "ctrl+" : "") + (r.next() < 0.35 ? "shift+" : "");
    return `${held}${r.pick(["ArrowLeft", "ArrowLeft", "ArrowRight", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"])}`;
  };
  const mouse = async () => {
    const [x, y] = await point(), way = r.next();
    if (way < 0.3) for (const kind of ["down", "up"] as const) await take([kind, x, y, 1, r.next() < 0.3 ? "shift" : ""]);
    else if (way < 0.6) {
      const clicks = r.int(2, 3);
      for (let n = 1; n <= clicks; n++) for (const kind of ["down", "up"] as const) { if (n < clicks) await play(page, [kind, x, y, n, ""]); else await take([kind, x, y, n, ""]); if (n < clicks) steps.push([[kind, x, y, n, ""]]); }
      if (r.next() < 0.5) {
        for (let n = 1; n <= clicks; n++) { steps.push([["down", x, y, n, ""]]); await play(page, ["down", x, y, n, ""]); if (n < clicks) { steps.push([["up", x, y, n, ""]]); await play(page, ["up", x, y, n, ""]); } }
        const to = await point();
        await take(["move", ...to, 1, ""]);
        await take(["up", ...to, 1, ""]);
      }
    } else if (way < 0.85) {
      await take(["down", x, y, 1, ""]);
      // A hand moves the mouse bit by bit, and Chromium sometimes selects only from the first move on.
      await play(page, ["move", x + 1, y, 1, ""]);
      steps.push([["move", x + 1, y, 1, ""]]);
      for (let n = r.int(1, 3); n > 0; n--) await take(["move", ...(await point()), 1, ""]);
      await take(["up", ...(await point()), 1, ""]);
    } else for (const kind of ["down", "up"] as const) await take([kind, x, y, 1, "right"]);
  };
  if (kind === "keys" || kind === "mouse") { const at = r.int(0, c.text.length); await evaluate(`{ const all = [...new Intl.Segmenter().segment(area().value)].map(s => s.index), at = all.findLast(i => i <= ${at}); area().setSelectionRange(at, at) }`); steps.push([["select", ...(await evaluate("(({ anchor, head }) => [anchor, head])(read())") as [number, number])]]); }
  for (let n = 0; n < count; n++) {
    const roll = r.next();
    if (kind === "keys") await take(roll < 0.85 ? ["key", move()] : roll < 0.9 ? ["type", r.pick(["x", " ", "Enter"])] : roll < 0.97 ? ["key", r.pick(["Backspace", "Delete", "ctrl+Backspace", "ctrl+Delete"])] : r.pick<Step>([["key", "ctrl+a"], ["key", "Tab"], ["key", "shift+Tab"], ["paste", "a\tb"]]));
    if (kind === "mouse") { if (roll < 0.8) await mouse(); else await take(["key", move()]); }
    if (kind === "undo") {
      if (roll < 0.3) for (let k = r.int(1, 3); k > 0; k--) await take(["type", r.pick(["a", "b", "c", " ", "Enter"])]);
      else if (roll < 0.42) await take(["key", r.pick(["Backspace", "Backspace", "Delete", "ctrl+Backspace", "ctrl+Delete"])]);
      else if (roll < 0.52) await take(["key", move()]);
      else if (roll < 0.58) await take(["paste", r.pick(pasted)]);
      else if (roll < 0.62) await take(["key", r.pick(["ctrl+x", "ctrl+c", "ctrl+v"])]);
      else if (roll < 0.7) { const [x, y] = await point(); await take(["down", x, y, 1, ""]); await take(["up", x, y, 1, ""]); }
      else await take(["key", r.pick(["ctrl+z", "ctrl+z", "ctrl+z", "ctrl+shift+Z", "ctrl+y"])]);
    }
    // Chromium has a step of undo for a composition that was cancelled, which changes nothing.
    if (kind === "compose" || kind === "cancel") {
      if (roll < 0.6) {
        const [half, whole] = r.pick(composed);
        await take(["compose", half, half.length]);
        await take(["compose", whole, r.int(0, whole.length)]);
        await take(["compose", kind === "cancel" && r.next() < 0.6 ? "" : whole, -1]);
      } else if (roll < 0.8 && kind === "compose") {
        // Undoing a composition, Chromium selects as much of the text after it. Nobody can want that: only the text is compared.
        await take(["key", r.pick(["ctrl+z", "ctrl+z", "ctrl+shift+Z"])], true);
        const { anchor, head } = await evaluate("read()");
        await take(["select", Math.min(anchor, head), Math.min(anchor, head)]);
      } else await take(roll < 0.9 ? ["type", "a"] : ["key", move()]);
    }
  }
  return { name: `${name} ${kind} ${seed}`, ...c, steps };
}

if (import.meta.main) {
  const plan = Object.entries(texts).flatMap(([name, c], t) => ["keys", "keys", "mouse", "undo", "undo", "compose", "cancel"].map((kind, n) => ({ c: { name, ...c }, kind, seed: t * 100 + n + 1 })))
    .filter(({ c, kind, seed }) => new RegExp(process.argv[2] ?? "").test(`${c.name} ${kind} ${seed}`));
  const parts = await withApp(3, async (page, part) => {
    const out = [];
    for (const [n, { c, kind, seed }] of plan.entries()) if (n % 3 === part) {
      out.push([n, await record(page, seed, c, kind, kind === "keys" ? 40 : 24)] as const);
      console.error(`${c.name} ${kind} ${seed}`);
    }
    return out;
  });
  const cases = parts.flat().sort(([a], [b]) => a - b).map(([, c]) => c);
  if (process.argv[2]) for (const { name, steps } of cases) console.log(name, steps.map(step => `\n  ${JSON.stringify(step)}`).join(""));
  else writeFixture("editor", "text_area", cases);
  console.log(`${cases.length} cases, ${cases.reduce((n, c) => n + c.steps.length, 0)} steps`);
}
